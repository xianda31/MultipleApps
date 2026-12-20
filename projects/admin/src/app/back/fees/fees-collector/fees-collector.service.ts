import { Injectable } from '@angular/core';
import { TournamentService } from '../../../common/services/tournament.service';
import { TournamentTeams } from '../../../common/ffb/interface/tournament.interface';
import { BehaviorSubject, firstValueFrom, map, Observable, Subject, Subscription } from 'rxjs';
import { SystemDataService } from '../../../common/services/system-data.service';
import { Member } from '../../../common/interfaces/member.interface';
import {
  club_tournament_extended,
  FEE_RATE,
  Game,
  GamePlayersAction,
  GameCheckIn,
  GameCheckInMode,
  GameCheckInStoredMode,
  GameCheckInSource,
  GameFeeConfiguration,
  GameSettlement,
  GameSettlementPhase,
  Game_status,
  Gamer,
} from '../fees.interface';
import { club_tournament } from '../../../common/ffb/interface/club_tournament.interface';
import { BookService } from '../../services/book.service';
import { GameCardService } from '../../services/game-card.service';
import { Fee_rate, SystemConfiguration } from '../../../common/interfaces/system-conf.interface';
import { MembersService } from '../../../common/services/members.service';
import { ToastService } from '../../../common/services/toast.service';
import { DBhandler } from "../../../common/services/graphQL.service";
import { MemberSettingsService } from '../../../common/services/member-settings.service';
import { PaymentMode } from '../../shop/cart/cart.interface';
import { CartService } from '../../shop/cart/cart.service';
import { safeGetCurrentUserPromise } from '../../../common/authentification/safe-auth';
import { canSelectGameCard, checkInState, feeModeConfiguration, gamerFeePrice, requiredGameCredits, TournamentFeeMode, tournamentFeeMode } from './fees-check-in.util';
import { environment } from '../../../../environments/environment';
import { ClubMember } from '../../../common/ffb/interface/club-member.interface';
import { GameCardAdvanceRequest, GameCardAdvanceResult, PreviousGameCardAdvance } from '../../../../../../common/game-card-advance';
import { expectedPlayerCheckIn, GamerPair, persistableGamer, rosterSignature } from './fees-pairs.util';

export interface SettlementProgress {
  message: string;
  percent: number;
}

class SettlementRecoveryInvariantError extends Error {}

@Injectable({
  providedIn: 'root'
})
export class FeesCollectorService {
  private readonly settlementPreflightTimeoutMs = 15_000;
  private readonly settlementHeartbeatIntervalMs = 10_000;
  private readonly settlementHeartbeatStaleMs = 30_000;
  private readonly settlementResumeTokenKey = 'fees-collector.settlement.resume-token';
  private readonly settlementTabIdKey = 'fees-collector.settlement.tab-id';
  private settlementInProgress = false;
  private settlementProgressSubject?: BehaviorSubject<SettlementProgress>;
  private tournament: club_tournament_extended | null = null;
  private checkInSubscription: Subscription | null = null;
  private readonly sharedManualCheckInSubject = new Subject<number>();
  readonly sharedManualCheckIn$ = this.sharedManualCheckInSubject.asObservable();
  private cardSolvencySubscription: Subscription | null = null;
  private feeConfigurationSubscription: Subscription | null = null;
  private playersSubscription: Subscription | null = null;
  private playersSyncGeneration = 0;
  playersLoading = false;
  private readonly viewPreferencesByTournament = new Map<string, {
    alphabeticSort: boolean;
    hideValidated: boolean;
    compactValidated: boolean;
  }>();

  game: Game = {} as Game;
  _game$: BehaviorSubject<Game> = new BehaviorSubject<Game>(this.game);
  members: Member[] = [];
  sys_conf !: SystemConfiguration;

  constructor(
    private toastService: ToastService,
    private membersService: MembersService,
    private tournamentService: TournamentService,
    private systemDataService: SystemDataService,
    private gameCardService: GameCardService,
    private BookService: BookService,
    private membersSettingsService: MemberSettingsService,
    private DBhandler: DBhandler
  ) {
    this.systemDataService.get_configuration().subscribe((sys_conf) => {
      this.sys_conf = sys_conf;
      this.game.season = sys_conf.season!;
      // this.init_game();
    });
    this.membersService.listMembers().subscribe((members) => {
      this.members = members;
      this.gameCardService.gameCards.subscribe((cards) => {
        // initialize game cards from dynamoDB for next usages
      });
    });
  }

  get game$(): Observable<Game> {
    return this._game$.asObservable();
  }

  get settlementProgress$(): Observable<SettlementProgress> {
    return this.getSettlementProgressSubject().asObservable();
  }

  private getSettlementProgressSubject(): BehaviorSubject<SettlementProgress> {
    this.settlementProgressSubject ??= new BehaviorSubject<SettlementProgress>({
      message: 'Préparation de la clôture…',
      percent: 0,
    });
    return this.settlementProgressSubject;
  }

  private reportSettlementProgress(message: string, percent: number): void {
    this.getSettlementProgressSubject().next({
      message,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
    });
  }

  private get gameId(): string | null {
    if (!this.game?.season || !this.game?.tournament) return null;
    return this.DBhandler.create_custom_key(this.game.season, this.game.tournament.id);
  }

  private applyCheckIns(checkIns: GameCheckIn[]): void {
    let changed = false;
    for (const checkIn of checkIns) {
      const gamer = this.game.gamers?.find(candidate => candidate.license === checkIn.license);
      if (!gamer) continue;
      if (gamer.check_in_updated_at && checkIn.updatedAt
        && gamer.check_in_updated_at > checkIn.updatedAt) continue;

      Object.assign(gamer, checkInState(checkIn.mode));
      gamer.check_in_source = checkIn.source;
      gamer.check_in_updated_by = checkIn.updatedBy;
      gamer.check_in_updated_at = checkIn.updatedAt;
      changed = true;
    }
    if (changed) this._game$.next(this.game);
  }

  private startCheckInSync(): void {
    this.stopCheckInSync();
    const gameId = this.gameId;
    if (!gameId) return;

    this.checkInSubscription = this.DBhandler.observeGameCheckIns(gameId).subscribe({
      next: checkIns => this.applyCheckIns(checkIns),
      error: error => {
        console.error('[FeesCollector] GameCheckIn synchronization failed:', error);
        this.toastService.showError('Pointage partagé', 'La synchronisation temps réel est interrompue.');
      },
    });
    void this.refreshGameCheckIns().catch((error) => {
      console.error('[FeesCollector] Unable to load tournament check-ins:', error);
      this.toastService.showError('Pointage partagé', 'Les pointages existants n’ont pas pu être chargés.');
    });
  }

  private stopCheckInSync(): void {
    this.checkInSubscription?.unsubscribe();
    this.checkInSubscription = null;
  }

  private applyFeeConfiguration(configuration: GameFeeConfiguration, notify: boolean = false): void {
    const changed = this.game.fee_rate !== configuration.feeRate
      || this.game.member_trn_price !== configuration.memberPrice
      || this.game.non_member_trn_price !== configuration.nonMemberPrice
      || this.game.fees_doubled !== configuration.feesDoubled;
    if (!changed) return;

    this.game.fee_rate = configuration.feeRate;
    this.game.member_trn_price = configuration.memberPrice;
    this.game.non_member_trn_price = configuration.nonMemberPrice;
    this.game.fees_doubled = configuration.feesDoubled;
    this.game.gamers?.forEach((gamer) => {
      gamer.price = gamerFeePrice(
        gamer.is_member,
        configuration.memberPrice,
        configuration.nonMemberPrice,
        configuration.feesDoubled,
      );
    });
    this._game$.next(this.game);

    if (notify) {
      this.toastService.showInfo(
        'Configuration du tournoi',
        `La configuration du tournoi a été modifiée par ${configuration.updatedBy}.`,
      );
    }
  }

