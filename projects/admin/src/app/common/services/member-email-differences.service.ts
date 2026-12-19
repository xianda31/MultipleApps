import { Injectable } from '@angular/core';
import { FormControl, Validators } from '@angular/forms';
import { FFB_proxyService } from '../ffb/services/ffb.service';
import { Member } from '../interfaces/member.interface';
import { normalizeMemberEmail } from './member-email.util';

export interface MemberEmailDifference {
  member: Member;
  ffbEmail: string;
}

@Injectable({ providedIn: 'root' })
export class MemberEmailDifferencesService {
  constructor(private readonly ffb: FFB_proxyService) {}

  async check(members: Member[]): Promise<{ differences: MemberEmailDifference[]; failures: Member[] }> {
    const candidates = members.filter(member =>
      member.lifecycleStatus === 'ACTIVE' && typeof member.person_id === 'number' && member.person_id > 0);
    const differences: MemberEmailDifference[] = [];
    const failures: Member[] = [];
    for (let offset = 0; offset < candidates.length; offset += 5) {
      const batch = candidates.slice(offset, offset + 5);
      const persons = await Promise.all(batch.map(async member => {
        try {
          return await this.ffb.getFFBPerson(member.person_id!);
        } catch (error) {
          console.error('[MemberSync] FFB person lookup failed', { memberId: member.id, error });
          return null;
        }
      }));
      persons.forEach((person, index) => {
        const member = batch[index];
        if (!person) {
          failures.push(member);
          return;
        }
        const memberLicense = member.license_number?.replace(/^0+/, '');
        const personLicense = person.license_number?.replace(/^0+/, '');
        if (memberLicense && personLicense && memberLicense !== personLicense) {
          console.error('[MemberSync] FFB identity does not match member', { memberId: member.id });
          failures.push(member);
          return;
        }
        const email = normalizeMemberEmail(person.email);
        if (!email || Validators.email(new FormControl(email)) || email.includes('?')
          || email === normalizeMemberEmail(member.email)) return;
        differences.push({ member, ffbEmail: email });
      });
    }
    return { differences, failures };
  }
}
