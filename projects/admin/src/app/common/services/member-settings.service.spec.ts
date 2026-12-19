import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';
import { Member, Member_settings } from '../interfaces/member.interface';
import { FileService } from './files.service';
import { MemberSettingsService } from './member-settings.service';
import { MembersService } from './members.service';
import { ToastService } from './toast.service';

describe('MemberSettingsService', () => {
  function setup() {
    const member = {
      id: 'member-1',
      accept_mailing: true,
      city: 'Toulouse',
      email: 'member@example.test',
      phone_one: '?',
    } as Member;
    const settings: Member_settings = { ...member, accept_mailing: false };
    const modal = jasmine.createSpyObj<NgbModal>('NgbModal', ['open']);
    modal.open.and.returnValue({ componentInstance: {}, result: Promise.resolve(settings) } as ReturnType<NgbModal['open']>);
    const members = jasmine.createSpyObj<MembersService>('MembersService', ['updateMember', 'full_name']);
    const toast = jasmine.createSpyObj<ToastService>('ToastService', ['showSuccess', 'showError']);
    const service = new MemberSettingsService(modal, members, toast, {} as FileService);
    return { member, settings, members, toast, service };
  }

  it('updates the selected member and applies changes only after success', async () => {
    const { member, settings, members, service } = setup();
    let finish!: () => void;
    members.updateMember.and.returnValue(new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
    const result = firstValueFrom(service.access_settings(member));
    await Promise.resolve();

    expect(members.updateMember).toHaveBeenCalledWith({ ...member, ...settings });
    expect(member.accept_mailing).toBeTrue();
    finish();
    expect(await result).toBeTrue();
    expect(member.accept_mailing).toBeFalse();
  });

  it('leaves the selected member unchanged if saving fails', async () => {
    const { member, members, toast, service } = setup();
    spyOn(console, 'error');
    members.updateMember.and.rejectWith(new Error('save failed'));

    expect(await firstValueFrom(service.access_settings(member))).toBeFalse();
    expect(member.accept_mailing).toBeTrue();
    expect(toast.showError).toHaveBeenCalled();
  });

});