  private async currentFeeConfiguration(): Promise<Omit<GameFeeConfiguration, 'updatedAt'>> {
    const gameId = this.gameId;
    if (!gameId) throw new Error('No tournament selected');
    const user = await safeGetCurrentUserPromise();
    return {
      gameId,
      feeRate: this.game.fee_rate,
      memberPrice: this.game.member_trn_price,
      nonMemberPrice: this.game.non_member_trn_price,
      feesDoubled: this.game.fees_doubled,
      updatedBy: user?.username ?? user?.userId ?? 'unknown',
    };
  }

  private async currentSettlementOwner(): Promise<string> {
    const user = await safeGetCurrentUserPromise();
    return user?.username ?? user?.userId ?? 'unknown';
  }

  private randomSettlementId(): string {
    return globalThis.crypto?.randomUUID?.()
      ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  private storedSettlementId(storage: Storage, key: string): string {
    const existing = storage.getItem(key);
    if (existing) return existing;
    const created = this.randomSettlementId();
    storage.setItem(key, created);
    return created;
  }

  private settlementBrowserIdentity(): { resumeToken: string; tabId: string } {
    try {
      return {
        resumeToken: this.storedSettlementId(localStorage, this.settlementResumeTokenKey),
        tabId: this.storedSettlementId(sessionStorage, this.settlementTabIdKey),
      };
    } catch (error) {
      console.warn('[FeesCollector] Browser storage unavailable; settlement recovery will require intervention.', error);
      return {
        resumeToken: this.randomSettlementId(),
        tabId: this.randomSettlementId(),
      };
    }
  }

  private startSettlementHeartbeat(gameId: string, tabId: string): ReturnType<typeof setInterval> {
    return setInterval(() => {
      void this.DBhandler.touchGameSettlement(gameId, tabId).catch((error) => {
        console.error('[FeesCollector] Settlement heartbeat failed:', error);
      });
    }, this.settlementHeartbeatIntervalMs);
  }

  private settlementErrorDetails(error: unknown): string {
    return JSON.stringify({
      name: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      clientBuild: environment.buildInfo.commitHash,
    });
  }

  private async saveFeeConfiguration(
    values: Pick<GameFeeConfiguration, 'feeRate' | 'memberPrice' | 'nonMemberPrice' | 'feesDoubled'>,
  ): Promise<GameFeeConfiguration> {
    const base = await this.currentFeeConfiguration();
    const settlementStatus = await this.DBhandler.readGameSettlementStatus(base.gameId);
    if (settlementStatus) {
      throw new Error(`Tournament settlement is ${settlementStatus}`);
    }
    const existing = await this.DBhandler.readGameFeeConfiguration(base.gameId);
    return existing
      ? this.DBhandler.updateGameFeeConfiguration({ gameId: base.gameId, updatedBy: base.updatedBy, ...values })
      : this.DBhandler.initializeGameFeeConfiguration({ ...base, ...values });
  }

  private async startFeeConfigurationSync(): Promise<void> {
    this.stopFeeConfigurationSync();
    const gameId = this.gameId;
    if (!gameId) return;

    try {
      const initial = await this.DBhandler.initializeGameFeeConfiguration(await this.currentFeeConfiguration());
      this.applyFeeConfiguration(initial);
      this.feeConfigurationSubscription = this.DBhandler.observeGameFeeConfiguration(gameId).subscribe({
        next: configurations => {
          const configuration = configurations[0];
          if (configuration) this.applyFeeConfiguration(configuration, true);
        },
        error: error => {
          console.error('[FeesCollector] Fee configuration synchronization failed:', error);
          this.toastService.showError('Configuration du tournoi', 'La synchronisation temps réel est interrompue.');
        },
      });
    } catch (error) {
      console.error('[FeesCollector] Unable to initialize fee configuration:', error);
      this.toastService.showError('Configuration du tournoi', 'La configuration partagée n’a pas pu être chargée.');
    }
  }

  private stopFeeConfigurationSync(): void {
    this.feeConfigurationSubscription?.unsubscribe();
    this.feeConfigurationSubscription = null;
  }

  private startSharedSync(): void {
    this.startCheckInSync();
    void this.startFeeConfigurationSync();
    void this.startPlayersSync();
  }

  private stopPlayersSync(): void {
    this.playersSyncGeneration++;
    this.playersSubscription?.unsubscribe();
    this.playersSubscription = null;
    this.playersLoading = false;
  }

  private async startPlayersSync(): Promise<void> {
    this.stopPlayersSync();
    const generation = this.playersSyncGeneration;
    const gameId = this.gameId;
    if (!gameId) return;
    this.playersLoading = true;
    try {
      const saved = await this.DBhandler.initializeGamePlayers(this.game);
      if (generation !== this.playersSyncGeneration) return;
      this.applyGamePlayers(saved);
      this.playersSubscription = this.DBhandler.observeGamePlayers(gameId).subscribe({
        next: game => {
          if (generation !== this.playersSyncGeneration) return;
          const previous = new Map(this.game.gamers.map(gamer => [gamer.license, gamer.check_in_updated_at]));
          this.applyGamePlayers(game);
          const manualCheckIn = this.game.gamers.some(gamer =>
            gamer.validated && gamer.check_in_source === 'manual' && !!gamer.check_in_updated_at
            && previous.get(gamer.license) !== gamer.check_in_updated_at);
          if (manualCheckIn && this.game.tournament?.id !== undefined) {
            this.sharedManualCheckInSubject.next(this.game.tournament.id);
          }
        },
        error: error => {
          console.error('[FeesCollector] Player list synchronization failed:', error);
          this.toastService.showError('Liste des joueurs', 'La synchronisation de la liste est interrompue. Rechargez le tournoi.');
        },
      });
      await this.refreshGamePlayers();
    } catch (error) {
      console.error('[FeesCollector] Unable to load shared player list:', error);
      this.toastService.showError('Liste des joueurs', 'La liste partagée n’a pas pu être chargée.');
    } finally {
      if (generation === this.playersSyncGeneration) this.playersLoading = false;
    }
  }

  private applyGamePlayers(saved: Game): void {
    if (saved.tournament?.id !== this.game.tournament?.id || saved.season !== this.game.season) return;
    if ((saved.playersVersion ?? 0) < (this.game.playersVersion ?? 0)) return;
    const local = new Map(this.game.gamers.map(player => [player.license, player]));
    this.game.gamers = saved.gamers.map(player => {
      const old = local.get(player.license);
      const member = this.members.find(candidate =>
        String(candidate.license_number).padStart(8, '0') === player.license);
      const newerLocalCheckIn = old?.check_in_updated_at
        && old.check_in_updated_at > (player.check_in_updated_at ?? '');
      return {
        ...player,
        ...(newerLocalCheckIn ? {
          validated: old.validated, enabled: old.enabled, in_euro: old.in_euro,
          check_in_source: old.check_in_source, check_in_updated_at: old.check_in_updated_at,
          check_in_updated_by: old.check_in_updated_by,
        } : {}),
        photo_url$: old?.photo_url$ ?? (member ? this.membersSettingsService.getAvatarUrl(member) : null),
        is_member: !!member,
        member_id: member?.id ?? null,
        my_birthday: member?.birthdate ?? null,
        game_credits: member ? this.gameCardService.get_member_credit(member.license_number) : 0,
        price: gamerFeePrice(!!member, this.game.member_trn_price, this.game.non_member_trn_price, this.game.fees_doubled),
      };
    });
    this.game.playersVersion = saved.playersVersion;
    this.game.rosterSource = saved.rosterSource;
    this.sortGamers();
    this.update_members_debts();
    this.update_members_credits();
    this.update_members_assets();
  }

  async refreshGamePlayers(): Promise<void> {
    const game = this.game;
    if (!game.tournament) throw new Error('Aucun tournoi sélectionné.');
    const saved = await this.DBhandler.readGame(game.season, game.tournament.id);
    if (!saved) throw new Error('La liste partagée du tournoi est introuvable.');
    if (this.game === game) this.applyGamePlayers(saved);
  }

  get rosterLocked(): boolean {
    return this.settlementInProgress || this.tournament?.status === Game_status.COMPLETED;
  }

  private playerFromSelection(player: ClubMember): Gamer {
    const license = String(player.license_number ?? '').trim().padStart(8, '0');
    const member = this.members.find(candidate => String(candidate.license_number).padStart(8, '0') === license);
    return {
      license, firstname: player.firstName, lastname: player.lastName,
      index: 0, is_member: !!member, member_id: member?.id ?? null,
      my_birthday: member?.birthdate ?? null, ffb_person_id: player.id,
      game_credits: member ? this.gameCardService.get_member_credit(member.license_number) : 0,
      debt: 0, credit: 0, validated: false, enabled: true, in_euro: false, photo_url$: null,
      price: gamerFeePrice(!!member, this.game.member_trn_price, this.game.non_member_trn_price, this.game.fees_doubled),
    };
  }

  addPair(first: ClubMember, second: ClubMember, expectedRoster: string): Promise<boolean> {
    return this.changePlayers({ type: 'add', players: [this.playerFromSelection(first), this.playerFromSelection(second)] }, expectedRoster);
  }

  replacePlayer(replaced: Gamer, player: ClubMember, expectedRoster: string): Promise<boolean> {
    return this.changePlayers({
      type: 'replace', license: replaced.license, player: this.playerFromSelection(player),
      expectedCheckIns: [expectedPlayerCheckIn(replaced)],
    }, expectedRoster);
  }

  removePair(pair: GamerPair, expectedRoster: string): Promise<boolean> {
    return this.changePlayers({
      type: 'remove', pairId: pair.id, expectedCheckIns: pair.players.map(expectedPlayerCheckIn),
    }, expectedRoster);
  }

  private async changePlayers(action: Exclude<GamePlayersAction, { type: 'check-in' | 'sync' }>, expectedRoster: string): Promise<boolean> {
    const gameId = this.gameId;
    if (!gameId || this.rosterLocked || this.playersLoading) {
      this.toastService.showWarning('Liste des joueurs', 'Le tournoi ne peut pas être modifié actuellement.');
      return false;
    }
    try {
      const saved = await this.DBhandler.mutateGamePlayers(gameId, action, expectedRoster);
      if (this.gameId === gameId) this.applyGamePlayers(saved);
      return true;
    } catch (error) {
      console.error('[FeesCollector] Unable to update players:', error);
      this.toastService.showError('Liste des joueurs', error instanceof Error ? error.message : 'La modification n’a pas pu être confirmée.');
      if (this.gameId === gameId) {
        try {
          await this.refreshGamePlayers();
        } catch (refreshError) {
          console.error('[FeesCollector] Unable to refresh players after conflict:', refreshError);
          this.toastService.showWarning('Liste des joueurs', 'Rechargez le tournoi avant de réessayer.');
        }
      }
      return false;
    }
  }

  async refreshFeeConfiguration(): Promise<void> {
    const gameId = this.gameId;
    if (!gameId) return;
    const configuration = await this.DBhandler.readGameFeeConfiguration(gameId);
    if (configuration) this.applyFeeConfiguration(configuration);
  }

  private currentMode(gamer: Gamer): GameCheckInMode | null {
    if (!gamer.validated) return null;
    if (!gamer.enabled) return 'none';
    return gamer.in_euro ? 'euro' : 'card';
  }

  async setGamerPayment(
    gamer: Gamer,
    mode: GameCheckInMode,
    source: GameCheckInSource = 'manual',
    signal?: AbortSignal,
    lockToken?: string,
  ): Promise<boolean> {
    return this.writeGamerCheckIn(gamer, mode, source, signal, lockToken);
  }

  async cancelGamerCheckIn(gamer: Gamer): Promise<boolean> {
    return this.writeGamerCheckIn(gamer, 'unpointed', 'manual');
  }

  async collectGamerCash(gamer: Gamer): Promise<boolean> {
    return this.writeGamerCheckIn(gamer, 'euro', 'manual', undefined, undefined, true);
  }

  private async writeGamerCheckIn(
    gamer: Gamer,
    mode: GameCheckInStoredMode,
    source: GameCheckInSource,
    signal?: AbortSignal,
    lockToken?: string,
    requireUnpointed = false,
  ): Promise<boolean> {
    const gameId = this.gameId;
    const game = this.game;
    const cancelled = () => signal?.aborted || this.game !== game || this.gameId !== gameId;
    if (cancelled()) return false;
    if (!gameId || this.tournament?.status === Game_status.COMPLETED) return false;
    if (source === 'nfc' && mode !== 'card') {
      throw new Error('NFC check-in only supports game-card payments');
    }
    if (source === 'nfc' && !this.nfcCheckInAllowed()) return false;
    try {
      const settlementStatus = await this.DBhandler.readGameSettlementStatus(gameId);
      if (cancelled()) return false;
      if (settlementStatus) {
        this.toastService.showWarning('Pointage partagé', 'Le tournoi est en cours de clôture ou déjà clôturé.');
        return false;
      }
      const remoteCheckIn = await this.DBhandler.readGameCheckIn(gameId, gamer.license);
      if (cancelled()) return false;
      if (source === 'nfc' && !this.nfcCheckInAllowed()) return false;
      if (source === 'manual' && (remoteCheckIn?.updatedAt ?? null) !== (gamer.check_in_updated_at ?? null)) {
        if (remoteCheckIn) this.applyCheckIns([remoteCheckIn]);
        this.toastService.showWarning('Pointage partagé', 'Le pointage a changé sur un autre poste. Vérifiez-le puis réessayez.');
        return false;
      }
      if (remoteCheckIn) this.applyCheckIns([remoteCheckIn]);
      if (requireUnpointed && gamer.validated) {
        this.toastService.showWarning('Encaissement espèces', 'Ce joueur est déjà pointé. Vérifiez son règlement avant d’encaisser.');
        return false;
      }
      if (source === 'nfc' && gamer.validated && gamer.check_in_source === 'manual' && this.currentMode(gamer) !== 'card') {
        this.toastService.showInfo('Pointage NFC', `${gamer.firstname} ${gamer.lastname} a déjà été pointé manuellement.`);
        return false;
      }
      if (mode === 'unpointed' && !gamer.validated) return true;
      if (source === 'nfc' && mode === 'card' && this.currentMode(gamer) === 'card') return true;
      if (source === 'nfc' && mode === 'card') {
        await this.gameCardService.refreshCards(true);
        if (cancelled()) return false;
        const solvencies = await firstValueFrom(
          this.gameCardService.check_solvencies(this.get_members()),
        );
        if (cancelled()) return false;
        gamer.game_credits = solvencies.get(gamer.license)
          ?? this.gameCardService.get_member_credit(gamer.license);
        this._game$.next(this.game);
      }
      if (mode === 'card' && !canSelectGameCard(gamer, this.game.fees_doubled)) {
        const requiredCredits = requiredGameCredits(this.game.fees_doubled);
        this.toastService.showWarning(
          'Carte de jeu',
          `${gamer.firstname} ${gamer.lastname} ne dispose pas des ${requiredCredits} crédit(s) requis.`,
        );
        return false;
      }
      const user = await safeGetCurrentUserPromise();
      if (cancelled()) return false;
      if (source === 'nfc' && !this.nfcCheckInAllowed()) return false;
      const checkIn: Omit<GameCheckIn, 'updatedAt'> = {
        gameId,
        license: gamer.license,
        mode,
        source,
        updatedBy: user?.username ?? user?.userId ?? 'unknown',
      };

      if (remoteCheckIn && !remoteCheckIn.updatedAt) throw new Error('Version du pointage absente.');
      const saved = source === 'nfc'
        ? await this.DBhandler.upsertGameCheckIn(checkIn, remoteCheckIn?.updatedAt ?? null, lockToken)
        : await this.DBhandler.upsertGameCheckIn(checkIn, remoteCheckIn?.updatedAt ?? null);
      if (this.game === game && this.gameId === gameId) this.applyCheckIns([saved]);
      return true;
    } catch (error) {
      console.error('[FeesCollector] Unable to persist check-in:', error);
      this.toastService.showError('Pointage partagé', 'La modification n’a pas pu être confirmée. Actualisez le pointage avant de réessayer.');
      return false;
    }
  }

  private nfcCheckInAllowed(): boolean {
    if (!this.nfcCheckInEnabled) {
      this.toastService.showWarning('Pointage NFC', 'Le pointage par badgeuse NFC n’est pas autorisé dans la configuration.');
      return false;
    }
    if (this.paymentPreference !== 'card') {
      this.toastService.showWarning('Pointage NFC', 'Le pointage NFC est réservé aux tournois à priorité de règlement par carte.');
      return false;
    }
    if (this.rosterLocked) {
      this.toastService.showWarning('Pointage NFC', 'Le tournoi est en cours de clôture ou déjà clôturé.');
      return false;
    }
    return true;
  }

  async checkInByNfc(license: string, signal?: AbortSignal, lockToken?: string): Promise<boolean> {
    const normalizedLicense = license.trim().padStart(8, '0');
    const gamer = this.game.gamers?.find(candidate => candidate.license.padStart(8, '0') === normalizedLicense);
    if (!gamer) {
      this.toastService.showWarning('Pointage NFC', 'Ce badge ne correspond à aucun joueur inscrit.');
      return false;
    }
    return this.setGamerPayment(gamer, 'card', 'nfc', signal, lockToken);
  }

  async refreshGameCheckIns(): Promise<void> {
    const gameId = this.gameId;
    if (!gameId) return;
    this.applyCheckIns(await this.DBhandler.listGameCheckIns(gameId));
  }

  async previousCardAdvances(memberIds: string[]): Promise<PreviousGameCardAdvance[]> {
    const gameId = this.gameId;
    if (!gameId) throw new Error('Aucun tournoi sélectionné.');
    return this.DBhandler.previousGameCardAdvances(gameId, memberIds);
  }

  async createCardAdvance(request: GameCardAdvanceRequest): Promise<GameCardAdvanceResult> {
    if (request.gameId !== this.gameId) throw new Error('Le tournoi de l’avance a changé.');
    return this.DBhandler.createGameCardAdvance(request);
  }

  get advanceGameId(): string | null {
    return this.gameId;
  }

  async refreshAdvanceData(expected?: GameCardAdvanceResult): Promise<void> {
    const game = this.game;
    await Promise.all([this.BookService.refresh_book_entries(), this.gameCardService.refreshCards(true)]);
    if (game !== this.game || !game.tournament) throw new Error('Le tournoi a changé pendant la synchronisation.');
    if (expected) {
      const cards = await firstValueFrom(this.gameCardService.gameCards);
      if (!this.BookService.get_book_entries().some(entry => entry.id === expected.bookEntryId)
        || !cards.some(card => card.id === expected.playBookId)) {
        throw new Error('L’avance est enregistrée, mais sa synchronisation est en attente.');
      }
    }
    this.update_members_debts();
    this.update_members_credits();
    this._game$.next(this.game);
  }

  async refreshCardSale(bookEntryId: string): Promise<boolean> {
    await this.refreshAdvanceData();
    const cards = await firstValueFrom(this.gameCardService.gameCards);
    return cards.some(card => card.bookEntry_id === bookEntryId);
  }

  private async runSettlementPreflight(): Promise<void> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await this.refreshGamePlayers();
          await this.refreshFeeConfiguration();
          await this.refreshGameCheckIns();
          await this.refreshAdvanceData();
        })(),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error('Settlement preflight timed out')),
            this.settlementPreflightTimeoutMs,
          );
        }),
      ]);
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }



  get_fee_rate(type: FEE_RATE): Fee_rate {
    const fee_rate = this.sys_conf.fee_rates.find((rate) => rate.key === type);
    if (!fee_rate) {
      // If config doesn't contain the requested rate, return a fallback but warn
      console.warn(`Fee rate type ${type} not found in system configuration, using fallback prices`);
      return { key: type, member_price: Number(this.game.member_trn_price ?? 0), non_member_price: Number(this.game.non_member_trn_price ?? 0) } as Fee_rate;
    }
    return fee_rate;
  }


  async changeFeeMode(mode: TournamentFeeMode): Promise<boolean> {
    const { feeRate, feesDoubled } = feeModeConfiguration(mode);
    const feeRateConfiguration = this.get_fee_rate(feeRate);
    const oldFactor = requiredGameCredits(this.game.fees_doubled);
    const newFactor = requiredGameCredits(feesDoubled);

    this.showFeeRateChangeAlert(
      this.game.member_trn_price * oldFactor,
      +feeRateConfiguration.member_price * newFactor,
      this.game.non_member_trn_price * oldFactor,
      +feeRateConfiguration.non_member_price * newFactor,
      this.paymentPreference,
      feeRateConfiguration.payment_preference ?? 'card',
    );

    try {
      const saved = await this.saveFeeConfiguration({
        feeRate,
        memberPrice: +feeRateConfiguration.member_price,
        nonMemberPrice: +feeRateConfiguration.non_member_price,
        feesDoubled,
      });
      this.applyFeeConfiguration(saved);
    } catch (error) {
      console.error('[FeesCollector] Unable to update fee mode:', error);
      this.toastService.showError('Configuration du tournoi', 'Le changement de tarification n’a pas pu être partagé.');
      return false;
    }

    this._game$.next(this.game);
    return true;
  }

  get paymentPreference(): 'card' | 'euro' {
    return this.sys_conf?.fee_rates.find(rate => rate.key === this.game.fee_rate)?.payment_preference ?? 'card';
  }

  get nfcCheckInEnabled(): boolean {
    return this.sys_conf?.nfc_check_in_active === true;
  }

  private showFeeRateChangeAlert(
    oldMemberPrice: number,
    newMemberPrice: number,
    oldNonMemberPrice: number,
    newNonMemberPrice: number,
    oldPreference: 'card' | 'euro',
    newPreference: 'card' | 'euro',
  ) {
    let alertMsg = '';
    if (oldPreference !== newPreference && this.game.gamers.some(gamer => gamer.validated)) {
      alertMsg += `Règlement préféré modifié : ${oldPreference === 'card' ? 'Carte' : '€'} → ${newPreference === 'card' ? 'Carte' : '€'}.\nLes modes de règlement déjà pointés restent inchangés.\n`;
    }
    if (this.game.gamers.some(gamer => gamer.is_member && gamer.in_euro) && oldMemberPrice !== newMemberPrice) {
      alertMsg += `Tarif membre modifié : ${oldMemberPrice} € → ${newMemberPrice} €\n`;
    }
    if (this.game.gamers.some(gamer => !gamer.is_member && gamer.in_euro) && oldNonMemberPrice !== newNonMemberPrice) {
      alertMsg += `Tarif non-membre modifié : ${oldNonMemberPrice} € → ${newNonMemberPrice} €\n`;
    }
    if (alertMsg) {
      window.alert(`Attention, vous venez de modifier la tarification ou le règlement préféré du droit de table :\n\n${alertMsg}\nAssurez-vous de la cohérence des sommes déjà reçues.`);
    }
  }

  toggle_sort() {
    this.set_alphabetic_sort(!this.game.alphabetic_sort);
  }

  set_alphabetic_sort(alphabeticSort: boolean): void {
    const preferences = this.getOrCreateViewPreferences();
    preferences.alphabeticSort = alphabeticSort;
    this.game.alphabetic_sort = preferences.alphabeticSort;
    this.sortGamers();
    this._game$.next(this.game)
  }

  toggle_hide_validated(): boolean {
    const preferences = this.getOrCreateViewPreferences();
    return this.set_hide_validated(!preferences.hideValidated);
  }

  set_hide_validated(hidden: boolean, compact = false): boolean {
    const preferences = this.getOrCreateViewPreferences();
    preferences.hideValidated = hidden;
    preferences.compactValidated = hidden && compact;
    return hidden;
  }

  get_view_preferences(): { alphabeticSort: boolean; hideValidated: boolean; compactValidated: boolean } {
    const preferences = this.getOrCreateViewPreferences();
    return { ...preferences };
  }

  async log_game_state() {
    try {
      const game = await this.DBhandler.readGame(this.game.season, this.game.tournament!.id);
      // Handle the retrieved game data
      if (game) {
        await this.DBhandler.updateGame(this.game);
      } else {
        await this.DBhandler.createGame(this.game);
      }
    } catch (error) {
      console.error('Error storing game:', error);
    }
  }

  private update_members_debts() {
    let debts = this.BookService.get_debts();
    this.game.gamers.forEach((gamer) => {
      if (gamer.is_member) {
        const fullname = this.membersService.full_name(this.membersService.getMemberbyLicense(gamer.license)!);
        let member_debt = debts.get(fullname);
        gamer.debt = member_debt ? member_debt.total : 0;
      }
    });
  }
  private update_members_credits() {
    let credits = this.BookService.get_customers_assets();
    this.game.gamers.forEach((gamer) => {
      if (gamer.is_member) {
        const fullname = this.membersService.full_name(this.membersService.getMemberbyLicense(gamer.license)!);
        let member_credit = credits.get(fullname);
        gamer.credit = member_credit ? member_credit.total : 0;
      }
    });
  }

  private update_members_assets() {
    this.cardSolvencySubscription?.unsubscribe();
    let members = this.get_members();

    this.cardSolvencySubscription = this.gameCardService.check_solvencies(members).subscribe({
      next: (solvencies) => {
        this.game.gamers.forEach((gamer) => {
          if (gamer.is_member) {
            let credit = solvencies.get(gamer.license) ?? 0;
            gamer.game_credits = credit;
            const member = this.membersService.getMemberbyLicense(gamer.license);
            if (!member) {
              console.warn(`[FeesCollectorService] Member flagged as member but not found for license ${gamer.license}`);
              gamer.photo_url$ = null;
              return;
            }
            if (!gamer.photo_url$) {
              gamer.photo_url$ = this.membersSettingsService.getAvatarUrl(member);
            }
          }
        });

        this._game$.next(this.game);
      },
    });
  }


  clear_tournament() {
    this.stopPlayersSync();
    this.stopCheckInSync();
    this.stopFeeConfigurationSync();
    this.cardSolvencySubscription?.unsubscribe();
    this.cardSolvencySubscription = null;
    const key = this.currentTournamentKey();
    if (key) this.viewPreferencesByTournament.delete(key);
    this.tournament = null;
  }

  get_tournament(): club_tournament_extended | null {
    // check if debt or credit have changed since tournament load
    if (this.tournament) {
      this.update_members_debts();
      this.update_members_credits();
    }
    return this.tournament;
  }

  async set_tournament(tournament: club_tournament_extended) {
    this.stopPlayersSync();
    this.stopCheckInSync();
    this.stopFeeConfigurationSync();

    // check if tournament already traced
    // not_traced => load_game()
    // traced => check if already charged
    //     - charged => inform user and load traced state
    //    - not charged => restore traced state and inform user this is a restored state

    const season = this.systemDataService.get_season(new Date());
    let game = await this.DBhandler.readGame(season, tournament.id);
    const status = await this.check_tournament_status(tournament);
    if (!game && status !== Game_status.INITIAL) throw new Error('Tournament settlement exists but game data is missing');
    this.tournament = tournament;
    this.tournament.status = status;
    if (!game) {
      await this.set_game(tournament);
    } else {
      if (this.tournament.status === Game_status.COMPLETED) {
        this.game = game; // restore previous game state
        this.restoreViewPreferences(tournament.id, game.alphabetic_sort);
        this.generate_member_images();
        this._game$.next(this.game);
        this.startSharedSync();
      } else {
        this.game = game; // restore previous game state
        this.restoreViewPreferences(tournament.id, game.alphabetic_sort);
        this.generate_member_images();
        this.update_members_debts();
        this.update_members_credits();
        this.update_members_assets();
        try {
          await this.refreshInitialTournamentPlayers(tournament);
        } catch (error) {
          console.error('[FeesCollector] Unable to refresh initial tournament players:', error);
          this.toastService.showWarning(
            'Liste des joueurs',
            'La liste FFB n’a pas pu être actualisée. La liste enregistrée est conservée.',
            true,
          );
        }
        this._game$.next(this.game);
        this.startSharedSync();
        // this.set_game(tournament);
      }
    }
  }


  async check_tournament_status(tournament: club_tournament_extended): Promise<Game_status> {
    try {
      const season = this.systemDataService.get_season(new Date());
      const gameId = this.DBhandler.create_custom_key(season, tournament.id);
      const settlementStatus = await this.DBhandler.readGameSettlementStatus(gameId);
      if (settlementStatus) {
        return settlementStatus === 'completed' ? Game_status.COMPLETED : Game_status.RECOVERED;
      }
      let game: Game | null = null;
      game = await this.DBhandler.readGame(season, tournament.id);
      if (!game) {
        return Game_status.INITIAL;
      }

      // Guard: Only check BookService if members are loaded (sign that initialization is progressing)
      // In degraded mode, members may not be loaded yet, so skip this check
      await this.BookService.whenBookEntriesLoaded();
      const tournamentName = game.tournament?.name || tournament.title || 'Tournoi';
      const already_charged = this.BookService.search_tournament_fees_entry(tournament.date, tournamentName) !== undefined;

      if (already_charged) {
        return Game_status.COMPLETED;
      }

      const hasLegacyCheckIns = game.gamers.some(gamer => gamer.validated || gamer.enabled === false);
      if (hasLegacyCheckIns) {
        return Game_status.RECOVERED;
      }

      const [checkIns, feeConfiguration] = await Promise.all([
        this.DBhandler.listGameCheckIns(gameId),
        this.DBhandler.readGameFeeConfiguration(gameId),
      ]);
      const feeChanged = feeConfiguration && (
        !feeConfiguration.createdAt || !feeConfiguration.updatedAt
        || feeConfiguration.createdAt !== feeConfiguration.updatedAt
      );
      const hasActiveCheckIns = checkIns.some(checkIn => checkIn.mode !== 'unpointed');
      return hasActiveCheckIns || feeChanged
        ? Game_status.RECOVERED
        : Game_status.INITIAL;
    } catch (error) {
      console.error('[FeesCollector] Unable to determine tournament status:', error);
      throw error;
    }
  }

  readSettlementStatus(tournament: club_tournament_extended): Promise<string | null> {
    const season = this.systemDataService.get_season(new Date());
    return this.DBhandler.readGameSettlementStatus(this.DBhandler.create_custom_key(season, tournament.id));
  }

  async reset_tournament_state(tournament: club_tournament_extended): Promise<boolean> {
    if (tournament.status !== Game_status.RECOVERED) return false;
    const season = this.systemDataService.get_season(new Date());
    const gameId = this.DBhandler.create_custom_key(season, tournament.id);
    const settlementStatus = await this.DBhandler.readGameSettlementStatus(gameId);
    if (settlementStatus) {
      this.toastService.showError(
        'Remise à zéro impossible',
        settlementStatus === 'completed'
          ? 'Les droits de ce tournoi ont déjà été enregistrés.'
          : 'Une clôture a déjà commencé et peut avoir débité des cartes. Une intervention est requise.',
      );
      return false;
    }

    const game = this.game;
    let checkIns: GameCheckIn[];
    try {
      if (this.gameId !== gameId) throw new Error('Le tournoi sélectionné a changé.');
      await this.refreshGamePlayers();
      await this.refreshFeeConfiguration();
      checkIns = await this.DBhandler.listGameCheckIns(gameId);
      if (this.game !== game || this.gameId !== gameId) throw new Error('Le tournoi sélectionné a changé.');
      this.applyCheckIns(checkIns);
    } catch (error) {
      console.error('[FeesCollector] Unable to check payments before reset:', error);
      this.toastService.showError(
        'Remise à zéro impossible',
        'Les pointages et tarifs partagés n’ont pas pu être vérifiés. Réessayez avant de recommencer.',
      );
      return false;
    }

    for (const gamer of game.gamers.filter(player => player.validated && player.enabled && player.in_euro)) {
      const amount = gamer.price.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      this.toastService.showWarning(
        'Règlement en euros à vérifier',
        `${gamer.firstname} ${gamer.lastname} (${gamer.license}) : pointé en euros, tarif actuel ${amount} €. Vérifiez la somme déjà encaissée avant de repointer.`,
        true,
      );
    }
    const licenses = new Set(game.gamers.map(gamer => gamer.license));
    for (const checkIn of checkIns.filter(item => item.mode === 'euro' && !licenses.has(item.license))) {
      this.toastService.showWarning(
        'Règlement en euros à vérifier',
        `Licence ${checkIn.license} : pointage en euros retrouvé hors de la liste des joueurs. Vérifiez la somme encaissée.`,
        true,
      );
    }

    this.stopPlayersSync();
    this.stopCheckInSync();
    this.stopFeeConfigurationSync();
    try {
      await this.DBhandler.deleteGameCheckIns(gameId);
      await this.DBhandler.deleteGameFeeConfiguration(gameId);
      await this.DBhandler.deleteGame(season, tournament.id);
    } catch (error) {
      console.error('[FeesCollector] Unable to reset tournament:', error);
      this.toastService.showError(
        'Remise à zéro incomplète',
        'Certains éléments ont pu être effacés. Rechargez le tournoi et vérifiez les pointages avant de continuer.',
      );
      return false;
    }
    try {
      await this.set_game(tournament);
    } catch (error) {
      console.error('[FeesCollector] Unable to reload tournament after reset:', error);
      this.toastService.showError('Remise à zéro', 'Le tournoi a été effacé mais sa liste n’a pas pu être rechargée. Rechargez la page.');
      return false;
    }
    return true;
  }

  async restore_game_state(): Promise<boolean> {
    if (!this.tournament) {
      this.toastService.showError('restauration', 'Aucun tournoi sélectionné pour la restauration');
      return false;
    }
    const season = this.systemDataService.get_season(new Date());
    let game = await this.DBhandler.readGame(season, this.tournament.id);
    if (game) {
      this.game = game;
      this.restoreViewPreferences(this.tournament.id, game.alphabetic_sort);
      this.update_members_assets();
      this.update_members_debts();
      this.update_members_credits();
      return true;
    } else {
      this.toastService.showError('restauration', 'Aucun état de saisie trouvé pour ce tournoi');
      return false;
    }
  }

  private restoreViewPreferences(tournamentId: string | number, persistedSort: boolean): void {
    const preferences = this.getOrCreateViewPreferences(tournamentId, persistedSort);
    this.game.alphabetic_sort = preferences.alphabeticSort;
    this.sortGamers();
  }

  private getOrCreateViewPreferences(
    tournamentId?: string | number,
    alphabeticSortFallback: boolean = this.game?.alphabetic_sort ?? false,
  ): { alphabeticSort: boolean; hideValidated: boolean; compactValidated: boolean } {
    const key = tournamentId === undefined ? this.currentTournamentKey() : String(tournamentId);
    if (!key) {
      return { alphabeticSort: alphabeticSortFallback, hideValidated: false, compactValidated: false };
    }

    let preferences = this.viewPreferencesByTournament.get(key);
    if (!preferences) {
      preferences = { alphabeticSort: alphabeticSortFallback, hideValidated: false, compactValidated: false };
      this.viewPreferencesByTournament.set(key, preferences);
    }
    return preferences;
  }

  private currentTournamentKey(): string | null {
    const tournamentId = this.tournament?.id ?? this.game?.tournament?.id;
    return tournamentId === undefined || tournamentId === null ? null : String(tournamentId);
  }

  private sortGamers(): void {
    if (!this.game.gamers) return;
    this.game.gamers.sort(this.game.alphabetic_sort
      ? (a, b) => a.lastname.localeCompare(b.lastname)
      : (a, b) => a.index - b.index);
  }

  async set_game(tournament: club_tournament_extended): Promise<void> {
    const generation = this.playersSyncGeneration;
    const playerData = await this.loadFfbPlayerData(tournament);
    if (generation !== this.playersSyncGeneration || this.tournament !== tournament) {
      throw new Error('Tournament changed while loading its players');
    }
    this.game.playersVersion = undefined;
    this.game.season = this.sys_conf.season!;
    this.game.alphabetic_sort = this.getOrCreateViewPreferences(tournament.id, false).alphabeticSort;
    const feeMode = feeModeConfiguration(tournamentFeeMode(tournament.title));
    this.game.fees_doubled = feeMode.feesDoubled;
    this.game.fee_rate = feeMode.feeRate;
    this.game.member_trn_price = +this.get_fee_rate(this.game.fee_rate).member_price;
    this.game.non_member_trn_price = +this.get_fee_rate(this.game.fee_rate).non_member_price;
    const tournamentDate = new Date(tournament.date);
    const tournamentTime = Number.isNaN(tournamentDate.getTime())
      ? '00:00'
      : `${String(tournamentDate.getHours()).padStart(2, '0')}:${String(tournamentDate.getMinutes()).padStart(2, '0')}`;
    this.game.tournament = {
      id: tournament.id,
      name: tournament.title || 'Tournoi',
      date: tournament.date,
      time: tournamentTime
    };

    this.game.gamers = this.gamersFromFfb(playerData);
    this.update_members_debts();
    this.update_members_credits();
    this.update_members_assets();   // will update gamers game_credits & trigger _game$.next(this.game)
    this.startSharedSync();
  }

  private async refreshInitialTournamentPlayers(tournament: club_tournament_extended): Promise<void> {
    const gameId = this.gameId;
    if (!gameId) throw new Error('Aucun tournoi sélectionné.');
    const checkIns = await this.DBhandler.listGameCheckIns(gameId);
    if (checkIns.some(checkIn => checkIn.mode !== 'unpointed')) return;
    const playerData = await this.loadFfbPlayerData(tournament);
    const freshPlayers = this.gamersFromFfb(playerData).map(persistableGamer);
    const saved = await this.DBhandler.mutateGamePlayers(gameId, { type: 'sync', players: freshPlayers },
      rosterSignature(this.game.gamers));
    if (this.gameId === gameId) this.applyGamePlayers(saved);
  }

  private loadFfbPlayerData(tournament: club_tournament_extended) {
    return firstValueFrom(this.tournamentService.getTournamentTeams(tournament.id.toString(), { refresh: true }).pipe(
      map((tteams: TournamentTeams) => tteams.items),
      map((items) => items.flatMap((team) => team.players.map((player) => ({ player, teamId: team.id })))),
    ));
  }

  private gamersFromFfb(
    playerData: Awaited<ReturnType<FeesCollectorService['loadFfbPlayerData']>>,
  ): Gamer[] {
    const gamersOrNull = playerData.map(({ player, teamId }, index): Gamer | null => {
        const playerPersonId = typeof player.id === 'number' && Number.isFinite(player.id) ? player.id : undefined;
        const playerLicense = String(player.ffbId ?? '').padStart(8, '0');
        if (!playerLicense || playerLicense === '00000000') {
          console.warn(`[FeesCollectorService] Missing ffbId/license for ${player.firstName} ${player.lastName}; player skipped`);
          return null;
        }

        const member = this.members.find((m) => String(m.license_number ?? '').padStart(8, '0') === playerLicense);
        const isMember = !!member;

        return {
          license: playerLicense,
          firstname: player.firstName,
          lastname: player.lastName,
          is_member: isMember,
          game_credits: isMember ? this.gameCardService.get_member_credit(member!.license_number) : 0,
          debt: 0,
          credit: 0,
          index: index,
          pair_id: `ffb-${teamId}`,
          in_euro: !isMember,
          price: isMember ? this.game.member_trn_price : this.game.non_member_trn_price,
          validated: false,
          enabled: true,
          photo_url$: member ? this.membersSettingsService.getAvatarUrl(member!) : null,
          member_id: isMember ? member!.id : null,
          my_birthday: isMember ? member!.birthdate : null,
          ffb_person_id: playerPersonId,
        };
      });
      const gamers = gamersOrNull.filter((gamer): gamer is Gamer => gamer !== null);
      const factor = this.game.fees_doubled ? 2 : 1;
      gamers.forEach((gamer) => {
        gamer.price = gamer.is_member ? this.game.member_trn_price * factor : this.game.non_member_trn_price * factor;
      });
      return gamers;
  }


  private is_member(license: string): Member | null {
    return this.members.find((member) => member.license_number === license) || null;
  }


  private get_members(): Member[] {
    const members = this.game.gamers
      .filter((gamer) => gamer.is_member)
      .map((gamer) => this.members.find((member) => member.license_number === gamer.license))
      .filter((member): member is Member => member !== undefined);
    return members;
  }

  generate_member_images() {
    this.game.gamers.forEach((gamer) => {
      if (gamer.is_member) {
        const member = this.membersService.getMemberbyLicense(gamer.license);
        if (member) {
          gamer.photo_url$ = this.membersSettingsService.getAvatarUrl(member);
        }
      }
    });
  }

  euros_collected(): number {
    return this.game.gamers
      .filter((gamer) => gamer.in_euro && gamer.enabled && gamer.validated)
      .reduce((acc, gamer) => acc + gamer.price, 0);
  }
  stamps_collected(): number {
    return this.game.gamers
      .filter((gamer) => !gamer.in_euro && gamer.enabled && gamer.validated)
      .reduce((acc, gamer) => acc + (this.game.fees_doubled ? 2 : 1), 0);
  }

  async save_fees(generateSummary: () => void | Promise<void> = () => undefined): Promise<boolean> {
    if (this.settlementInProgress) {
      this.toastService.showWarning('droits de table', 'La clôture est déjà en cours sur cet appareil.');
      return false;
    }
    this.settlementInProgress = true;

    try {
      return await this.saveFeesOnce(generateSummary);
    } finally {
      this.settlementInProgress = false;
    }
  }

  private settlementLicenses(settlement: GameSettlement): string[] {
    return (settlement.processedLicenses ?? [])
      .filter((license): license is string => typeof license === 'string');
  }

  private async debitSettlementCards(
    gameId: string,
    settlement: GameSettlement,
    cardPayers: Gamer[],
  ): Promise<GameSettlement> {
    const processedLicenses = new Set(this.settlementLicenses(settlement));
    const activeGamer = settlement.activeLicense
      ? cardPayers.find(gamer => gamer.license === settlement.activeLicense)
      : undefined;
    if (settlement.activeLicense && !activeGamer) {
      throw new SettlementRecoveryInvariantError(
        `Active license ${settlement.activeLicense} is no longer part of the settlement`,
      );
    }
    const orderedCardPayers = activeGamer
      ? [activeGamer, ...cardPayers.filter(gamer => gamer !== activeGamer)]
      : cardPayers;

    for (const gamer of orderedCardPayers) {
      if (processedLicenses.has(gamer.license)) continue;
      const member = this.members.find(candidate => candidate.license_number === gamer.license);
      if (!member) {
        throw new SettlementRecoveryInvariantError(`Member not found for license ${gamer.license}`);
      }

      const requiredStamps = settlement.activeLicense === gamer.license
        ? settlement.activeStampsRequired
        : (this.game.fees_doubled ? 2 : 1);
      if (!requiredStamps || requiredStamps < 1) {
        throw new SettlementRecoveryInvariantError(`Invalid stamp count for license ${gamer.license}`);
      }

      let stampsBefore = settlement.activeLicense === gamer.license
        ? settlement.activeStampCountBefore
        : null;
      if (stampsBefore === null || stampsBefore === undefined) {
        stampsBefore = this.gameCardService.countMemberStampsOnDate(
          member.license_number,
          this.game.tournament!.date,
        );
        settlement = await this.DBhandler.updateGameSettlementProgress(gameId, {
          phase: 'cards',
          processedCardPayers: processedLicenses.size,
          processedLicenses: Array.from(processedLicenses),
          activeLicense: gamer.license,
          activeStampCountBefore: stampsBefore,
          activeStampsRequired: requiredStamps,
        });
      }

      const currentStampCount = this.gameCardService.countMemberStampsOnDate(
        member.license_number,
        this.game.tournament!.date,
      );
      const alreadyApplied = currentStampCount - stampsBefore;
      if (alreadyApplied < 0 || alreadyApplied > requiredStamps) {
        throw new SettlementRecoveryInvariantError(
          `Unexpected stamp delta ${alreadyApplied}/${requiredStamps} for license ${gamer.license}`,
        );
      }

      const remainingStamps = requiredStamps - alreadyApplied;
      if (remainingStamps > 0) {
        await this.gameCardService.stamp_member_card(
          member,
          this.game.tournament!.date,
          false,
          { stampsRequired: remainingStamps, silent: true },
        );
      }

      const finalStampCount = this.gameCardService.countMemberStampsOnDate(
        member.license_number,
        this.game.tournament!.date,
      );
      if (finalStampCount - stampsBefore !== requiredStamps) {
        throw new SettlementRecoveryInvariantError(
          `Unable to verify ${requiredStamps} stamp(s) for license ${gamer.license}`,
        );
      }

      processedLicenses.add(gamer.license);
      settlement = await this.DBhandler.updateGameSettlementProgress(gameId, {
        phase: 'cards',
        processedCardPayers: processedLicenses.size,
        processedLicenses: Array.from(processedLicenses),
        activeLicense: null,
        activeStampCountBefore: null,
        activeStampsRequired: null,
      });
      const cardProgress = cardPayers.length === 0
        ? 80
        : 5 + (processedLicenses.size / cardPayers.length) * 75;
      this.reportSettlementProgress(
        `Cartes débitées : ${processedLicenses.size}/${cardPayers.length}`,
        cardProgress,
      );
    }

    return settlement;
  }

  private async saveFeesOnce(generateSummary: () => void | Promise<void>): Promise<boolean> {
    this.reportSettlementProgress('Vérification des pointages partagés…', 0);
    try {
      await this.runSettlementPreflight();
    } catch (error) {
      console.error('[FeesCollector] Settlement preflight failed:', error);
      this.toastService.showError(
        'Clôture impossible',
        'Les données partagées n’ont pas pu être vérifiées. Aucune carte n’a été débitée.',
      );
      return false;
    }

    // check if all non-members have been validated
    let non_members = this.game.gamers.filter((gamer) => !gamer.is_member && gamer.enabled);
    let non_members_validated = non_members.every((gamer) => gamer.validated);
    if (!non_members_validated) {
      this.toastService.showWarning('droits de table', 'tous les non-adhérents doivent être validés');
      return false;
    }

    // check if all members have been validated
    let members = this.game.gamers.filter((gamer) => gamer.is_member && gamer.enabled);
    let members_validated = members.every((gamer) => gamer.validated);
    if (!members_validated) {
      this.toastService.showWarning('droits de table', 'tous les adhérents doivent être validés');
      return false;
    }

    const gameId = this.gameId;
    if (!gameId) return false;
    const cardPayers = members.filter(gamer => !gamer.in_euro);
    const lockedBy = await this.currentSettlementOwner();
    const browserIdentity = this.settlementBrowserIdentity();
    let acquisition;
    try {
      acquisition = await this.DBhandler.acquireGameSettlement(gameId, {
        lockedBy,
        ...browserIdentity,
        clientBuild: environment.buildInfo.commitHash,
        totalCardPayers: cardPayers.length,
        staleAfterMs: this.settlementHeartbeatStaleMs,
      });
    } catch (error) {
      console.error('[FeesCollector] Unable to acquire settlement lock:', error);
      this.toastService.showError('droits de table', 'Impossible de sécuriser la clôture. Réessayez après vérification de la connexion.');
      return false;
    }
    if (acquisition.outcome !== 'acquired' && acquisition.outcome !== 'resumed') {
      const message = acquisition.outcome === 'completed'
        ? 'Les droits de ce tournoi ont déjà été enregistrés.'
        : acquisition.outcome === 'failed'
          ? 'Une erreur grave a interrompu une clôture précédente. Une intervention est requise.'
          : acquisition.settlement.resumeToken === browserIdentity.resumeToken
            ? 'La clôture est encore active dans un autre onglet de ce navigateur.'
            : 'La clôture est déjà en cours sur un autre appareil.';
      this.toastService.showWarning('droits de table', message);
      return false;
    }

    let settlement = acquisition.settlement;
    let phase: GameSettlementPhase = settlement.phase ?? 'locked';
    const heartbeat = this.startSettlementHeartbeat(gameId, browserIdentity.tabId);
    try {
      try {
        await this.runSettlementPreflight();
      } catch (error) {
        console.error('[FeesCollector] Settlement preflight failed after locking:', error);
        if (acquisition.outcome === 'acquired' && phase === 'locked') {
          try {
            await this.DBhandler.deleteGameSettlement(gameId);
          } catch (lockError) {
            console.error('[FeesCollector] Unable to release unused settlement lock:', lockError);
          }
        } else {
          await this.DBhandler.recordGameSettlementError(
            gameId,
            phase,
            error instanceof Error ? error.message : String(error),
            this.settlementErrorDetails(error),
          );
        }
        this.toastService.showError(
          'Clôture impossible',
          acquisition.outcome === 'acquired'
            ? 'Les données partagées n’ont pas pu être vérifiées. Aucune carte n’a été débitée.'
            : 'Les données partagées n’ont pas pu être vérifiées. La reprise reste disponible sur ce navigateur.',
        );
        return false;
      }
      non_members = this.game.gamers.filter((gamer) => !gamer.is_member && gamer.enabled);
      members = this.game.gamers.filter((gamer) => gamer.is_member && gamer.enabled);
      if (!non_members.every((gamer) => gamer.validated) || !members.every((gamer) => gamer.validated)) {
        if (acquisition.outcome === 'acquired' && phase === 'locked') {
          await this.DBhandler.deleteGameSettlement(gameId);
        } else {
          throw new SettlementRecoveryInvariantError('Tournament check-ins changed during settlement recovery');
        }
        this.toastService.showWarning('droits de table', 'Le pointage a changé sur un autre appareil. Vérifiez-le avant de clôturer.');
        return false;
      }
      const currentCardPayers = members.filter(gamer => !gamer.in_euro);
      const currentLicenses = new Set(currentCardPayers.map(gamer => gamer.license));
      const cardPayersChanged = currentCardPayers.length !== cardPayers.length
        || cardPayers.some(gamer => !currentLicenses.has(gamer.license));
      if (cardPayersChanged) {
        if (acquisition.outcome === 'acquired' && phase === 'locked') {
          await this.DBhandler.deleteGameSettlement(gameId);
          this.toastService.showWarning('droits de table', 'Les règlements ont changé sur un autre appareil. Vérifiez-les avant de clôturer.');
          return false;
        }
        throw new SettlementRecoveryInvariantError('Card payers changed during settlement recovery');
      }
      if (this.settlementLicenses(settlement).some(license => !currentLicenses.has(license))) {
        throw new SettlementRecoveryInvariantError('A previously debited player is no longer a card payer');
      }

      // sum-up non-members and members fees in euros
      let non_members_euros = non_members.reduce((acc, gamer) => acc + gamer.price, 0);
      let members_euros = members.reduce((acc, gamer) => acc + (gamer.in_euro ? gamer.price : 0), 0);

      phase = 'cards';
      settlement = await this.DBhandler.updateGameSettlementProgress(gameId, {
        phase,
        processedCardPayers: this.settlementLicenses(settlement).length,
        processedLicenses: this.settlementLicenses(settlement),
      });
      this.reportSettlementProgress(
        acquisition.outcome === 'resumed' ? 'Reprise du débit des cartes…' : 'Débit des cartes…',
        5,
      );
      settlement = await this.debitSettlementCards(gameId, settlement, currentCardPayers);

      // create bookEntry for tournament fees
      let total = non_members_euros + members_euros;
      phase = 'accounting';
      await this.DBhandler.updateGameSettlementProgress(gameId, { phase });
      this.reportSettlementProgress('Vérification de l’écriture comptable…', 85);
      await this.BookService.whenBookEntriesLoaded();
      const existingEntry = this.BookService.search_tournament_fees_entry(
        this.game.tournament!.date,
        this.game.tournament!.name,
      );
      if (!existingEntry) {
        await this.BookService.create_tournament_fees_entry(
          this.game.tournament!.date,
          this.game.tournament!.name,
          total,
        );
      }

      phase = 'document';
      await this.DBhandler.updateGameSettlementProgress(gameId, { phase });
      this.reportSettlementProgress('Génération du PDF de synthèse…', 92);
      await generateSummary();

      phase = 'completing';
      await this.DBhandler.updateGameSettlementProgress(gameId, { phase });
      this.reportSettlementProgress('Finalisation de la clôture…', 98);
      await this.DBhandler.completeGameSettlement(gameId);
      this.reportSettlementProgress('Clôture terminée.', 100);
      this.toastService.showSuccess('droits de table', total + ' € de droits de table enregistrés');
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[FeesCollector] Tournament settlement failed:', error);
      try {
        if (error instanceof SettlementRecoveryInvariantError) {
          await this.DBhandler.failGameSettlement(gameId, message);
        } else {
          await this.DBhandler.recordGameSettlementError(
            gameId,
            phase,
            message,
            this.settlementErrorDetails(error),
          );
        }
      } catch (lockError) {
        console.error('[FeesCollector] Unable to persist settlement failure diagnostics:', lockError);
      }
      this.toastService.showError(
        'Clôture interrompue',
        error instanceof SettlementRecoveryInvariantError
          ? 'Les données ne permettent pas une reprise sûre. Une intervention est requise.'
          : 'La progression a été conservée. Relancez la clôture sur ce navigateur pour la reprendre.',
      );
      return false;
    } finally {
      clearInterval(heartbeat);
    }
  }

  async create_game_card_advance(members: Member[], card_price: number): Promise<void> {
    return this.create_game_card_sale(members, card_price, PaymentMode.CREDIT);
  }

  async create_game_card_cart_sale(members: Member[], cart: CartService): Promise<void> {
    const today = new Date();
    cart.setSeller('pointage');
    await cart.save_sale({
      season: this.systemDataService.get_season(today),
      date: today.toISOString().split('T')[0],
    }, members[0], 'backend', false);
    this.update_members_debts();
    this.update_members_credits();
  }

  async create_game_card_sale(
    members: Member[], card_price: number, mode: PaymentMode, chequeRef?: string,
  ): Promise<void> {
    const buyer = this.membersService.full_name(members[0]);
    const co_buyer = (members.length > 1) ? this.membersService.full_name(members[1]) : undefined;
    const bookEntry = await this.BookService.create_game_card_sale(buyer, card_price, mode, co_buyer, chequeRef);
    try {
      await this.gameCardService.createCard(members, undefined, undefined, false, bookEntry.id);
    } catch (error) {
      console.error('[FeesCollector] Card sale incomplete', { bookEntryId: bookEntry.id, error });
      throw new Error(`L'écriture ${bookEntry.id} a été enregistrée, mais la création de la carte n'a pas été confirmée.`);
    }
    this.update_members_debts();
    this.update_members_credits();
  }

}
