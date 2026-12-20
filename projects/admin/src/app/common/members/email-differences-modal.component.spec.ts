import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { AccountInvitationService } from '../services/account-invitation.service';
import { MemberEmailDifferencesService, MemberEmailDifference } from '../services/member-email-differences.service';
import { ToastService } from '../services/toast.service';
import { EmailDifferencesModalComponent } from './email-differences-modal.component';

describe('EmailDifferencesModalComponent', () => {
  const difference: MemberEmailDifference = {
    member: {
      id: 'member-1', firstname: 'Alex', lastname: 'EXAMPLE', gender: 'U',
      license_number: '01234567', birthdate: '', city: '', email: 'alex@example.fr',
      phone_one: '', license_taken_at: '', license_status: 'unregistered',
      membership_date: '2026-09-01', accept_mailing: false, lifecycleStatus: 'ACTIVE',
    },
    ffbEmail: 'alex.ffb@example.fr',
  };

  it('blocks corrections while account lookup is pending or unavailable', fakeAsync(() => {
    let rejectLookup!: (error: Error) => void;
    const listUsers = jasmine.createSpy('listUsers').and.returnValue(
      new Promise((_resolve, reject) => { rejectLookup = reject; }),
    );
    const changeEmail = jasmine.createSpy('changeEmail');
    TestBed.configureTestingModule({
      imports: [EmailDifferencesModalComponent],
      providers: [
        { provide: NgbActiveModal, useValue: { dismiss: jasmine.createSpy('dismiss') } },
        { provide: MemberEmailDifferencesService, useValue: { differences$: of([difference]), remove: jasmine.createSpy('remove') } },
        { provide: AccountInvitationService, useValue: { changeEmail } },
        { provide: ToastService, useValue: { showSuccess: jasmine.createSpy('showSuccess') } },
      ],
    });

    const fixture = TestBed.createComponent(EmailDifferencesModalComponent);
    Object.defineProperty(fixture.componentInstance, 'client', { value: { queries: { listUsers } } });
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const applyButton = root.querySelector<HTMLButtonElement>('.btn-warning')!;
    expect(applyButton.disabled).toBeTrue();

    const confirmSpy = spyOn(window, 'confirm').and.returnValue(true);
    rejectLookup(new Error('Account service unavailable'));
    flushMicrotasks();
    fixture.detectChanges();

    expect(root.textContent).toContain('Statut du compte inconnu : correction bloquée');
    expect(root.textContent).toContain('Account service unavailable');
    expect(applyButton.disabled).toBeTrue();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(changeEmail).not.toHaveBeenCalled();
  }));
});
