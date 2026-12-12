import { CommonModule } from '@angular/common';
import { Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { generateClient } from 'aws-amplify/data';
import { firstValueFrom, take } from 'rxjs';
import type { Schema } from '../../../../../../amplify/data/resource';
import { UserInGroup } from '../../common/authentification/group.interface';
import { Member } from '../../common/interfaces/member.interface';
import { AccountInvitationService, InvitationStatus } from '../../common/services/account-invitation.service';
import { MembersService } from '../../common/services/members.service';

interface MemberRow {
  member: Member;
  account?: UserInGroup;
  memberAccount: boolean;
  invitation?: InvitationStatus;
}

@Component({
  selector: 'app-account-invitations',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './account-invitations.component.html',
})
export class AccountInvitationsComponent implements OnInit {
  private readonly members = inject(MembersService);
  private readonly invitations = inject(AccountInvitationService);
  private readonly client = generateClient<Schema>();
  rows: MemberRow[] = [];
  filter = '';
  loading = true;
  busyId = '';
  error = '';
  notice = '';

  get filteredRows(): MemberRow[] {
    const filter = this.filter.trim().toLocaleLowerCase('fr');
    return this.rows.filter(row =>
      `${row.member.lastname} ${row.member.firstname} ${row.member.email}`.toLocaleLowerCase('fr').includes(filter));
  }

  ngOnInit(): void {
    void this.reload();
  }

  private parseUsers(value: unknown): UserInGroup[] {
    const data: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    if (!data || typeof data !== 'object' || !('Users' in data) || !Array.isArray(data.Users)) {
      throw new Error('La liste des comptes est invalide.');
    }
    return data.Users as UserInGroup[];
  }

  async reload(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      const [members, accountsResult, groupResult] = await Promise.all([
        firstValueFrom(this.members.listMembers(true).pipe(take(1))),
        this.client.queries.listUsers(),
        this.client.mutations.listUsersInGroup({ groupName: 'Membre' }),
      ]);
      if (accountsResult.errors?.length || groupResult.errors?.length) throw new Error('Impossible de charger les comptes Cognito.');
      const accounts = this.parseUsers(accountsResult.data);
      const membersGroup = new Set(this.parseUsers(groupResult.data).map(user => user.Username));
      const byEmail = new Map<string, UserInGroup[]>();
      for (const account of accounts) {
        const email = (account.Attributes.find(attribute => attribute.Name === 'email')?.Value ?? '').trim().toLowerCase();
        if (email) byEmail.set(email, [...(byEmail.get(email) ?? []), account]);
      }
      const active = members.filter(member => this.members.isActive(member));
      const statuses = new Map((await this.invitations.statuses(active.map(member => member.id))).map(status => [status.memberId, status]));
      this.rows = active.map(member => {
        const matches = byEmail.get((member.email ?? '').trim().toLowerCase()) ?? [];
        return {
          member, account: matches[0], memberAccount: matches.length === 1 && membersGroup.has(matches[0].Username),
          invitation: statuses.get(member.id),
        };
      });
    } catch (error) {
      console.error('[account-invitations] Loading failed', error);
      this.error = error instanceof Error ? error.message : 'Impossible de charger les adhérents.';
    } finally {
      this.loading = false;
    }
  }

  statusLabel(row: MemberRow): string {
    if (row.account) {
      if (row.account.Enabled === false) return 'Compte désactivé';
      if (row.account.UserStatus === 'UNCONFIRMED') return 'Compte non confirmé';
      return row.memberAccount ? 'Compte existant' : 'Compte existant — accès à vérifier';
    }
    switch (row.invitation?.status) {
      case 'pending': return 'Invitation envoyée';
      case 'processing': return 'Création en cours';
      case 'used': return 'Invitation utilisée — compte à vérifier';
      case 'failed': return 'Échec — compte à vérifier';
      case 'expired': return 'Invitation expirée';
      default: return 'Sans compte';
    }
  }

  canInvite(row: MemberRow): boolean {
    return !row.account && row.invitation?.status !== 'processing'
      && !!row.member.email && /^[^\s@?]+@[^\s@?]+\.[^\s@?]+$/.test(row.member.email.trim());
  }

  async send(row: MemberRow): Promise<void> {
    if (!this.canInvite(row) || this.busyId) return;
    if (!window.confirm(`Envoyer une invitation personnelle à ${row.member.firstname} ${row.member.lastname} (${row.member.email}) ?`)) return;
    this.busyId = row.member.id;
    this.error = '';
    this.notice = '';
    try {
      await this.invitations.send(row.member.id);
      this.notice = `Invitation envoyée à ${row.member.email}. Elle est valable 7 jours.`;
      await this.reload();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Envoi impossible.';
    } finally {
      this.busyId = '';
    }
  }

  async delete(row: MemberRow): Promise<void> {
    if (!row.account || !row.memberAccount || this.busyId) return;
    const email = row.member.email;
    if (!window.confirm(`Supprimer définitivement le compte de ${row.member.firstname} ${row.member.lastname} (${email}) ?\n\nSa fiche adhérent et ses données seront conservées. Il faudra lui envoyer une nouvelle invitation.`)) return;
    const confirmation = window.prompt(`Pour confirmer, saisissez l’adresse e-mail du compte :\n${email}`);
    if (confirmation?.trim().toLowerCase() !== email.trim().toLowerCase()) {
      this.notice = 'Suppression annulée.';
      return;
    }
    this.busyId = row.member.id;
    this.error = '';
    this.notice = '';
    try {
      await this.invitations.delete(row.member.id);
      this.notice = `Compte de ${row.member.firstname} ${row.member.lastname} supprimé. Sa fiche et ses données sont conservées.`;
      await this.reload();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Suppression impossible.';
    } finally {
      this.busyId = '';
    }
  }
}
