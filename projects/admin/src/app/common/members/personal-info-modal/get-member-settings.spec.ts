import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormBuilder, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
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
  @Output() open = new EventEmitter<void>();
}

describe('GetMemberSettingsComponent', () => {
  function setup(phone: string) {
    const activeModal = jasmine.createSpyObj<NgbActiveModal>('NgbActiveModal', ['close']);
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
        { provide: Router, useValue: {} },
      ],
    }).overrideComponent(GetMemberSettingsComponent, {
      set: { imports: [CommonModule, FormsModule, ReactiveFormsModule, NgbModalModule, NfcMemberSummaryStub] },
    });
    const fixture = TestBed.createComponent(GetMemberSettingsComponent);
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

  it('offers email editing only when explicitly allowed and protects unsaved changes', () => {
    const { fixture, activeModal } = setup('?');
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).not.toContain('Modifier l’adresse');
    fixture.componentRef.setInput('allowEmailEdit', true);
    fixture.detectChanges();
    const edit = Array.from(root.querySelectorAll('button'))
      .find(button => button.textContent?.includes('Modifier l’adresse'))!;
    const consent = root.querySelector<HTMLInputElement>('#accept_mailing')!;
    consent.click();
    spyOn(window, 'confirm').and.returnValue(false);
    edit.click();
    expect(activeModal.close).not.toHaveBeenCalled();
    (window.confirm as jasmine.Spy).and.returnValue(true);
    edit.click();
    expect(activeModal.close).toHaveBeenCalledWith({ action: 'edit-email' });
  });
});
