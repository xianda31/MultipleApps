import { Injectable } from '@angular/core';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession } from 'aws-amplify/auth';

export interface InvitationStatus {
  memberId: string;
  status: 'pending' | 'processing' | 'used' | 'failed' | 'revoked' | 'expired';
  expiresAt?: number;
  sentAt?: number;
}

@Injectable({ providedIn: 'root' })
export class AccountInvitationService {
  private async request<T>(action: string, payload: object, authenticated = false): Promise<T> {
    const endpoint = Amplify.getConfig().API?.REST?.['ffbProxyApi']?.endpoint;
    if (!endpoint) throw new Error('Service d’invitation non configuré.');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authenticated) {
      const session = await fetchAuthSession();
      const token = session.tokens?.idToken?.toString();
      if (!token) throw new Error('Session expirée. Reconnectez-vous.');
      headers['Authorization'] = `Bearer ${token}`;
    }
    let result: Response;
    try {
      result = await fetch(`${endpoint.replace(/\/$/, '')}/api/account-invitation/${action}`, {
        method: 'POST', headers, body: JSON.stringify(payload), cache: 'no-store',
      });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new Error('Service inaccessible. Vérifiez la connexion et le déploiement du backend.');
      }
      throw error;
    }
    const data: unknown = await result.json();
    if (!result.ok) {
      const message = data && typeof data === 'object' && 'error' in data ? data.error : undefined;
      throw new Error(typeof message === 'string' ? message : 'Opération impossible.');
    }
    return data as T;
  }

  async statuses(memberIds: string[]): Promise<InvitationStatus[]> {
    const statuses: InvitationStatus[] = [];
    for (let start = 0; start < memberIds.length; start += 100) {
      const result = await this.request<{ statuses: InvitationStatus[] }>('status', { memberIds: memberIds.slice(start, start + 100) }, true);
      statuses.push(...result.statuses);
    }
    return statuses;
  }

  send(memberId: string): Promise<{ status: string; expiresAt: number }> {
    return this.request('send', { memberId }, true);
  }

  delete(memberId: string): Promise<{ deleted: boolean }> {
    return this.request('delete', { memberId }, true);
  }

  inspect(token: string): Promise<{ name: string; email: string; expiresAt: number }> {
    return this.request('inspect', { token });
  }

  complete(token: string, password: string): Promise<{ created: boolean; email: string }> {
    return this.request('complete', { token, password });
  }

  async changeEmail(memberId: string, currentEmail: string, newEmail: string): Promise<
    { status: 'updated'; accountUpdated: boolean | null } | { status: 'unchanged' }
  > {
    const result = await this.request<unknown>('change-email', { memberId, currentEmail, newEmail }, true);
    if (result && typeof result === 'object' && 'status' in result) {
      if (result.status === 'unchanged') return { status: 'unchanged' };
      if (result.status === 'updated') {
        return {
          status: 'updated',
          accountUpdated: 'accountUpdated' in result && typeof result.accountUpdated === 'boolean'
            ? result.accountUpdated : null,
        };
      }
    }
    throw new Error('Réponse inattendue : vérifiez la fiche et le compte avant de recommencer.');
  }
}
