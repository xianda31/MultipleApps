import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { FormBuilder, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { NgbActiveModal, NgbModalModule } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { Member } from '../../interfaces/member.interface';
import { FileService } from '../../services/files.service';
import { ImageService } from '../../services/image.service';
import { MemberSettingsService } from '../../services/member-settings.service';
import { MembersService } from '../../services/members.service';
import { SystemDataService } from '../../services/system-data.service';
import { ToastService } from '../../services/toast.service';
import { GetMemberSettingsComponent } from './get-member-settings';

@Component({ selector: 'app-nfc-member-summary', template: '' })
class NfcMemberSummaryStub {
  @Input() licenseNumber = '';
}

describe('GetMemberSettingsComponent', () => {
  function setup(phone: string, accounts: Array<{
    Username: string;
    UserStatus: string;
    Attributes: Array<{ Name: string; Value: string }>;
  }> | Error = []) {
    const activeModal = jasmine.createSpyObj<NgbActiveModal>('NgbActiveModal', ['close']);
    const listUsers = jasmine.createSpy('listUsers').and.callFake(() => accounts instanceof Error
      ? Promise.reject(accounts)
      : Promise.resolve({ data: { Users: accounts } }));
    TestBed.configureTestingModule({
      imports: [GetMemberSettingsComponent],
      providers: [
        FormBuilder,
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: FileService, useValue: {} },
        { provide: ImageService, useValue: {} },
        { provide: ToastService, useValue: {} },
        { provide: MemberSettingsService, useValue: { getAvatarUrl: () => of('') } },
        { provide: MembersService, useValue: { full_name: () => 'Test Member', iv_code: () => 'NC' } },
        { provide: SystemDataService, useValue: { get_configuration: () => of({ web_push_active: false }) } },
      ],
    }).overrideComponent(GetMemberSettingsComponent, {
      set: { imports: [CommonModule, FormsModule, ReactiveFormsModule, NgbModalModule, NfcMemberSummaryStub] },
    });
    const fixture = TestBed.createComponent(GetMemberSettingsComponent);
    Object.defineProperty(fixture.componentInstance, 'client', { value: { queries: { listUsers } } });
    fixture.componentRef.setInput('member', {
      firstname: 'Test',
      lastname: 'Member',
      license_number: '123',
      email: 'member@example.test',
      accept_mailing: true,
      city: 'Toulouse',
      phone_one: phone,
    } as Member);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, activeModal };
  }

  it('shows whether a Cognito account exists separately from club consents', fakeAsync(() => {
    const { fixture } = setup('?', [{
      Username: 'member@example.test',
      UserStatus: 'CONFIRMED',
      Attributes: [{ Name: 'email', Value: ' MEMBER@example.test ' }],
    }]);
    flushMicrotasks();
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('#club-communication-title')?.textContent).toContain('Communication club');
    expect(root.querySelector('[aria-labelledby="club-account-title"]')?.textContent).toContain('Oui');
    expect(root.querySelector('[aria-labelledby="club-consents-title"]')?.textContent).toContain('mails du Club');
  }));

  it('shows no account only after a successful Cognito lookup', fakeAsync(() => {
    const { fixture } = setup('?', []);
    flushMicrotasks();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement)
      .querySelector('[aria-labelledby="club-account-title"]')?.textContent).toContain('Non');
  }));

  it('shows the account status as unavailable when Cognito lookup fails', fakeAsync(() => {
    spyOn(console, 'error');
    const { fixture } = setup('?', new Error('Cognito unavailable'));
    flushMicrotasks();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement)
      .querySelector('[aria-labelledby="club-account-title"]')?.textContent).toContain('Indisponible');
  }));

  it('saves a changed mailing consent without changing a legacy invalid phone', () => {
    const { fixture, activeModal } = setup('?');
    const consent: HTMLInputElement = fixture.nativeElement.querySelector('#accept_mailing');
    const save: HTMLButtonElement = fixture.nativeElement.querySelector('.modal-footer button');

    consent.click();
    fixture.detectChanges();
    expect(save.disabled).toBeFalse();
    save.click();

    expect(activeModal.close).toHaveBeenCalledWith(jasmine.objectContaining({
      accept_mailing: false,
      phone_one: '?',
    }));
  });

  it('shows an error when a newly entered phone is invalid, and accepts a corrected or cleared number', () => {
    const { fixture, component, activeModal } = setup('?');
    const phone: HTMLInputElement = fixture.nativeElement.querySelector('#phone_one');
    const save: HTMLButtonElement = fixture.nativeElement.querySelector('.modal-footer button');

    phone.value = '123';
    phone.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(save.disabled).toBeFalse();
    save.click();
    fixture.detectChanges();
    expect(activeModal.close).not.toHaveBeenCalled();
    expect(phone.classList.contains('is-invalid')).toBeTrue();

    phone.value = '0612345678';
    phone.dispatchEvent(new Event('input'));
    phone.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(component.preferenceForm.valid).toBeTrue();
    expect(phone.value).toBe('06 12 34 56 78');

    phone.value = '';
    phone.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    save.click();
    expect(activeModal.close).toHaveBeenCalledWith(jasmine.objectContaining({ phone_one: '' }));
  });

  it('keeps the member email display-only in preferences', () => {
    const { fixture } = setup('?');
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).not.toContain('Modifier l’adresse');
    expect(root.textContent).toContain('member@example.test');
  });
});
