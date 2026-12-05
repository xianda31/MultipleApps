import { TestBed } from '@angular/core/testing';
import { Amplify } from 'aws-amplify';
import { AuthError } from 'aws-amplify/auth';
import { filter, firstValueFrom } from 'rxjs';
import outputs from '../../../../../../amplify_outputs.json';
import { AssistanceRequestService } from '../services/assistance-request.service';
import { MembersService } from '../services/members.service';
import { ToastService } from '../services/toast.service';
import { AuthentificationService } from './authentification.service';
import {
  clearAuthSessionPolicy,
  hasValidPersistedAuthSession,
  persistAuthSessionPolicy,
} from './auth-session-persistence';

describe('Authentication restoration', () => {
  let getTokens: jasmine.Spy;
  let clearCredentials: jasmine.Spy;

  beforeEach(() => {
    getTokens = jasmine.createSpy('getTokens').and.resolveTo(null);
    clearCredentials = jasmine.createSpy('clearCredentialsAndIdentityId').and.resolveTo();
    Amplify.configure(outputs);
    Amplify.configure(outputs, {
      Auth: {
        tokenProvider: { getTokens },
        credentialsProvider: {
          getCredentialsAndIdentityId: async () => undefined,
          clearCredentialsAndIdentityId: clearCredentials,
        },
      },
    });
    TestBed.configureTestingModule({
      providers: [
        AuthentificationService,
        { provide: ToastService, useValue: {} },
        { provide: MembersService, useValue: {} },
        { provide: AssistanceRequestService, useValue: {} },
      ],
    });
  });

  afterEach(() => {
    clearAuthSessionPolicy();
    Amplify.configure(outputs, {});
  });

  async function restore() {
    const service = TestBed.inject(AuthentificationService);
    await firstValueFrom(service.isRestoringSession$.pipe(filter(restoring => !restoring)));
    return service;
  }

  it('preserves the anonymous identity across restorations without a user session', async () => {
    persistAuthSessionPolicy(false);
    const service = await restore();
    expect(service.currentMember).toBeNull();
    expect(await service.getCurrentUser()).toBeNull();
    expect(clearCredentials).not.toHaveBeenCalled();
    expect(hasValidPersistedAuthSession()).toBeFalse();
  });

  it('still clears credentials when the authenticated session is revoked', async () => {
    getTokens.and.rejectWith(new AuthError({
      name: 'NotAuthorizedException',
      message: 'Access token has been revoked',
    }));
    persistAuthSessionPolicy(false);
    const service = await restore();
    expect(service.currentMember).toBeNull();
    expect(clearCredentials).toHaveBeenCalledTimes(1);
    expect(hasValidPersistedAuthSession()).toBeFalse();
  });
});
