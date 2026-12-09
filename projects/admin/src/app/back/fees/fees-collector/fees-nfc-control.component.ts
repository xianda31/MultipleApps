import { CommonModule } from '@angular/common';
import { Component, EventEmitter, HostListener, Input, OnChanges, OnDestroy, Output } from '@angular/core';
import { NgbDropdownModule, NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import {
  MemberNfcCardService, NfcCaptureTimeoutError, NfcReaderStatus,
} from '../../../common/services/member-nfc-card.service';
import { MembersService } from '../../../common/services/members.service';
import { TabletNfcBridgeService } from '../../../common/services/tablet-nfc-bridge.service';
import { NfcLockBusyError, NfcLockService, type NfcLease } from '../../../common/services/nfc-lock.service';
import { ToastService } from '../../../common/services/toast.service';
import { Game } from '../fees.interface';
import { FeesCollectorService } from './fees-collector.service';
import { CHECK_IN_CONFIRMATION_DURATION_MS, CheckInConfirmation, FeesCheckInConfirmationComponent } from './fees-check-in-confirmation.component';
import { NfcReaderIndicatorComponent, type NfcIndicatorState } from '../../nfc/nfc-reader-indicator.component';
import { FeesNfcSoundService } from './fees-nfc-sound.service';

type CheckInFeedback = 'checking' | 'accepted' | 'refused';

const COLLECTOR_HEARTBEAT_MS = 15_000;
const TABLET_STATUS_INTERVAL_MS = 5_000;
const REFUSED_CHECK_IN_DURATION_MS = 5_000;

@Component({
  selector: 'app-fees-nfc-control',
  standalone: true,
  imports: [CommonModule, NgbDropdownModule, NgbTooltipModule, FeesCheckInConfirmationComponent, NfcReaderIndicatorComponent],
  templateUrl: './fees-nfc-control.component.html',
  styles: [`
    :host { display: inline-block; }
    .dropdown-toggle::after { display: none; }
    .nfc-indicator {
      display: inline-flex;
      align-items: center;
      gap: 0;
      padding: 0;
      border: 0;
      background: transparent;
      line-height: 0;
    }
    .nfc-panel {
      width: min(23rem, calc(100vw - 2rem));
      max-height: calc(100dvh - 2rem);
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .nfc-chain {
      display: inline-flex;
      flex: none;
      align-items: center;
    }
    .nfc-chain-node {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      border: 1px solid #6c757d;
      border-radius: 6px;
      background: #6c757d;
      color: #fff;
      font-size: 17px;
      line-height: 1;
    }
    .nfc-chain-node svg {
      width: 18px;
      height: 18px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
    }
    .nfc-chain-node.is-ok {
      border-color: var(--bs-success, #198754);
      background: var(--bs-success, #198754);
    }
    .nfc-chain-link {
      width: 14px;
      height: 2px;
      background: #6c757d;
    }
    .nfc-chain-link.is-ok {
      background: var(--bs-success, #198754);
    }
    .nfc-chain-session {
      position: relative;
    }
    .nfc-chain-session.is-cut {
      background: transparent;
      background-image: linear-gradient(to right, #6c757d 0 4px, transparent 4px 10px, #6c757d 10px 14px);
    }
    .nfc-chain-cross {
      position: absolute;
      inset: -8px -2px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--bs-danger, #dc3545);
      font-size: 13px;
      font-weight: 700;
      line-height: 1;
    }
  `],
})
export class FeesNfcControlComponent implements OnChanges, OnDestroy {
  @Input() game!: Game;
  @Input() paymentPreference: 'card' | 'euro' = 'card';
  @Input() blocked = false;
  @Output() checkedIn = new EventEmitter<void>();
  @Output() lockBusy = new EventEmitter<string>();
  @Output() sessionState = new EventEmitter<boolean>(true);

  reader: NfcReaderStatus | null = null;
  panelOpen = false;
  checking = false;
  active = false;
  verdictUnconfirmed = false;
  starting = false;
  paused = false;
  recovering = false;
  error = '';
  notice = '';
  lastReading: { uid: string; message: string; accepted: boolean; at: Date } | null = null;
  highlightedPlayer: CheckInConfirmation | null = null;
  private operation?: AbortController;
  private session?: AbortController;
  private sessionFinished?: Promise<void>;
  private finishSession?: () => void;
  private sessionKey = '';
  private previousGameKey = '';
  private wasEligible = false;
  private autoStartRequested = false;
  private destroyed = false;
  private checkInFeedback?: CheckInFeedback;
  private feedbackTimer?: number;
  private readerErrorConfirmed = false;
  private tabletSessionId: string | null = null;
  private collectorHeartbeat?: number;
  private collectorPublish: Promise<void> = Promise.resolve();
  private lease?: NfcLease;
  private tabletSessionOpen = false;
  private recoveryTimer?: number;
  private recoveryAbort?: AbortController;

  constructor(
    private readonly bridge: MemberNfcCardService,
    private readonly members: MembersService,
    private readonly fees: FeesCollectorService,
    private readonly toast: ToastService,
    private readonly tablet: TabletNfcBridgeService,
    private readonly lock: NfcLockService,
    private readonly sound: FeesNfcSoundService,
  ) {}

  private async readStatus(signal: AbortSignal): Promise<NfcReaderStatus> {
    const status = await this.tablet.status(signal, this.tabletSessionId ?? undefined);
    this.tabletSessionId = status.sessionId;
    return status;
  }

  private acquireUid(signal: AbortSignal): Promise<string> {
    return this.tablet.acquire(signal, TABLET_STATUS_INTERVAL_MS);
  }

  /** En mode tablette, ouvre le flux des lectures et annonce la session à ppTPE (heartbeat). */
  private async openTabletSession(tournament: string, lease: NfcLease, abort: AbortController): Promise<void> {
    const sessionId = this.tabletSessionId;
    if (!sessionId) throw new Error('Session de badgeuse absente.');
    this.tablet.watch(sessionId, lease.token);
    this.tabletSessionOpen = true;
    await this.tablet.publishCollector(sessionId, lease.token, 'active', tournament);
    const publish = () => {
      this.collectorPublish = this.collectorPublish.then(() =>
        this.tablet.publishCollector(sessionId, lease.token, 'active', tournament)).catch(error => {
        console.error('[Pointage NFC] État non transmis à la tablette', error);
        this.error = 'L’état du pointage ne peut plus être transmis à la badgeuse.';
        if (this.session === abort) this.recovering = true;
        abort.abort('lock-lost');
      });
    };
    window.clearInterval(this.collectorHeartbeat);
    this.collectorHeartbeat = window.setInterval(publish, COLLECTOR_HEARTBEAT_MS);
  }

  private async closeTabletSession(): Promise<void> {
    window.clearInterval(this.collectorHeartbeat);
    this.collectorHeartbeat = undefined;
    const sessionId = this.tabletSessionId;
    const lease = this.lease;
    await this.collectorPublish;
    try {
      if (sessionId && lease && this.tabletSessionOpen) await this.tablet.publishCollector(
        sessionId, lease.token, this.paused ? 'paused' : 'stopped', this.game?.tournament?.name ?? '', this.error || this.notice,
      );
    } finally {
      this.tabletSessionOpen = false;
      this.tablet.unwatch();
    }
  }

  private async releaseLease(): Promise<void> {
    const lease = this.lease;
    this.lease = undefined;
    if (lease) await lease.release();
  }

  private async finishTabletSession(): Promise<void> {
    try { await this.closeTabletSession(); }
    catch (error) {
      console.error('[Pointage NFC] Arrêt de la tablette non confirmé', error);
      if (!this.destroyed) this.error = 'Arrêt de la session badgeuse non confirmé.';
    }
    try { await this.releaseLease(); }
    catch (error) {
      console.error('[Pointage NFC] Libération du verrou non confirmée', error);
      if (!this.destroyed) this.error = 'Libération du verrou NFC non confirmée ; il expirera automatiquement.';
    }
  }

  private async acquireLease(kind: 'checkin' | 'workspace', label: string, abort: AbortController): Promise<NfcLease> {
    const lease = await this.lock.acquire(kind, label, error => {
      this.error = `Liaison NFC interrompue : ${error.message}`;
      if (this.session === abort) this.recovering = true;
      abort.abort('lock-lost');
    });
    this.lease = lease;
    return lease;
  }

  get sessionPending(): boolean { return !!this.session; }
  get busy(): boolean { return this.checking; }
  private get gameKey(): string { return `${this.game?.season}:${this.game?.tournament?.id}`; }

  get unavailableReason(): string {
    if (!this.fees.nfcCheckInEnabled) return 'Le pointage NFC n’est pas autorisé dans la configuration.';
    if (!this.game?.tournament) return 'Sélectionnez un tournoi.';
    if (this.paymentPreference !== 'card') return 'Le tournoi est à priorité Euro : seul le diagnostic est disponible.';
    if (this.blocked) return 'Le tournoi est verrouillé ou en cours de modification.';
    return '';
  }

  get readerLabel(): string {
    if (!this.reader) return 'État non vérifié';
    const probe = this.reader.hardwareProbe;
    if (probe?.state === 'Unverified') return 'Lecteur non vérifié';
    if (probe?.state === 'Unresponsive') return 'Lecteur non joignable';
    if (probe?.state === 'Responsive') return 'Lecteur connecté';
    const labels: Record<NfcReaderStatus['readerStatus'], string> = {
      Starting: 'Démarrage',
      Ready: 'Lecteur prêt',
      CardRead: 'Carte détectée',
      Disconnected: 'Lecteur déconnecté',
      Error: 'Erreur lecteur',
    };
    return labels[this.reader.readerStatus];
  }

  get gatewayState(): 'ok' | 'unknown' {
    if (this.checking || this.starting) return 'unknown';
    return this.reader ? 'ok' : 'unknown';
  }

  get gatewayStatusLabel(): string {
    if (this.checking || this.starting) return 'Vérification…';
    return this.reader ? 'Appli Android joignable' : 'Appli Android non vérifiée';
  }

  get readerState(): 'ok' | 'ko' | 'unknown' {
    const reader = this.reader;
    if (!reader || this.checking || this.starting) return 'unknown';
    if (reader.readerStatus === 'Disconnected' || reader.readerStatus === 'Error'
      || reader.hardwareProbe?.state === 'Unresponsive') return 'ko';
    if (reader.hardwareProbe?.state === 'Responsive'
      && (reader.readerStatus === 'Ready' || reader.readerStatus === 'CardRead')) return 'ok';
    return 'unknown';
  }

  get sessionLinkLabel(): string {
    if (this.active) return 'Session de pointage active sur ce poste';
    if (this.paused) return 'Pointage suspendu sur ce poste';
    if (this.recovering) return 'Reconnexion de la session en cours';
    return 'Pointage arrêté sur ce poste';
  }

  get stopButtonLabel(): string {
    if (this.starting) return 'Annuler l’activation';
    if (this.recovering && !this.sessionPending) return 'Arrêter les tentatives';
    return 'Suspendre le pointage';
  }

  get stopButtonTooltip(): string {
    if (this.starting) return 'Interrompt l’activation de la badgeuse en cours.';
    if (this.recovering && !this.sessionPending) return 'Arrête les tentatives de reconnexion automatique à la badgeuse.';
    return 'Arrête les lectures de badge sur ce poste et libère la badgeuse pour un autre poste. Le pointage manuel reste disponible.';
  }

  get readerIndicatorColor(): 'secondary' | 'warning' | 'danger' | 'success' {
    if (this.checking || this.starting || this.reader?.readerStatus === 'Starting') return 'warning';
    if (this.error && this.readerErrorConfirmed) return 'danger';
    const probe = this.reader?.hardwareProbe;
    if (probe?.state === 'Unresponsive') return 'danger';
    if (probe?.state === 'Responsive') {
      return 'success';
    }
    if (this.reader?.readerStatus === 'Ready' || this.reader?.readerStatus === 'CardRead') return 'warning';
    if (this.reader?.readerStatus === 'Disconnected' || this.reader?.readerStatus === 'Error') return 'danger';
    if (this.error) return 'warning';
    return 'secondary';
  }

  /** Libellé court du bouton ; les détails restent dans l'infobulle et le panneau. */
  get readerIndicatorLabel(): string {
    if (this.checking || this.starting) return 'Vérification…';
    const probe = this.reader?.hardwareProbe;
    if (probe?.state === 'Unresponsive') return 'Non joignable';
    if (this.error && this.readerErrorConfirmed) return 'Indisponible';
    if (!this.reader) return 'Non vérifié';
    if (probe?.state === 'Responsive') {
      return 'Prêt';
    }
    switch (this.reader.readerStatus) {
      case 'Starting': return 'Démarrage';
      case 'Disconnected': return 'Déconnecté';
      case 'Error': return 'Erreur';
      default: return 'Détecté';
    }
  }

  get readerIndicatorMessage(): string {
    if (!this.reader) return this.error || this.readerIndicatorLabel;
    const probe = this.reader.hardwareProbe;
    if (probe?.state === 'Responsive') {
      return `${this.readerLabel}. ${probe.message}${this.error ? ` ${this.error}.` : ''} Vérifiez la lecture avec une carte.`;
    }
    if (probe?.state === 'Unresponsive') {
      return `${this.readerLabel}. ${probe.message} Vérifiez l’alimentation USB et le bouton POWER à droite.`;
    }
    if (probe?.state === 'Unverified') return `${this.readerLabel}. ${probe.message}`;
    const error = this.error ? ` ${this.error}.` : '';
    return `${this.readerLabel}.${error} Cliquez pour ouvrir le diagnostic.`;
  }

  get checkInState(): 'inactive' | 'ready' | CheckInFeedback {
    return this.active ? this.checkInFeedback ?? 'ready' : 'inactive';
  }

  get checkInIndicatorLabel(): string {
    switch (this.checkInState) {
      case 'ready': return 'Prêt';
      case 'checking': return 'Vérification…';
      case 'accepted': return 'Accepté';
      case 'refused': return 'Refusé';
      case 'inactive': return this.starting ? 'Activation…' : this.paused ? 'Suspendu' : 'Arrêté';
    }
  }

  get checkInIndicatorColor(): string {
    switch (this.checkInState) {
      case 'ready': return 'primary';
      case 'checking': return 'warning';
      case 'accepted': return 'success';
      case 'refused': return 'danger';
      case 'inactive': return 'secondary';
    }
  }

  get checkInIndicatorMessage(): string {
    if (this.checkInState === 'accepted' || this.checkInState === 'refused') {
      return this.lastReading?.message || this.checkInIndicatorLabel;
    }
    return this.active ? this.checkInIndicatorLabel : this.unavailableReason || this.error || this.notice || this.checkInIndicatorLabel;
  }

  get compactIndicatorDescription(): string {
    if (this.checking || this.starting) return 'Vérification du lecteur NFC';
    if (this.paused) return 'Pointage NFC suspendu sur ce poste';
    if (!this.reader) return this.error ? 'Lecteur NFC non trouvé / non connecté' : 'Lecteur NFC : état non vérifié';
    if (this.reader.readerStatus === 'Disconnected'
      || this.reader.hardwareProbe?.state === 'Unresponsive') return 'Lecteur NFC non trouvé / non connecté';
    if (this.reader.readerStatus === 'Error') return 'Lecteur NFC : erreur';
    if (this.checkInState === 'checking') return 'Pointage NFC en cours';
    if (this.checkInState === 'accepted') return 'Pointage NFC accepté';
    if (this.checkInState === 'refused') return 'Pointage NFC refusé';
    if (this.active) return 'Pointage NFC actif';
    if (this.recovering) return 'Lecteur NFC : reconnexion en cours';
    if (this.reader.hardwareProbe?.state === 'Responsive') return 'Lecteur NFC connecté · pointage arrêté';
    return 'Lecteur NFC : état non vérifié';
  }

  get compactIndicatorState(): NfcIndicatorState {
    if (this.paused) return 'paused';
    if (!this.recovering && !(this.error && this.readerErrorConfirmed)
      && this.reader?.hardwareProbe?.state === 'Responsive'
      && this.reader.readerStatus !== 'Disconnected' && this.reader.readerStatus !== 'Error') return 'connected';
    return 'disconnected';
  }

  ngOnChanges(): void {
    const key = this.gameKey;
    const tournamentChanged = this.previousGameKey !== key;
    const eligible = !this.unavailableReason;
    if (tournamentChanged) {
      this.previousGameKey = key;
      this.paused = false;
      this.operation?.abort('cancelled');
    }
    if (this.session && !this.session.signal.aborted && (this.sessionKey !== key || !eligible)) {
      this.stopSession('Pointage NFC arrêté : le tournoi ou ses conditions d’activation ont changé.', false);
    }
    if (!eligible) {
      this.autoStartRequested = false;
      this.cancelTabletRecovery();
    }
    else if (tournamentChanged || !this.wasEligible) this.autoStartRequested = !this.paused;
    this.wasEligible = eligible;
    this.startAutomaticallyIfRequested();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.leavePage();
  }

  @HostListener('window:pagehide')
  leavePage(): void {
    this.stopSession();
    this.operation?.abort('cancelled');
  }

  panelOpened(open: boolean): void {
    this.panelOpen = open;
    if (open && !this.busy && !this.starting) void this.refreshStatus();
  }

  async refreshStatus(): Promise<void> {
    if (this.busy || this.starting) return;
    const abort = new AbortController();
    this.operation = abort;
    this.checking = true;
    this.error = '';
    this.readerErrorConfirmed = false;
    this.reader = null;
    try {
      const reader = await this.timed(abort, 5000, signal => this.readStatus(signal));
      if (!abort.signal.aborted) {
        this.reader = reader;
        if (this.sessionPending && (reader.readerStatus === 'Disconnected' || reader.readerStatus === 'Error'
          || reader.hardwareProbe?.state === 'Unresponsive')) {
          this.stopSession('Pointage NFC arrêté : le lecteur est indisponible.', false);
          this.recovering = true;
        }
      }
    } catch (error) {
      this.reportError(error, abort);
      if (!abort.signal.aborted || abort.signal.reason === 'timeout') {
        const recover = this.sessionPending && !this.paused;
        this.stopSession('Pointage NFC arrêté : la liaison avec la badgeuse est perdue.', false);
        if (recover) this.recovering = true;
      }
    } finally {
      this.checking = false;
      if (this.operation === abort) this.operation = undefined;
      this.startAutomaticallyIfRequested();
    }
  }

  async startSession(): Promise<void> {
    if (this.busy || this.sessionPending) return;
    if (this.unavailableReason) {
      this.error = this.unavailableReason;
      return;
    }
    this.cancelTabletRecovery();
    this.paused = false;
    this.autoStartRequested = false;
    const abort = new AbortController();
    const key = this.gameKey;
    this.session = abort;
    this.sessionState.emit(true);
    this.sessionFinished = new Promise<void>(resolve => { this.finishSession = resolve; });
    this.sessionKey = key;
    this.starting = true;
    this.error = '';
    this.readerErrorConfirmed = false;
    this.notice = '';
    this.lastReading = null;
    this.clearCheckInFeedback();
    this.reader = null;
    let lockBusyMessage = '';
    try {
      this.reader = await this.timed(abort, 5000, signal => this.readStatus(signal));
      if (!this.isCurrent(abort, key)) return;
      if (this.reader.hardwareProbe?.state === 'Unresponsive') {
        throw new Error(`Impossible d’activer le pointage : ${this.readerIndicatorMessage}`);
      }
      if (this.reader.readerStatus !== 'Ready' && this.reader.readerStatus !== 'CardRead') {
        throw new Error(`Impossible d’activer le pointage : ${this.readerLabel}.`);
      }
      const lease = await this.acquireLease('checkin', this.game.tournament?.name ?? 'Pointage NFC', abort);
      if (!this.isCurrent(abort, key)) return;
      if (this.reader.capturing) throw new Error('Une lecture est déjà en cours dans un autre écran ou onglet.');
      await this.openTabletSession(this.game.tournament?.name ?? '', lease, abort);
      if (!this.isCurrent(abort, key)) return;
      this.starting = false;
      this.active = true;
      while (this.isCurrent(abort, key)) {
        let uid: string;
        try {
          uid = await this.timed(abort, 35000, signal => this.acquireUid(signal));
        } catch (error) {
          if (error instanceof NfcCaptureTimeoutError && this.isCurrent(abort, key)) {
            this.reader = await this.timed(abort, 5000, signal => this.readStatus(signal));
            if (this.reader.readerStatus !== 'Ready') {
              throw new Error(`Pointage NFC arrêté : ${this.reader.hardwareProbe?.message || this.readerLabel}`);
            }
            continue;
          }
          throw error;
        }
        if (this.isCurrent(abort, key)) await this.checkInUid(uid, abort, key);
      }
    } catch (error) {
      if (error instanceof NfcLockBusyError && !abort.signal.aborted) {
        lockBusyMessage = error.message;
      } else {
        this.reportError(error, abort);
      }
      if (!lockBusyMessage && (!abort.signal.aborted || abort.signal.reason === 'timeout')
        && !this.destroyed && !this.paused && !this.unavailableReason) {
        this.recovering = true;
      }
    } finally {
      if (this.session === abort) {
        await this.finishTabletSession();
        this.clearCheckInFeedback();
        this.active = false;
        this.starting = false;
        this.session = undefined;
        this.sessionState.emit(false);
        this.finishSession?.();
        this.finishSession = undefined;
        this.sessionFinished = undefined;
        if (lockBusyMessage && !this.destroyed && !abort.signal.aborted) this.lockBusy.emit(lockBusyMessage);
        else if (this.recovering) this.scheduleTabletRecovery();
        else this.startAutomaticallyIfRequested();
      }
    }
  }

  stopSession(message = 'Pointage NFC suspendu.', manualPause = true): void {
    this.cancelTabletRecovery();
    if (manualPause) this.paused = true;
    this.autoStartRequested = false;
    this.session?.abort('cancelled');
    this.clearCheckInFeedback();
    this.active = false;
    this.starting = false;
    this.notice = message;
  }

  private cancelTabletRecovery(): void {
    this.recovering = false;
    window.clearTimeout(this.recoveryTimer);
    this.recoveryTimer = undefined;
    this.recoveryAbort?.abort('cancelled');
    this.recoveryAbort = undefined;
  }

  private scheduleTabletRecovery(): void {
    if (!this.recovering || this.recoveryTimer !== undefined || this.recoveryAbort) return;
    this.recoveryTimer = window.setTimeout(() => {
      this.recoveryTimer = undefined;
      void this.recoverTablet();
    }, TABLET_STATUS_INTERVAL_MS);
  }

  private async recoverTablet(): Promise<void> {
    if (!this.recovering || this.destroyed || this.paused || this.unavailableReason) {
      this.cancelTabletRecovery();
      return;
    }
    if (this.busy || this.sessionPending) {
      this.scheduleTabletRecovery();
      return;
    }
    const abort = new AbortController();
    this.recoveryAbort = abort;
    try {
      const reader = await this.timed(abort, 5000, signal => this.readStatus(signal));
      if (!this.recovering || abort.signal.aborted || this.destroyed || this.paused || this.unavailableReason) return;
      this.reader = reader;
      if (!this.busy && !this.sessionPending && reader.readerStatus === 'Ready'
        && reader.hardwareProbe?.state !== 'Unresponsive') {
        this.recovering = false;
        this.error = '';
        this.notice = '';
        void this.startSession();
      }
    } catch (error) {
      if (!abort.signal.aborted || abort.signal.reason === 'timeout') {
        console.warn('[Pointage NFC] Vérification de reconnexion de la tablette impossible', error);
      }
    } finally {
      if (this.recoveryAbort === abort) this.recoveryAbort = undefined;
      this.scheduleTabletRecovery();
    }
  }

  async stopForModeChange(): Promise<boolean> {
    if (this.busy || this.checkInState === 'checking') return false;
    const finished = this.sessionFinished;
    this.stopSession();
    if (finished) await finished;
    return true;
  }

  private startAutomaticallyIfRequested(): void {
    if (this.autoStartRequested && !this.destroyed && !this.paused && !this.unavailableReason
      && !this.busy && !this.sessionPending) {
      void this.startSession();
    }
  }

  private isCurrent(abort: AbortController, key: string): boolean {
    return !this.destroyed && !abort.signal.aborted && key === this.gameKey && !this.unavailableReason;
  }

  private async checkInUid(uid: string, abort: AbortController, key: string): Promise<void> {
    this.clearCheckInFeedback();
    this.checkInFeedback = 'checking';
    try {
      const card = await this.bridge.get(uid);
      if (!this.isCurrent(abort, key)) return;
      if (!card) throw new Error('Carte inconnue.');
      if (card.status !== 'ACTIVE' || !card.licenseNumber || card.stockState === 'LOST' || card.stockState === 'RETIRED') {
        throw new Error('Carte désactivée, non attribuée ou indisponible.');
      }
      const license = card.licenseNumber.trim().padStart(8, '0');
      const players = this.game.gamers.filter(gamer => gamer.license.padStart(8, '0') === license);
      if (players.length === 0) throw new Error('Le titulaire n’est pas inscrit à ce tournoi.');
      if (players.length > 1) throw new Error('Plusieurs inscriptions correspondent au titulaire : vérifiez la liste des joueurs.');
      const gamer = players[0];
      if (!gamer.is_member || !gamer.member_id) throw new Error('Le titulaire ne correspond pas à un adhérent du tournoi.');
      const member = await this.members.readMember(gamer.member_id);
      if (!this.isCurrent(abort, key)) return;
      if (!member || member.license_number.padStart(8, '0') !== license || member.lifecycleStatus !== 'ACTIVE') {
        throw new Error('Adhérent introuvable, non actif ou identité non confirmée.');
      }
      const alreadyCheckedIn = gamer.validated;
      const accepted = await this.fees.checkInByNfc(license, abort.signal, this.lease?.token);
      if (!this.isCurrent(abort, key)) return;
      this.lastReading = {
        uid, accepted, at: new Date(),
        message: accepted
          ? `${gamer.firstname} ${gamer.lastname} : ${alreadyCheckedIn ? 'déjà pointé par carte' : 'pointage carte confirmé'}.`
          : `${gamer.firstname} ${gamer.lastname} : pointage refusé ou non confirmé. Consultez le message de pointage.`,
      };
      this.sound.play(accepted);
      if (!await this.reportToTablet(abort) || !this.isCurrent(abort, key)) return;
      this.showCheckInFeedback(accepted);
      if (accepted) {
        this.highlightedPlayer = { gamer, alreadyCheckedIn };
      }
      this.showTraceReading();
      if (accepted && !alreadyCheckedIn) this.checkedIn.emit();
    } catch (error) {
      if (!this.isCurrent(abort, key)) return;
      console.error('[Pointage NFC] Vérification de carte impossible:', error);
      this.lastReading = {
        uid, accepted: false, at: new Date(),
        message: error instanceof Error ? error.message : 'Vérification de la carte impossible. Aucun pointage confirmé.',
      };
      this.sound.play(false);
      if (!await this.reportToTablet(abort) || !this.isCurrent(abort, key)) return;
      this.showCheckInFeedback(false);
      this.showTraceReading();
    }
  }

  private async reportToTablet(abort: AbortController): Promise<boolean> {
    if (!this.lastReading) throw new Error('Résultat du pointage absent.');
    try {
      await this.tablet.report(this.lastReading.accepted, this.lastReading.message);
      this.verdictUnconfirmed = false;
      return true;
    } catch (error) {
      console.error('[Pointage NFC] Verdict non transmis à la tablette', error);
      this.error = 'Le verdict n’a pas pu être transmis à la badgeuse. Vérifiez le pointage avant de réessayer.';
      if (this.lastReading.accepted) {
        this.verdictUnconfirmed = true;
        this.toast.showWarning(
          'Pointage NFC',
          'Le pointage a été enregistré mais le verdict n’a pas atteint la badgeuse. Vérifiez le tournoi ; si tous les joueurs sont pointés, validez les droits manuellement.',
          true,
        );
      }
      this.recovering = true;
      abort.abort('lock-lost');
      return false;
    }
  }

  private showCheckInFeedback(accepted: boolean): void {
    this.clearCheckInFeedback();
    this.checkInFeedback = accepted ? 'accepted' : 'refused';
    this.feedbackTimer = window.setTimeout(
      () => this.clearCheckInFeedback(),
      accepted ? CHECK_IN_CONFIRMATION_DURATION_MS : REFUSED_CHECK_IN_DURATION_MS,
    );
  }

  private clearCheckInFeedback(): void {
    window.clearTimeout(this.feedbackTimer);
    this.feedbackTimer = undefined;
    this.checkInFeedback = undefined;
    this.highlightedPlayer = null;
  }

  private showTraceReading(): void {
    const reading = this.lastReading;
    if (this.fees.sys_conf?.trace_mode !== true || !reading) return;
    const message = `${reading.message} (UID : ${reading.uid})`;
    if (reading.accepted) this.toast.showSuccess('Pointage NFC', message);
    else this.toast.showWarning('Pointage NFC', message);
  }

  private async timed<T>(abort: AbortController, timeout: number, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const timer = window.setTimeout(() => abort.abort('timeout'), timeout);
    try {
      return await action(abort.signal);
    } finally {
      window.clearTimeout(timer);
    }
  }

  private reportError(error: unknown, abort: AbortController): void {
    if (abort.signal.aborted && abort.signal.reason !== 'timeout') return;
    console.error('[Pointage NFC]', error);
    this.readerErrorConfirmed = !(error instanceof NfcCaptureTimeoutError || abort.signal.reason === 'timeout');
    this.error = abort.signal.reason === 'timeout'
      ? 'La badgeuse ne répond pas dans le délai prévu. Vérifiez la connexion puis réessayez.'
      : error instanceof Error ? error.message : 'Opération NFC impossible.';
  }
}
