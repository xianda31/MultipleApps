import { Member } from '../interfaces/member.interface';
import { FFB_proxyService } from '../ffb/services/ffb.service';
import { PersonV2 } from '../ffb/interface/person-v2.interface';
import { MemberEmailDifferencesService } from './member-email-differences.service';

describe('MemberEmailDifferencesService', () => {
  it('finds valid changes and reports unavailable or mismatched identities', async () => {
    const ffb = jasmine.createSpyObj<FFB_proxyService>('FFB_proxyService', ['getFFBPerson']);
    ffb.getFFBPerson.and.callFake(async id => {
      if (id === 4) return null;
      return {
        email: id === 3 ? '?' : id === 2 ? ' SAME@example.test ' : 'new@example.test',
        license_number: id === 6 ? '999' : '123', firstName: '', lastName: '', address: '', city: '', phone: null,
        seasonCategory: '', ranking: null,
      } satisfies PersonV2;
    });
    spyOn(console, 'error');
    const service = new MemberEmailDifferencesService(ffb);
    const members = [
      { id: 'm1', lifecycleStatus: 'ACTIVE', person_id: 1, license_number: '000123', email: '?' },
      { id: 'm2', lifecycleStatus: 'ACTIVE', person_id: 2, license_number: '123', email: 'same@example.test' },
      { id: 'm3', lifecycleStatus: 'ACTIVE', person_id: 3, license_number: '123', email: 'local@example.test' },
      { id: 'm4', lifecycleStatus: 'ACTIVE', person_id: 4, license_number: '123', email: 'local@example.test' },
      { id: 'm5', lifecycleStatus: 'ARCHIVED', person_id: 5, email: '?' },
      { id: 'm6', lifecycleStatus: 'ACTIVE', person_id: 6, license_number: '123', email: '?' },
    ] as Member[];

    const result = await service.check(members);
    expect(result.differences).toEqual([{ member: members[0], ffbEmail: 'new@example.test' }]);
    expect(result.failures).toEqual([members[3], members[5]]);
    expect(ffb.getFFBPerson).not.toHaveBeenCalledWith(5);
    expect(await new Promise<any[]>(resolve => {
      service.differences$.subscribe(resolve);
    })).toEqual(result.differences);
  });
});
