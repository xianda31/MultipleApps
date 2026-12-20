import {
  club_tournament_extended, FEE_RATE, Game, GameCheckIn, GameFeeConfiguration, Gamer, Game_status,
} from '../fees.interface';
import { FeesCollectorService } from './fees-collector.service';
import { Subject } from 'rxjs';

describe('FeesCollectorService tournament status', () => {
  function setup(overrides: {
    game?: Partial<Game>;
    checkIns?: GameCheckIn[];
    feeConfiguration?: GameFeeConfiguration | null;
    settlement?: string | null;
    accountingEntry?: boolean;
  } = {}) {
    const game: Game = {
      season: '2026',
      fee_rate: FEE_RATE.STANDARD,
      member_trn_price: 3,
      non_member_trn_price: 5,
      fees_doubled: false,
      alphabetic_sort: false,
      tournament: { id: 1, name: 'Tournoi', date: '2026-12-01', time: '14:00' },
      gamers: [{
        license: '00000001',
        firstname: 'Jean',
        lastname: 'TEST',
        is_member: false,
        game_credits: 0,
        debt: 0,
        credit: 0,
        index: 0,
        in_euro: true,
        price: 5,
        validated: false,
        enabled: true,
        photo_url$: null,
        member_id: null,
        my_birthday: null,
      } as Gamer],
      ...overrides.game,
    };
    const dbHandler = jasmine.createSpyObj('DBhandler', [
      'create_custom_key', 'readGame', 'listGameCheckIns', 'readGameFeeConfiguration', 'readGameSettlementStatus',
    ]);
    dbHandler.create_custom_key.and.returnValue('2026_1');
    dbHandler.readGame.and.resolveTo(game);
    dbHandler.listGameCheckIns.and.resolveTo(overrides.checkIns ?? []);
    dbHandler.readGameFeeConfiguration.and.resolveTo(overrides.feeConfiguration ?? null);
    dbHandler.readGameSettlementStatus.and.resolveTo(overrides.settlement ?? null);
    const bookService = jasmine.createSpyObj('BookService', [
      'whenBookEntriesLoaded', 'search_tournament_fees_entry',
    ]);
    bookService.whenBookEntriesLoaded.and.resolveTo();
    bookService.search_tournament_fees_entry.and.returnValue(overrides.accountingEntry ? {} : undefined);
    const service = Object.create(FeesCollectorService.prototype) as FeesCollectorService;
    Object.assign(service, {
      DBhandler: dbHandler,
      systemDataService: { get_season: () => '2026' },
      BookService: bookService,
      sys_conf: {},
    });
    return { service, dbHandler, game };
  }

  it('keeps an untouched automatically initialized roster in the initial state', async () => {
    const { service, dbHandler } = setup();

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.INITIAL);
    expect(dbHandler.listGameCheckIns).toHaveBeenCalledOnceWith('2026_1');
  });

  it('refreshes an unpointed roster previously marked as manual', async () => {
    const { service } = setup({ game: { playersVersion: 1, rosterSource: 'manual' } });

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.INITIAL);
  });

  it('keeps an untouched legacy persisted roster eligible for refresh when no check-in exists', async () => {
    const { service } = setup({ game: { playersVersion: 1 } });

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.INITIAL);
  });

  it('keeps an automatically refreshed FFB roster eligible for later refreshes', async () => {
    const { service } = setup({ game: { playersVersion: 1, rosterSource: 'ffb' } });

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.INITIAL);
  });

  it('marks a tournament recovered when check-ins or changed fee configuration were saved', async () => {
    const checkIn: GameCheckIn = {
      gameId: '2026_1', license: '00000001', mode: 'euro', source: 'manual', updatedBy: 'operator',
    };
    const { service } = setup({ checkIns: [checkIn] });

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);

    const configuration: GameFeeConfiguration = {
      gameId: '2026_1', feeRate: FEE_RATE.STANDARD,
      memberPrice: 4, nonMemberPrice: 5, feesDoubled: false, updatedBy: 'operator',
    };
    const configured = setup({ feeConfiguration: configuration });
    expect(await configured.service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);
  });

  it('ignores cancelled check-ins when determining whether the roster is active', async () => {
    const checkIn: GameCheckIn = {
      gameId: '2026_1', license: '00000001', mode: 'unpointed', source: 'manual', updatedBy: 'operator',
      updatedAt: '2026-12-01T10:00:00Z',
    };

    expect(await setup({ checkIns: [checkIn] }).service.check_tournament_status(tournament()))
      .toBe(Game_status.INITIAL);
  });

  it('does not treat automatically initialized default fees as changes', async () => {
    const configuration: GameFeeConfiguration = {
      gameId: '2026_1', feeRate: FEE_RATE.STANDARD,
      memberPrice: 3, nonMemberPrice: 5, feesDoubled: false, updatedBy: 'operator',
      createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    };
    expect(await setup({ feeConfiguration: configuration }).service.check_tournament_status(tournament()))
      .toBe(Game_status.INITIAL);
  });

  it('keeps an interrupted settlement recoverable even after accounting is created', async () => {
    expect(await setup({ settlement: 'closing', accountingEntry: true }).service.check_tournament_status(tournament()))
      .toBe(Game_status.RECOVERED);
    expect(await setup({ settlement: 'failed', accountingEntry: true }).service.check_tournament_status(tournament()))
      .toBe(Game_status.RECOVERED);
    expect(await setup({ settlement: 'completed' }).service.check_tournament_status(tournament()))
      .toBe(Game_status.COMPLETED);
  });

  it('does not present an unknown settlement status as an initial tournament', async () => {
    const { service, dbHandler } = setup();
    dbHandler.readGameSettlementStatus.and.rejectWith(new Error('offline'));
    await expectAsync(service.check_tournament_status(tournament())).toBeRejected();
  });

  it('recognizes check-ins stored in the legacy game snapshot', async () => {
    const { service, game } = setup();
    game.gamers[0].validated = true;

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);
  });

  it('does not initialize a roster after the tournament was cleared during loading', async () => {
    const { service, game } = setup();
    const selected = tournament();
    const teams = new Subject<{ items: never[] }>();
    const getTournamentTeams = jasmine.createSpy('getTournamentTeams').and.returnValue(teams);
    Object.assign(service, {
      tournament: selected, game, playersSyncGeneration: 1,
      tournamentService: { getTournamentTeams },
    });
    const loading = service.set_game(selected);
    expect(getTournamentTeams).toHaveBeenCalledOnceWith('1', { refresh: true });
    Object.assign(service, { playersSyncGeneration: 2, tournament: null });
    teams.next({ items: [] });
    await expectAsync(loading).toBeRejectedWithError('Tournament changed while loading its players');
    expect(game.gamers.length).toBe(1);
  });

  function tournament(): club_tournament_extended {
    return { id: 1, date: '2026-12-01', title: 'Tournoi' } as club_tournament_extended;
  }
});
