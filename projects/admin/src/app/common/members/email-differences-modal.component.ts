import { CommonModule } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../../../../../../amplify/data/resource';
import { MemberEmailDifference, MemberEmailDifferencesService } from '../services/member-email-differences.service';
import { AccountInvitationService } from '../services/account-invitation.service';
import { normalizeMemberEmail } from '../services/member-email.util';
import { ToastService } from '../services/toast.service';
import { UserInGroup } from '../authentification/group.interface';

@Component({
  selector: 'app-email-differences-modal',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="modal-header">
      <h5 class="modal-title">Adresses FFB à traiter</h5>
      <button type="button" class="btn-close" aria-label="Fermer" (click)="activeModal.dismiss()"></button>
    </div>
    <div class="modal-body">
      <p class="small text-muted">
        Vérifiez chaque correction avant de l’appliquer. L’adresse FFB remplacera l’adresse du répertoire.
      </p>
      <div *ngIf="loading" class="text-muted small" role="status">Vérification des comptes…</div>
      <div *ngFor="let difference of differences" class="border rounded p-3 mb-2">
        <strong>{{ difference.member.firstname }} {{ difference.member.lastname }}</strong>
        <div class="small mt-1">
          <span class="text-muted">BCSTO</span> : {{ difference.member.email || '—' }}
          → <span class="fw-semibold">{{ difference.ffbEmail }}</span>
        </div>
        <div class="small mt-1"
          [class.text-danger]="accountStatus(difference).includes('compte de connexion changera')"
          [class.text-muted]="!accountStatus(difference).includes('compte de connexion changera')">
          {{ accountStatus(difference) }}
        </div>
        <button type="button" class="btn btn-sm btn-warning mt-2"
          [disabled]="loading || accountLookupFailed || accountCount(difference) > 1 || busyId === difference.member.id"
          (click)="apply(difference)">
          {{ busyId === difference.member.id ? 'Mise à jour…' : 'Appliquer l’adresse FFB' }}
        </button>
      </div>
      <div *ngIf="!loading && !differences.length" class="alert alert-success py-2 mb-0">
        Aucun écart d’adresse à corriger.
      </div>
      <div *ngIf="error" class="alert alert-danger py-2 mt-3 mb-0">{{ error }}</div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-outline-secondary" (click)="activeModal.dismiss()">Fermer</button>
    </div>
  `,
})
export class EmailDifferencesModalComponent implements OnInit {
  differences: MemberEmailDifference[] = [];
  busyId = '';
  loading = true;
  error = '';
  accountLookupFailed = false;
  private accountsByEmail = new Map<string, number>();
  private readonly client = generateClient<Schema>();

  constructor(
    public activeModal: NgbActiveModal,
    private readonly differencesService: MemberEmailDifferencesService,
    private readonly accountInvitation: AccountInvitationService,
    private readonly toast: ToastService,
  ) {}

  ngOnInit(): void {
    this.differencesService.differences$.subscribe(differences => {
      this.differences = differences;
    });
    void this.loadAccounts();
  }

  accountStatus(difference: MemberEmailDifference): string {
    const count = this.accountsByEmail.get(normalizeMemberEmail(difference.member.email)) ?? 0;
    if (this.loading) return 'Recherche du compte…';
    if (this.accountLookupFailed) return 'Statut du compte inconnu : correction bloquée';
    return count === 1 ? 'Compte identifié : son identifiant de connexion changera' : count > 1
      ? 'Plusieurs comptes identifiés : correction bloquée'
      : 'Aucun compte identifié';
  }

  emailKey(difference: MemberEmailDifference): string {
    return normalizeMemberEmail(difference.member.email);
  }

  accountCount(difference: MemberEmailDifference): number {
    return this.accountsByEmail.get(this.emailKey(difference)) ?? 0;
  }

  async apply(difference: MemberEmailDifference): Promise<void> {
    if (this.busyId || this.loading || this.accountLookupFailed
      || this.accountCount(difference) > 1) return;
    const member = difference.member;
    if (!window.confirm(`Remplacer l’adresse de ${member.firstname} ${member.lastname} par ${difference.ffbEmail} ?\n\n`
      + (this.accountsByEmail.has(normalizeMemberEmail(member.email))
        ? 'Le compte Cognito associé sera également mis à jour ; son mot de passe restera inchangé.'
        : 'Aucun compte lié à l’adresse actuelle n’a été identifié.'))) return;
    this.busyId = member.id;
    this.error = '';
    try {
      const result = await this.accountInvitation.changeEmail(member.id, member.email ?? '', difference.ffbEmail);
      if (result.status === 'updated') {
        this.differencesService.remove(member.id);
        this.toast.showSuccess('Adresse FFB appliquée',
          `${member.lastname} ${member.firstname} : ${difference.ffbEmail}`, false);
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'La correction a échoué.';
    } finally {
      this.busyId = '';
    }
  }

  private async loadAccounts(): Promise<void> {
    try {
      const result = await this.client.queries.listUsers();
      if (result.errors?.length) throw new Error('Impossible de vérifier les comptes.');
      const parsed = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { Users?: unknown }).Users)) {
        throw new Error('La liste des comptes est invalide.');
      }
      const users = (parsed as { Users: UserInGroup[] }).Users;
      for (const user of users) {
        const email = normalizeMemberEmail((user.Attributes ?? []).find(attribute =>
          attribute.Name === 'email')?.Value);
        if (email) this.accountsByEmail.set(email, (this.accountsByEmail.get(email) ?? 0) + 1);
      }
    } catch (error) {
      this.accountLookupFailed = true;
      this.error = error instanceof Error ? error.message : 'Impossible de vérifier les comptes.';
    } finally {
      this.loading = false;
    }
  }
}
