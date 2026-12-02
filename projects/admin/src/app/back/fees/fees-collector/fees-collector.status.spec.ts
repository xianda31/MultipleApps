import {
  club_tournament_extended, FEE_RATE, Game, GameCheckIn, GameFeeConfiguration, Gamer, Game_status,
} from '../fees.interface';
import { FeesCollectorService } from './fees-collector.service';

describe('FeesCollectorService tournament status', () => {
  function setup(overrides: {
    game?: Partial<Game>;
    checkIns?: GameCheckIn[];
    feeConfiguration?: GameFeeConfiguration | null;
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
      'create_custom_key', 'readGame', 'listGameCheckIns', 'readGameFeeConfiguration',
    ]);
    dbHandler.create_custom_key.and.returnValue('2026_1');
    dbHandler.readGame.and.resolveTo(game);
    dbHandler.listGameCheckIns.and.resolveTo(overrides.checkIns ?? []);
    dbHandler.readGameFeeConfiguration.and.resolveTo(overrides.feeConfiguration ?? null);
    const bookService = jasmine.createSpyObj('BookService', [
      'whenBookEntriesLoaded', 'search_tournament_fees_entry',
    ]);
    bookService.whenBookEntriesLoaded.and.resolveTo();
    bookService.search_tournament_fees_entry.and.returnValue(undefined);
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

  it('marks a tournament recovered after the player roster was changed', async () => {
    const { service } = setup({ game: { playersVersion: 1 } });

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);
  });

  it('marks a tournament recovered when check-ins or fee configuration were saved', async () => {
    const checkIn: GameCheckIn = {
      gameId: '2026_1', license: '00000001', mode: 'unpointed', source: 'manual', updatedBy: 'operator',
    };
    const { service } = setup({ checkIns: [checkIn] });

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);

    const configuration: GameFeeConfiguration = {
      gameId: '2026_1', feeRate: FEE_RATE.STANDARD,
      memberPrice: 3, nonMemberPrice: 5, feesDoubled: false, updatedBy: 'operator',
    };
    const configured = setup({ feeConfiguration: configuration });
    expect(await configured.service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);
  });

  it('recognizes check-ins stored in the legacy game snapshot', async () => {
    const { service, game } = setup();
    game.gamers[0].validated = true;

    expect(await service.check_tournament_status(tournament())).toBe(Game_status.RECOVERED);
  });

  function tournament(): club_tournament_extended {
    return { id: 1, date: '2026-12-01', title: 'Tournoi' } as club_tournament_extended;
  }
});
