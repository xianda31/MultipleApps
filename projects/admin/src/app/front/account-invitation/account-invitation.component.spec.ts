import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { Observable, of } from 'rxjs';
import { AuthentificationService } from '../../common/authentification/authentification.service';
import { Member } from '../../common/interfaces/member.interface';
import { AccountInvitationService } from '../../common/services/account-invitation.service';
import { AppInstallService } from '../../common/services/app-install.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { AccountInvitationComponent } from './account-invitation.component';

describe('AccountInvitationComponent', () => {
  const member: Member = {
    id: 'm1', email: 'member@example.test', firstname: 'Marie', lastname: 'Exemple',
    gender: 'F', license_number: '', birthdate: '', city: '', phone_one: '',
    license_status: '', license_taken_at: '', membership_date: '', accept_mailing: false,
    lifecycleStatus: 'ACTIVE',
  };
  let component: AccountInvitationComponent;
  let fixture: ComponentFixture<AccountInvitationComponent>;
  let invitations: jasmine.SpyObj<AccountInvitationService>;
  let install: jasmine.SpyObj<AppInstallService>;
  let auth: {
    currentMember: Member | null;
    signIn: jasmine.Spy;
    signOut: jasmine.Spy;
    isRestoringSession$: Observable<boolean>;
  };

  beforeEach(() => {
    invitations = jasmine.createSpyObj('AccountInvitationService', ['inspect', 'complete']);
    install = jasmine.createSpyObj('AppInstallService', ['showForOnboarding'], {
      state: signal({ mode: 'manual', platform: 'windows' }),
    });
    install.showForOnboarding.and.resolveTo();
    auth = {
      currentMember: null,
      signIn: jasmine.createSpy('signIn'),
      signOut: jasmine.createSpy('signOut').and.resolveTo(),
      isRestoringSession$: of(false),
    };
    TestBed.configureTestingModule({
      imports: [AccountInvitationComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { fragment: 'token' } } },
        { provide: AccountInvitationService, useValue: invitations },
        { provide: AuthentificationService, useValue: auth },
        { provide: AppInstallService, useValue: install },
        { provide: SystemDataService, useValue: { get_configuration: () => of({ remembered_auth_session_days: 15 }) } },
      ],
    });
    fixture = TestBed.createComponent(AccountInvitationComponent);
    component = fixture.componentInstance;
    component.token = 'token';
    component.password = 'Password1!';
    component.confirmation = 'Password1!';
  });

  afterEach(() => localStorage.removeItem('auth_session_policy'));

  it('refuses mismatched passwords without sending them', async () => {
    component.confirmation = 'different';
    await component.submit();
    expect(invitations.complete).not.toHaveBeenCalled();
    expect(component.message).toContain('pas identiques');
  });

  it('creates the account, signs in as the invited member and offers installation', async () => {
    invitations.complete.and.resolveTo({ created: true, email: member.email });
    auth.signIn.and.callFake(async () => { auth.currentMember = member; });
    await component.submit();
    expect(invitations.complete).toHaveBeenCalledOnceWith('token', 'Password1!');
    expect(auth.signIn).toHaveBeenCalledOnceWith(member.email, 'Password1!');
    expect(component.connected).toBeTrue();
    expect(component.state).toBe('done');
    expect(component.password).toBe('');
    expect(install.showForOnboarding).toHaveBeenCalled();
  });

  it('does not create an account while another session is open', async () => {
    auth.currentMember = member;
    await component.submit();
    expect(invitations.complete).not.toHaveBeenCalled();
  });

  it('lets the invited person submit the form and reach the installation guidance', async () => {
    invitations.inspect.and.rejectWith(new Error('No network during test'));
    fixture.detectChanges();
    await fixture.whenStable();
    component.state = 'form';
    component.name = 'Marie Exemple';
    component.email = member.email;
    component.password = '';
    component.confirmation = '';
    invitations.complete.and.resolveTo({ created: true, email: member.email });
    auth.signIn.and.callFake(async () => { auth.currentMember = member; });
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    for (const id of ['invitation-password', 'invitation-confirmation']) {
      const input = root.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = 'Password1!';
      input.dispatchEvent(new Event('input'));
    }
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.textContent).toContain('Votre compte est créé');
    expect(root.textContent).toContain('Installer l’application');
    expect(invitations.complete).toHaveBeenCalledOnceWith('token', 'Password1!');
  });
});
