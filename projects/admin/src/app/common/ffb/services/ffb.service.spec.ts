import { TestBed } from '@angular/core/testing';
import { Amplify } from 'aws-amplify';
import { of } from 'rxjs';
import { SystemDataService } from '../../services/system-data.service';
import { SystemConfiguration } from '../../interfaces/system-conf.interface';
import { FFB_proxyService } from './ffb.service';

describe('FFB team registration requests', () => {
  const originalConfig = Amplify.getConfig();
  let service: FFB_proxyService;
  let fetchSpy: jasmine.Spy<typeof fetch>;

  beforeEach(() => {
    Amplify.configure({
      API: {
        REST: {
          ffbProxyApi: { endpoint: 'https://ffb.example.test', region: 'eu-west-3' },
        },
      },
    });
    TestBed.configureTestingModule({
      providers: [{
        provide: SystemDataService,
        useValue: { get_configuration: () => of({ trace_mode: false, ffb_club_code: '5500020', ffb_organization_id: '1403' }) },
      }],
    });
    service = TestBed.inject(FFB_proxyService);
    fetchSpy = spyOn(window, 'fetch');
  });

  afterEach(() => {
    Amplify.configure(originalConfig);
  });

  it('sends only one POST on HTTP 500 and propagates the FFB error without logging again', async () => {
    const reason = 'Les inscriptions sont gérées par l’entité organisatrice.';
    fetchSpy.and.callFake(async () => new Response(JSON.stringify({ message: reason }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    }));
    spyOn(console, 'error');

    await expectAsync(service.postTeam('516676', [83243, 259431])).toBeRejected();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.calls.mostRecent().args[1]?.method).toBe('POST');
    expect(console.error).not.toHaveBeenCalled();
  });

  it('preserves successful team creation', async () => {
    fetchSpy.and.callFake(async () => new Response('{}', { status: 200 }));

    await expectAsync(service.postTeam('516676', [83243, 259431])).toBeResolvedTo(true);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('loads every page of registered tournament teams', async () => {
    fetchSpy.and.callFake(async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get('currentPage'));
      const team = (id: number) => ({
        id,
        iv: 0,
        currentTeamEntry: { id: 1000 + id },
        players: [{
          id: 2000 + id,
          ffbId: 30000000 + id,
          firstName: 'Jean',
          lastName: 'Test',
          season: { id: 38, ranking: { ic: 0, iv: 0, pe: 0, pec: 0, pp: 0, ppc: 0 } },
        }, {
          id: 4000 + id,
          ffbId: 50000000 + id,
          firstName: 'Marie',
          lastName: 'Test',
          season: { id: 38, ranking: { ic: 0, iv: 0, pe: 0, pec: 0, pp: 0, ppc: 0 } },
        }],
      });
      return new Response(JSON.stringify({
        items: page === 1 ? Array.from({ length: 37 }, (_, index) => team(index + 1))
          : Array.from({ length: 13 }, (_, index) => team(index + 38)),
        pagination: {
          current_page: page,
          total_pages: 2,
          total_items: 50,
          has_next_page: page < 2,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const result = await service.getTournamentTeams('516676');

    expect(result.items.length).toBe(50);
    expect(result.items[49].id).toBe(50);
    expect(result.pagination?.total_items).toBe(50);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.calls.all()[1].args[0])).toContain('currentPage=2');
  });

  it('rejects an unavailable subsequent page rather than returning a partial list', async () => {
    fetchSpy.and.callFake(async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get('currentPage'));
      return page === 1 ? new Response(JSON.stringify({
        items: [], pagination: { current_page: 1, total_pages: 2 },
      }), { status: 200 }) : new Response('{}', { status: 400 });
    });
    spyOn(console, 'error');

    await expectAsync(service.getTournamentTeams('516676')).toBeRejected();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('finds the regularity group by label, regardless of other groups', async () => {
    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      items: [{
        organization: { id: 1403, ffbCode: '5500020' },
        phases: [{ groups: [{ id: 8, label: 'Tournoi de club' }, { id: 21334, label: 'A' }] }],
      }],
      pagination: { has_next_page: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expectAsync(service.getClubRegularityResultsGroup(38)).toBeResolvedTo(21334);
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('/api/ffb/v2/club-results?season=38');
  });

  it('rejects ambiguous groups and results from another club', async () => {
    const response = (code: string, groups: object[]) => new Response(JSON.stringify({
      items: [{ organization: { id: 1403, ffbCode: code }, phases: [{ groups }] }],
      pagination: { has_next_page: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    fetchSpy.and.resolveTo(response('5500020', [{ id: 1, label: 'A' }, { id: 2, label: 'A' }]));
    await expectAsync(service.getClubRegularityResultsGroup(38)).toBeRejected();

    fetchSpy.and.resolveTo(response('5500055', [{ id: 1, label: 'A' }]));
    await expectAsync(service.getClubRegularityResultsGroup(38)).toBeRejected();
  });

  it('rejects incomplete or empty results rather than using an old group', async () => {
    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      items: [], pagination: { has_next_page: true },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expectAsync(service.getClubRegularityResultsGroup(38)).toBeRejected();

    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      items: [], pagination: { has_next_page: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expectAsync(service.getClubRegularityResultsGroup(38)).toBeRejected();
  });

  it('uses the configured identity instead of Saint-Orens when checking the results', async () => {
    const configuration: SystemConfiguration = {
      club_identifier: '', trace_mode: false, club_bank_key: '',
      ffb_club_code: '5500055', ffb_organization_id: '1438',
      online_payment_active: false, tpe_payment_active: false, CB_fees_account: '', minimum_cb_amount: 0,
      fee_rates: [], profit_and_loss: { debit_key: '', credit_key: '' },
      revenue_and_expense_tree: { sections: [], revenues: [], expenses: [] }, banks: [],
    };
    spyOn(TestBed.inject(SystemDataService), 'get_configuration').and.returnValue(of(configuration));
    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      items: [{
        organization: { id: 1438, ffbCode: '5500055' },
        phases: [{ groups: [{ id: 12345, label: 'A' }] }],
      }],
      pagination: { has_next_page: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expectAsync(service.getClubRegularityResultsGroup(38)).toBeResolvedTo(12345);
  });

  it('returns a page of selectable clubs with validated identifiers', async () => {
    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      items: [{ type: 'club', id: 1403, ffbCode: '5500020', label: 'Bridge Club de Saint Orens' }],
      pagination: { has_next_page: true },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expectAsync(service.searchClubs('Saint', 2)).toBeResolvedTo({
      clubs: [{ name: 'Bridge Club de Saint Orens', code: '5500020', organizationId: '1403' }],
      hasNextPage: true,
    });
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('/api/ffb/v2/clubs/search?');
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('currentPage=2');
  });

  it('rejects invalid clubs or incomplete pagination instead of displaying them', async () => {
    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      items: [{ type: 'club', id: 0, ffbCode: '5500020', label: 'Club' }],
      pagination: { has_next_page: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expectAsync(service.searchClubs('Club', 1)).toBeRejected();

    fetchSpy.and.resolveTo(new Response(JSON.stringify({ items: [], pagination: {} }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    await expectAsync(service.searchClubs('Club', 1)).toBeRejected();
  });

  it('returns the official label when validating the club identity', async () => {
    fetchSpy.and.resolveTo(new Response(JSON.stringify({
      id: 1403, ffbCode: '5500020', type: 'club', label: 'Bridge Club de Saint Orens',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expectAsync(service.validateClubIdentity('5500020', '1403')).toBeResolvedTo('Bridge Club de Saint Orens');
  });

  it('uses the last published round for a multi-round competition ranking', async () => {
    fetchSpy.and.callFake(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/group-sessions?')) {
        return new Response(JSON.stringify([{
          date: '2026-10-11T10:00:00+02:00',
          session: {
            id: 277597,
            hasResult: true,
            resultImportDate: '2026-10-11T18:24:21+02:00',
            rounds: [
              { id: 830555, number: 1, hasResult: true },
              { id: 831732, number: 7, hasResult: true },
              { id: 831800, number: 8, hasResult: false },
            ],
          },
        }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/round-ranking?')) {
        return new Response(JSON.stringify([{
          id: 16458473,
          rank: 1,
          sessionScore: 7.69,
          totalScore: 109.82,
          team: {
            id: 15464392,
            label: 'PUJOL',
            player1: { id: 26081, ffbId: 1066986, firstName: 'Bernard', lastName: 'PUJOL', gender: 'M' },
            player2: null,
            player3: null,
            player4: null,
            player5: null,
            player6: null,
            player7: null,
            player8: null,
          },
        }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    });

    const target = await service.getSessionWithDateFromGroup(21847);
    expect(target).toEqual(jasmine.objectContaining({ id: 831732, rankingKind: 'round' }));

    const teams = await service.getSessionRankingAsTeams([target!]);
    expect(teams[0].team_id).toBe(15464392);
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('/round-ranking?');
    expect(String(fetchSpy.calls.mostRecent().args[0])).toContain('round_id=831732');
  });
});
