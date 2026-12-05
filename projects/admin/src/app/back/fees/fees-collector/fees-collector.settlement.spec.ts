import { Game_status } from '../fees.interface';
import { ToastService } from '../../../common/services/toast.service';
import { FeesCollectorService } from './fees-collector.service';

describe('FeesCollectorService settlement protection', () => {
  function pendingPromise<T>(): Promise<T> {
    return new Promise<T>(() => undefined);
  }

  it('refuses to reset a tournament after settlement has started', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key',
      'readGameSettlementStatus',
      'listGameCheckIns',
      'deleteGameCheckIns',
      'deleteGameFeeConfiguration',
      'deleteGame',
    ]);
    dbHandler.create_custom_key.and.returnValue('2026/2027_338131');
    dbHandler.readGameSettlementStatus.and.resolveTo('failed');
    const toastService = jasmine.createSpyObj('ToastService', ['showError']);
    Object.assign(service as object, {
      DBhandler: dbHandler,
      systemDataService: {
        get_season: () => '2026/2027',
      },
      toastService,
    });

    const reset = await service.reset_tournament_state({
      id: 338131,
      date: '2026-10-16',
      title: 'Tournoi',
      entryCount: 56,
      status: Game_status.RECOVERED,
    });

    expect(reset).toBeFalse();
    expect(toastService.showError).toHaveBeenCalledWith(
      'Remise à zéro impossible',
      'Une clôture a déjà commencé et peut avoir débité des cartes. Une intervention est requise.',
    );
    expect(dbHandler.deleteGameCheckIns).not.toHaveBeenCalled();
    expect(dbHandler.deleteGameFeeConfiguration).not.toHaveBeenCalled();
    expect(dbHandler.deleteGame).not.toHaveBeenCalled();
  });

  it('resets a recovered tournament when settlement never started', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key',
      'readGameSettlementStatus',
      'listGameCheckIns',
      'deleteGameCheckIns',
      'deleteGameFeeConfiguration',
      'deleteGame',
    ]);
    dbHandler.create_custom_key.and.returnValue('2026/2027_338131');
    dbHandler.readGameSettlementStatus.and.resolveTo(null);
    dbHandler.listGameCheckIns.and.resolveTo([]);
    dbHandler.deleteGameCheckIns.and.resolveTo();
    dbHandler.deleteGameFeeConfiguration.and.resolveTo();
    dbHandler.deleteGame.and.resolveTo(true);
    Object.assign(service as object, {
      DBhandler: dbHandler,
      systemDataService: {
        get_season: () => '2026/2027',
      },
      game: { season: '2026/2027', tournament: { id: 338131 }, gamers: [] },
      toastService: jasmine.createSpyObj('ToastService', ['showError']),
    });
    spyOn(service, 'refreshGamePlayers').and.resolveTo();
    spyOn(service, 'refreshFeeConfiguration').and.resolveTo();
    spyOn<any>(service, 'stopCheckInSync');
    spyOn<any>(service, 'stopFeeConfigurationSync');
    spyOn(service, 'set_game');

    const tournament = {
      id: 338131,
      date: '2026-10-16',
      title: 'Tournoi',
      entryCount: 56,
      status: Game_status.RECOVERED,
    };
    const reset = await service.reset_tournament_state(tournament);

    expect(reset).toBeTrue();
    expect(dbHandler.deleteGameCheckIns).toHaveBeenCalledOnceWith('2026/2027_338131');
    expect(dbHandler.deleteGameFeeConfiguration).toHaveBeenCalledOnceWith('2026/2027_338131');
    expect(dbHandler.deleteGame).toHaveBeenCalledOnceWith('2026/2027', 338131);
    expect(service.set_game).toHaveBeenCalledOnceWith(tournament);
  });

  it('warns persistently for each euro check-in before erasing shared data', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key', 'readGameSettlementStatus', 'listGameCheckIns',
      'deleteGameCheckIns', 'deleteGameFeeConfiguration', 'deleteGame',
    ]);
    dbHandler.create_custom_key.and.returnValue('game-1');
    dbHandler.readGameSettlementStatus.and.resolveTo(null);
    dbHandler.listGameCheckIns.and.resolveTo([
      { gameId: 'game-1', license: '1', mode: 'euro', source: 'manual', updatedBy: 'test' },
      { gameId: 'game-1', license: '2', mode: 'unpointed', source: 'manual', updatedBy: 'test' },
      { gameId: 'game-1', license: '4', mode: 'euro', source: 'manual', updatedBy: 'test' },
    ]);
    dbHandler.deleteGameCheckIns.and.resolveTo();
    dbHandler.deleteGameFeeConfiguration.and.resolveTo();
    dbHandler.deleteGame.and.resolveTo(true);
    const toast = jasmine.createSpyObj<ToastService>('ToastService', ['showWarning', 'showError']);
    Object.assign(service, {
      DBhandler: dbHandler,
      systemDataService: { get_season: () => '2026/2027' },
      game: {
        season: '2026/2027', tournament: { id: 1 }, gamers: [
          { license: '1', firstname: 'Jean', lastname: 'EXEMPLE', price: 3, validated: false, enabled: true, in_euro: false },
          { license: '2', firstname: 'Anne', lastname: 'ANNULE', price: 3, validated: true, enabled: true, in_euro: true },
          { license: '3', firstname: 'Marie', lastname: 'PAYE', price: 4, validated: true, enabled: true, in_euro: true },
          { license: '5', firstname: 'Pierre', lastname: 'CARTE', price: 3, validated: true, enabled: true, in_euro: false },
        ],
      },
      _game$: { next: () => {} }, toastService: toast,
    });
    spyOn(service, 'refreshGamePlayers').and.resolveTo();
    spyOn(service, 'refreshFeeConfiguration').and.resolveTo();
    spyOn<any>(service, 'stopPlayersSync');
    spyOn<any>(service, 'stopCheckInSync');
    spyOn<any>(service, 'stopFeeConfigurationSync');
    spyOn(service, 'set_game');
    dbHandler.deleteGameCheckIns.and.callFake(async () => {
      expect(toast.showWarning).toHaveBeenCalledTimes(3);
    });

    const reset = await service.reset_tournament_state({
      id: 1, date: '2026-10-16', title: 'Tournoi', entryCount: 4, status: Game_status.RECOVERED,
    });

    expect(reset).toBeTrue();
    expect(toast.showWarning.calls.allArgs().map(args => args[1])).toEqual([
      jasmine.stringMatching(/Jean EXEMPLE.*3,00/),
      jasmine.stringMatching(/Marie PAYE.*4,00/),
      jasmine.stringMatching(/Licence 4/),
    ]);
    expect(toast.showWarning.calls.allArgs().every(args => args[2] === true)).toBeTrue();
  });

  it('does not erase the tournament when shared check-ins cannot be checked', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key', 'readGameSettlementStatus', 'listGameCheckIns', 'deleteGameCheckIns',
    ]);
    dbHandler.create_custom_key.and.returnValue('game-1');
    dbHandler.readGameSettlementStatus.and.resolveTo(null);
    dbHandler.listGameCheckIns.and.rejectWith(new Error('offline'));
    const toast = jasmine.createSpyObj('ToastService', ['showWarning', 'showError']);
    Object.assign(service, {
      DBhandler: dbHandler, systemDataService: { get_season: () => '2026/2027' },
      game: { season: '2026/2027', tournament: { id: 1 }, gamers: [] }, toastService: toast,
    });
    spyOn(service, 'refreshGamePlayers').and.resolveTo();
    spyOn(service, 'refreshFeeConfiguration').and.resolveTo();

    const reset = await service.reset_tournament_state({
      id: 1, date: '2026-10-16', title: 'Tournoi', entryCount: 0, status: Game_status.RECOVERED,
    });
    expect(reset).toBeFalse();
    expect(dbHandler.deleteGameCheckIns).not.toHaveBeenCalled();
    expect(toast.showWarning).not.toHaveBeenCalled();
    expect(toast.showError).toHaveBeenCalled();
  });

  it('stops when the shared preflight times out without acquiring a lock', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key',
      'readGameFeeConfiguration',
      'listGameCheckIns',
      'acquireGameSettlement',
    ]);
    dbHandler.create_custom_key.and.returnValue('2026/2027_338131');
    dbHandler.readGameFeeConfiguration.and.returnValue(pendingPromise());
    spyOn(service, 'refreshGamePlayers').and.resolveTo();
    const toastService = jasmine.createSpyObj('ToastService', ['showError', 'showWarning']);
    Object.assign(service as object, {
      DBhandler: dbHandler,
      toastService,
      settlementPreflightTimeoutMs: 1,
      settlementInProgress: false,
      game: {
        season: '2026/2027',
        tournament: { id: 338131 },
        gamers: [],
      },
    });

    const saved = await service.save_fees();

    expect(saved).toBeFalse();
    expect(dbHandler.listGameCheckIns).not.toHaveBeenCalled();
    expect(dbHandler.acquireGameSettlement).not.toHaveBeenCalled();
    expect(toastService.showError).toHaveBeenCalledWith(
      'Clôture impossible',
      'Les données partagées n’ont pas pu être vérifiées. Aucune carte n’a été débitée.',
    );
  });

  it('prevents two simultaneous settlements on the same instance', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const toastService = jasmine.createSpyObj('ToastService', ['showError', 'showWarning']);
    Object.assign(service as object, {
      toastService,
      settlementInProgress: true,
    });

    const saved = await service.save_fees();

    expect(saved).toBeFalse();
    expect(toastService.showWarning).toHaveBeenCalledWith(
      'droits de table',
      'La clôture est déjà en cours sur cet appareil.',
    );
  });

  it('releases a newly acquired lock when the final preflight fails', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key',
      'acquireGameSettlement',
      'deleteGameSettlement',
      'failGameSettlement',
      'touchGameSettlement',
    ]);
    dbHandler.create_custom_key.and.returnValue('2026/2027_338131');
    dbHandler.acquireGameSettlement.and.resolveTo({
      outcome: 'acquired',
      settlement: {
        gameId: '2026/2027_338131',
        status: 'closing',
        lockedBy: 'operator',
        phase: 'locked',
      },
    });
    dbHandler.deleteGameSettlement.and.resolveTo();
    const gameCardService = jasmine.createSpyObj('GameCardService', ['stamp_member_card']);
    const bookService = jasmine.createSpyObj('BookService', ['create_tournament_fees_entry']);
    const toastService = jasmine.createSpyObj('ToastService', ['showError', 'showWarning']);
    Object.assign(service as object, {
      DBhandler: dbHandler,
      gameCardService,
      BookService: bookService,
      toastService,
      settlementInProgress: false,
      members: [],
      game: {
        season: '2026/2027',
        tournament: { id: 338131 },
        gamers: [],
      },
    });
    spyOn<any>(service, 'currentSettlementOwner').and.resolveTo('operator');
    spyOn<any>(service, 'settlementBrowserIdentity').and.returnValue({
      resumeToken: 'device',
      tabId: 'tab',
    });
    spyOn<any>(service, 'runSettlementPreflight').and.returnValues(
      Promise.resolve(),
      Promise.reject(new Error('Network unavailable')),
    );

    const saved = await service.save_fees();

    expect(saved).toBeFalse();
    expect(dbHandler.acquireGameSettlement).toHaveBeenCalledOnceWith(
      '2026/2027_338131',
      jasmine.objectContaining({
        lockedBy: 'operator',
        resumeToken: 'device',
        tabId: 'tab',
        totalCardPayers: 0,
      }),
    );
    expect(dbHandler.deleteGameSettlement).toHaveBeenCalledOnceWith('2026/2027_338131');
    expect(dbHandler.failGameSettlement).not.toHaveBeenCalled();
    expect(gameCardService.stamp_member_card).not.toHaveBeenCalled();
    expect(bookService.create_tournament_fees_entry).not.toHaveBeenCalled();
    expect(toastService.showError).toHaveBeenCalledWith(
      'Clôture impossible',
      'Les données partagées n’ont pas pu être vérifiées. Aucune carte n’a été débitée.',
    );
  });

  it('does not debit a stale card payer when payment changes between the two preflights', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const db = jasmine.createSpyObj('DBhandler', [
      'create_custom_key', 'acquireGameSettlement', 'deleteGameSettlement', 'touchGameSettlement',
    ]);
    db.create_custom_key.and.returnValue('game-1');
    db.acquireGameSettlement.and.resolveTo({
      outcome: 'acquired', settlement: { gameId: 'game-1', status: 'closing', phase: 'locked' },
    });
    db.deleteGameSettlement.and.resolveTo();
    const card = jasmine.createSpyObj('GameCardService', ['stamp_member_card']);
    const toast = jasmine.createSpyObj('ToastService', ['showWarning', 'showError']);
    const gamer = { license: '1', is_member: true, enabled: true, validated: true, in_euro: false };
    Object.assign(service, {
      DBhandler: db, gameCardService: card, toastService: toast, settlementInProgress: false,
      game: { season: '2026', tournament: { id: 1 }, gamers: [gamer] },
    });
    spyOn<any>(service, 'currentSettlementOwner').and.resolveTo('operator');
    spyOn<any>(service, 'settlementBrowserIdentity').and.returnValue({ resumeToken: 'device', tabId: 'tab' });
    let preflights = 0;
    spyOn<any>(service, 'runSettlementPreflight').and.callFake(async () => {
      if (++preflights === 2) gamer.in_euro = true;
    });

    expect(await service.save_fees()).toBeFalse();
    expect(db.deleteGameSettlement).toHaveBeenCalledOnceWith('game-1');
    expect(card.stamp_member_card).not.toHaveBeenCalled();
    expect(toast.showWarning).toHaveBeenCalled();
  });

  it('resumes only the missing stamp after interruption during a doubled card debit', async () => {
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    const finalizationOrder: string[] = [];
    const settlement = {
      gameId: '2026/2027_338131',
      status: 'closing' as const,
      lockedBy: 'operator',
      phase: 'cards' as const,
      resumeToken: 'device',
      tabId: 'previous-tab',
      processedLicenses: [],
      processedCardPayers: 0,
      activeLicense: '00123456',
      activeStampCountBefore: 0,
      activeStampsRequired: 2,
    };
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key',
      'acquireGameSettlement',
      'updateGameSettlementProgress',
      'completeGameSettlement',
      'recordGameSettlementError',
      'failGameSettlement',
      'touchGameSettlement',
    ]);
    dbHandler.create_custom_key.and.returnValue(settlement.gameId);
    dbHandler.acquireGameSettlement.and.resolveTo({
      outcome: 'resumed',
      settlement,
    });
    dbHandler.updateGameSettlementProgress.and.callFake(
      async (_gameId: string, progress: object) => Object.assign(settlement, progress),
    );
    dbHandler.completeGameSettlement.and.callFake(async () => {
      finalizationOrder.push('complete');
    });
    const gameCardService = jasmine.createSpyObj('GameCardService', [
      'countMemberStampsOnDate',
      'stamp_member_card',
    ]);
    gameCardService.countMemberStampsOnDate.and.returnValues(1, 2);
    gameCardService.stamp_member_card.and.resolveTo({});
    const bookService = jasmine.createSpyObj('BookService', [
      'whenBookEntriesLoaded',
      'search_tournament_fees_entry',
      'create_tournament_fees_entry',
    ]);
    bookService.whenBookEntriesLoaded.and.resolveTo();
    bookService.search_tournament_fees_entry.and.returnValue({ id: 'existing-entry' });
    const toastService = jasmine.createSpyObj('ToastService', ['showError', 'showWarning', 'showSuccess']);
    Object.assign(service as object, {
      DBhandler: dbHandler,
      gameCardService,
      BookService: bookService,
      toastService,
      settlementInProgress: false,
      members: [{ license_number: '00123456' }],
      game: {
        season: '2026/2027',
        fees_doubled: true,
        tournament: {
          id: 338131,
          date: '2026-11-02',
          name: 'ACCESSION',
        },
        gamers: [{
          license: '00123456',
          is_member: true,
          enabled: true,
          validated: true,
          in_euro: false,
          price: 4,
        }],
      },
    });
    spyOn<any>(service, 'currentSettlementOwner').and.resolveTo('operator');
    spyOn<any>(service, 'settlementBrowserIdentity').and.returnValue({
      resumeToken: 'device',
      tabId: 'new-tab',
    });
    spyOn<any>(service, 'runSettlementPreflight').and.resolveTo();
    const generateSummary = jasmine.createSpy('generateSummary').and.callFake(() => {
      finalizationOrder.push('pdf');
    });

    const saved = await service.save_fees(generateSummary);

    expect(saved).toBeTrue();
    expect(gameCardService.stamp_member_card).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ license_number: '00123456' }),
      '2026-11-02',
      false,
      { stampsRequired: 1, silent: true },
    );
    expect(bookService.create_tournament_fees_entry).not.toHaveBeenCalled();
    expect(generateSummary).toHaveBeenCalledTimes(1);
    expect(dbHandler.completeGameSettlement).toHaveBeenCalledOnceWith(settlement.gameId);
    expect(finalizationOrder).toEqual(['pdf', 'complete']);
    expect(dbHandler.recordGameSettlementError).not.toHaveBeenCalled();
    expect(dbHandler.failGameSettlement).not.toHaveBeenCalled();
  });
});
