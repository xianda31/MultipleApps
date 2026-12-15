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
    return { service: new CompetitionService(ffb, membersService, system, files), files, membersService };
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
});
