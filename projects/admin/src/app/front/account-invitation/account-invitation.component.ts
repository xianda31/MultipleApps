import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { filter, firstValueFrom, take } from 'rxjs';
import { fetchAuthSession } from 'aws-amplify/auth';
import { AuthentificationService } from '../../common/authentification/authentification.service';
import {
  DEFAULT_REMEMBERED_AUTH_SESSION_DAYS, normalizeRememberedSessionDays, persistAuthSessionPolicy,
} from '../../common/authentification/auth-session-persistence';
import { AppInstallComponent } from '../../common/components/app-install/app-install.component';
import { AccountInvitationService } from '../../common/services/account-invitation.service';
import { AppInstallService } from '../../common/services/app-install.service';
import { SystemDataService } from '../../common/services/system-data.service';

@Component({
  selector: 'app-account-invitation',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AppInstallComponent],
  templateUrl: './account-invitation.component.html',
})
export class AccountInvitationComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly invitations = inject(AccountInvitationService);
  private readonly auth = inject(AuthentificationService);
  private readonly install = inject(AppInstallService);
  private readonly systemData = inject(SystemDataService);

  state: 'loading' | 'form' | 'done' | 'error' = 'loading';
  token = '';
  name = '';
  email = '';
  password = '';
  confirmation = '';
  showPassword = false;
  remember = false;
  saving = false;
  message = '';
  connected = false;
  hasExistingSession = false;

  get otherSession(): boolean {
    return this.hasExistingSession || !!this.auth.currentMember;
  }

  async ngOnInit(): Promise<void> {
    this.token = this.route.snapshot.fragment ?? '';
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    if (!this.token) {
      this.message = 'Ce lien est invalide. Demandez une nouvelle invitation au club.';
      this.state = 'error';
      return;
    }
    try {
      const [invitation] = await Promise.all([
        this.invitations.inspect(this.token),
        firstValueFrom(this.auth.isRestoringSession$.pipe(filter(value => !value), take(1))),
      ]);
      this.hasExistingSession = !!(await fetchAuthSession()).tokens?.idToken;
      this.name = invitation.name;
      this.email = invitation.email;
      this.state = 'form';
    } catch (error) {
      this.message = error instanceof Error ? error.message : 'Impossible de vérifier le lien.';
      this.state = 'error';
    }
  }

  async disconnect(): Promise<void> {
    this.message = '';
    try {
      await this.auth.signOut();
      this.hasExistingSession = false;
    } catch (error) {
      console.error('[account-invitation] Sign-out failed', error);
      this.message = 'Déconnexion impossible. Réessayez.';
    }
  }

  async submit(): Promise<void> {
    if (this.saving || this.otherSession) return;
    if (this.password !== this.confirmation) {
      this.message = 'Les deux mots de passe ne sont pas identiques.';
      return;
    }
    this.saving = true;
    this.message = '';
    try {
      const result = await this.invitations.complete(this.token, this.password);
      this.token = '';
      this.state = 'done';
      try {
        await this.auth.signIn(result.email, this.password);
        if (this.auth.currentMember?.email.trim().toLowerCase() !== result.email.trim().toLowerCase()) {
          throw new Error('Authenticated member does not match the invitation');
        }
        let rememberedDays = DEFAULT_REMEMBERED_AUTH_SESSION_DAYS;
        if (this.remember) {
          try {
            const config = await firstValueFrom(this.systemData.get_configuration().pipe(take(1)));
            rememberedDays = normalizeRememberedSessionDays(config.remembered_auth_session_days);
          } catch (error) {
            console.error('[account-invitation] Unable to load session duration; using 30 days', error);
          }
        }
        persistAuthSessionPolicy(this.remember, rememberedDays);
        this.connected = true;
      } catch (error) {
        console.error('[account-invitation] Automatic sign-in failed', error);
        this.message = 'Votre compte est créé, mais la connexion automatique a échoué. Connectez-vous avec votre adresse e-mail et votre mot de passe.';
      }
      this.password = '';
      this.confirmation = '';
      await this.install.showForOnboarding();
    } catch (error) {
      this.message = error instanceof Error ? error.message : 'Création impossible. Contactez le club.';
    } finally {
      this.saving = false;
    }
  }
}
