import { firstValueFrom, of, throwError } from 'rxjs';
import { FFB_proxyService } from '../../common/ffb/services/ffb.service';
import { Member } from '../../common/interfaces/member.interface';
import { FileService } from '../../common/services/files.service';
import { MembersService, MemberStatus } from '../../common/services/members.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { CompetitionService } from './competition.service';
import { Competition, CompetitionResultsMap, Player } from './competitions.interface';

describe('CompetitionService membership filtering', () => {
  const active = { license_number: '00123456', lifecycleStatus: 'ACTIVE', memberStatus: 'CLUB_LICENSEE' } as Member;
  const archived = { license_number: '02726349', lifecycleStatus: 'ARCHIVED', memberStatus: 'NON_ADHERENT' } as Member;
  const nonMember = { license_number: '00999999', lifecycleStatus: 'ACTIVE', memberStatus: 'NON_ADHERENT' } as Member;
  const player = (license_number: string, is_member = true) => ({ license_number, is_member } as Player);
  const labels = { comite: 'Pyrénées', ligue: 'Ligue', national: 'FFB' };

  function createService(members: Member[]) {
    const ffb = jasmine.createSpyObj<FFB_proxyService>('FFB_proxyService', [
      'getCurrentSeason', 'getPreviousSeasons', 'getCompetitionsSearchRaw',
      'getCompetitionDivisionResults', 'getSessionWithDateFromGroup', 'getSessionRankingAsTeams',
    ]);
    ffb.getCurrentSeason.and.resolveTo({ id: 38, label: '2026/2027', startDate: '', endDate: '' });
    ffb.getPreviousSeasons.and.resolveTo([]);
    ffb.getCompetitionsSearchRaw.and.resolveTo({ items: [] });
    const membersService = jasmine.createSpyObj<MembersService>('MembersService', [
      'listMembers', 'isActive', 'resolveMemberStatus',
    ]);
    membersService.listMembers.and.returnValue(of(members));
    membersService.isActive.and.callFake(member => member.lifecycleStatus === 'ACTIVE');
    membersService.resolveMemberStatus.and.callFake(member => member.memberStatus as MemberStatus);
    const system = jasmine.createSpyObj<SystemDataService>('SystemDataService', ['get_today_season']);
    system.get_today_season.and.returnValue('2026/2027');
    const files = jasmine.createSpyObj<FileService>('FileService', ['download_json_file', 'upload_to_S3']);
    files.upload_to_S3.and.resolveTo();
    return { service: new CompetitionService(ffb, membersService, system, files), ffb, files, membersService };
  }

  it('only recognizes active club members, including padded licence numbers', async () => {
    const { service, files, membersService } = createService([active, archived, nonMember]);
    files.download_json_file.and.resolveTo({});
    await firstValueFrom(service.getCompetionsResults('2026/2027', labels, false, []));

    expect(membersService.listMembers).toHaveBeenCalledWith(true);
    expect(service.isMember(player('123456'))).toBeTrue();
    expect(service.isMember(player('2726349'))).toBeFalse();
    expect(service.isMember(player('999999'))).toBeFalse();
    expect(service.has_a_member([player('2726349'), player('123456')])).toBeTrue();
    expect(service.has_a_member([player('2726349')])).toBeFalse();
  });

  it('repairs cached membership flags and removes teams without an eligible member on scan', async () => {
    const { service, files } = createService([active, archived, nonMember]);
    const cached: CompetitionResultsMap = {
      4575: [{
        competition: { id: 4575, organization_id: 25 } as Competition,
        teams: [
          { team_id: 1, players: [player('2726349')] },
          { team_id: 2, players: [player('2726349'), player('123456')] },
        ] as CompetitionResultsMap[number][number]['teams'],
      }],
    };
    files.download_json_file.and.resolveTo(cached);

    const results = await firstValueFrom(service.getCompetionsResults('2026/2027', labels, false, []));

    expect(results[4575][0].teams.length).toBe(1);
    expect(results[4575][0].teams[0].players.map(p => p.is_member)).toEqual([false, true]);
    expect(files.upload_to_S3).toHaveBeenCalledWith(results, 'any/', 'resultats2026_2027.txt');
  });

  it('does not publish unfiltered results if the directory cannot be loaded', async () => {
    const { files, membersService } = createService([]);
    membersService.listMembers.and.returnValue(throwError(() => new Error('Directory unavailable')));
    const ffb = jasmine.createSpyObj<FFB_proxyService>('FFB_proxyService', [
      'getCurrentSeason', 'getPreviousSeasons', 'getCompetitionsSearchRaw',
    ]);
    ffb.getCurrentSeason.and.resolveTo({ id: 38, label: '2026/2027', startDate: '', endDate: '' });
    ffb.getPreviousSeasons.and.resolveTo([]);
    ffb.getCompetitionsSearchRaw.and.resolveTo({ items: [] });
    const system = jasmine.createSpyObj<SystemDataService>('SystemDataService', ['get_today_season']);
    files.download_json_file.and.resolveTo({});
    spyOn(console, 'error');
    const service = new CompetitionService(ffb, membersService, system, files);

    await expectAsync(firstValueFrom(service.getCompetionsResults('2026/2027', labels, false, [])))
      .toBeRejectedWithError('Directory unavailable');
    expect(files.upload_to_S3).not.toHaveBeenCalled();
  });

  it('loads every local group when a multi-group stade omits group organization ids', async () => {
    const { service, ffb, files } = createService([active]);
    ffb.getCompetitionsSearchRaw.and.resolveTo({
      items: [{
        id: 4547,
        competition: { id: 79, label: "Challenge d'Hiver /2" },
        division: { id: 41, label: 'Challenge' },
      }],
    });
    ffb.getCompetitionDivisionResults.and.resolveTo([{
      groupement: { id: 25, name: 'Pyrénées', type: 'committee' },
      name: 'Pyrénées',
      phases: [{
        label: 'Finale de comité',
        hasResult: true,
        simultaneous: false,
        groups: [
          { id: 19437, label: 'FC Groupe A', resultCount: 2 },
          { id: 22006, label: 'FC Groupe B', resultCount: 2 },
        ],
      }],
    }]);
    ffb.getSessionWithDateFromGroup.and.callFake(async (groupId: number) => ({
      id: groupId === 19437 ? 278603 : 278604,
      date: '2026-11-25',
      simultaneousId: null,
      rankingKind: 'round' as const,
    }));
    ffb.getSessionRankingAsTeams.and.callFake(async (sessions) => sessions.map(session => ({
      team_id: session.id,
      players: [player(session.id === 278603 ? '123456' : '123456')],
      totalScore: 60,
    } as CompetitionResultsMap[number][number]['teams'][number])));
    files.download_json_file.and.resolveTo({});

    const results = await firstValueFrom(service.getCompetionsResults(
      '2026/2027',
      labels,
      false,
      [{ id: 25, label: 'Pyrénées', ffbCode: '5500000', type: 'committee' }],
    ));

    expect(ffb.getSessionWithDateFromGroup).toHaveBeenCalledWith(19437);
    expect(ffb.getSessionWithDateFromGroup).toHaveBeenCalledWith(22006);
    expect(results[4547].length).toBe(2);
    expect(results[4547].map(result => ({
      group: result.competition.group_label,
      teams: result.teams.map(team => team.team_id),
    }))).toEqual([
      { group: 'FC Groupe B', teams: [278604] },
      { group: 'FC Groupe A', teams: [278603] },
    ]);
  });

  it('replaces cached results created before group labels were stored', async () => {
    const { service, ffb, files } = createService([active]);
    files.download_json_file.and.resolveTo({
      4547: [{
        competition: {
          id: 4547,
          organization_id: 25,
          calculation_date: '2026-11-25',
        },
        teams: [{ players: [player('123456')] }],
      }],
    });
    ffb.getCompetitionsSearchRaw.and.resolveTo({
      items: [{
        id: 4547,
        competition: { id: 79, label: "Challenge d'Hiver /2" },
        division: { id: 41, label: 'Challenge' },
      }],
    });
    ffb.getCompetitionDivisionResults.and.resolveTo([{
      groupement: { id: 25, name: 'Pyrénées', type: 'committee' },
      name: 'Pyrénées',
      phases: [{
        label: 'Finale de comité',
        hasResult: true,
        simultaneous: false,
        groups: [
          { id: 19437, label: 'FC Groupe A', resultCount: 2 },
          { id: 22006, label: 'FC Groupe B', resultCount: 2 },
        ],
      }],
    }]);
    ffb.getSessionWithDateFromGroup.and.callFake(async (groupId: number) => ({
      id: groupId,
      date: '2026-11-25',
      simultaneousId: null,
      rankingKind: 'round' as const,
    }));
    ffb.getSessionRankingAsTeams.and.callFake(async sessions => [{
      team_id: sessions[0].id,
      rank: 1,
      players: [player('123456')],
      totalScore: 60,
    } as CompetitionResultsMap[number][number]['teams'][number]]);

    const results = await firstValueFrom(service.getCompetionsResults(
      '2026/2027',
      labels,
      false,
      [{ id: 25, label: 'Pyrénées', ffbCode: '5500000', type: 'committee' }],
    ));

    expect(ffb.getCompetitionDivisionResults).toHaveBeenCalled();
    expect(results[4547].map(entry => entry.competition.group_label)).toEqual([
      'FC Groupe B',
      'FC Groupe A',
    ]);
  });

  it('keeps another division of the same competition family from the national search', async () => {
    const { service, ffb, files } = createService([active]);
    ffb.getCompetitionsSearchRaw.and.callFake(async (_season: string, organizationId?: string) => {
      if (organizationId) {
        return {
          items: [{
            id: 4562,
            competition: { id: 7, label: 'Mixte /2' },
            division: { id: 42, label: 'Performance' },
          }],
        };
      }
      return {
        items: [
          {
            id: 4562,
            competition: { id: 7, label: 'Mixte /2' },
            division: { id: 42, label: 'Performance' },
          },
          {
            id: 4564,
            competition: { id: 7, label: 'Mixte /2' },
            division: { id: 48, label: 'Division de Ligue' },
          },
        ],
      };
    });
    ffb.getCompetitionDivisionResults.and.callFake(async (competitionId: string) => competitionId === '4564' ? [{
      groupement: { id: 6, name: 'Ligue 06 LR-PY', type: 'league' },
      name: 'Ligue 06 LR-PY',
      phases: [{
        label: 'DL Mixte /2',
        hasResult: true,
        simultaneous: false,
        groups: [{ id: 20113, label: 'DLM/2', resultCount: 8 }],
      }],
    }] : []);
    ffb.getSessionWithDateFromGroup.and.resolveTo({
      id: 278682,
      date: '2026-11-29',
      simultaneousId: null,
      rankingKind: 'round',
    });
    ffb.getSessionRankingAsTeams.and.resolveTo([{
      team_id: 15661790,
      rank: 2,
      players: [player('123456')],
      totalScore: 55.22,
    } as CompetitionResultsMap[number][number]['teams'][number]]);
    files.download_json_file.and.resolveTo({});

    const results = await firstValueFrom(service.getCompetionsResults(
      '2026/2027',
      labels,
      true,
      [{ id: 6, label: 'Ligue 06 LR-PY', ffbCode: '0006000', type: 'league' }],
    ));

    expect(results[4564][0].competition.assigned_division).toBe('Division de Ligue');
    expect(results[4564][0].competition.organization_id).toBe(6);
    expect(results[4564][0].teams[0].team_id).toBe(15661790);
  });
});
