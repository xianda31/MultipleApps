import { Injectable, OnDestroy } from '@angular/core';
import { generateClient } from 'aws-amplify/api';
import { fetchAuthSession } from 'aws-amplify/auth';
import type { Schema } from '../../../../../../amplify/data/resource';
import outputs from '../../../../../../amplify_outputs.json';
import { AnonymousUsageDay, MemberUsageDay, memberUsageDate } from '../../../../../common/member-usage';

export interface UsagePeriod {
  period: string;
  members: number | null;
  consultations: number | null;
  anonymousConsultations: number | null;
}

export function summarizeMemberUsage(rows: MemberUsageDay[], now = new Date(), anonymousRows: AnonymousUsageDay[] = []) {
  const today = memberUsageDate(now);
  const date = new Date(`${today}T12:00:00Z`);
  const scoped = rows.filter(row => row.date <= today);
  const measuredSince = rows.map(row => row.date).filter(day => day <= today).sort()[0] ?? null;
  const anonymousSince = anonymousRows.map(row => row.date).filter(day => day <= today).sort()[0] ?? null;
  const summarize = (period: string, matches: (row: { date: string }) => boolean, historical = false): UsagePeriod => {
    const selected = scoped.filter(matches);
    const anonymous = anonymousRows.filter(row => row.date <= today && matches(row));
    const measured = !historical || !!measuredSince && period >= measuredSince.slice(0, period.length);
    const anonymousMeasured = !historical || !!anonymousSince && period >= anonymousSince.slice(0, period.length);
    return {
      period,
      members: measured ? new Set(selected.map(row => row.memberId)).size : null,
      consultations: measured ? selected.reduce((total, row) => total + row.consultations, 0) : null,
      anonymousConsultations: anonymousMeasured ? anonymous.reduce((total, row) => total + row.consultations, 0) : null,
    };
  };
  return {
    measuredSince,
    today: summarize(today, row => row.date === today),
    month: summarize(today.slice(0, 7), row => row.date.startsWith(today.slice(0, 7))),
    byDay: Array.from({ length: 30 }, (_, index) => {
      const day = new Date(date);
      day.setUTCDate(day.getUTCDate() - index);
      const key = day.toISOString().slice(0, 10);
      return summarize(key, row => row.date === key, true);
    }),
    byMonth: Array.from({ length: 12 }, (_, index) => {
      const key = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - index, 1)).toISOString().slice(0, 7);
      return summarize(key, row => row.date.startsWith(key), true);
    }),
  };
}

async function listUsageRows<T>(read: (nextToken?: string | null) => Promise<{
  data: T[]; nextToken?: string | null; errors?: readonly { message: string }[];
}>): Promise<T[]> {
  const rows: T[] = [];
  let nextToken: string | null | undefined;
  do {
    const page = await read(nextToken);
    if (page.errors?.length) throw page.errors;
    rows.push(...page.data);
    nextToken = page.nextToken;
  } while (nextToken);
  return rows;
}

@Injectable({ providedIn: 'root' })
export class MemberUsageService implements OnDestroy {
  recordingFailed = false;
  readonly available = ['MemberUsageDaily', 'AnonymousUsageDaily'].every(model =>
    Object.prototype.hasOwnProperty.call(outputs.data.model_introspection.models, model)
  );
  private contextReady = false;
  private memberId: string | null = null;
  private lastSentAt = 0;
  private readonly client = generateClient<Schema>({ authMode: 'userPool' });
  private readonly anonymousClient = generateClient<Schema>({ authMode: 'iam' });
  private readonly authSession = fetchAuthSession;
  private trackingQueue: Promise<void> = Promise.resolve();
  private readonly activity = () => this.trackActivity();
  private readonly visibility = () => {
    if (document.visibilityState === 'visible') this.trackActivity();
  };

  constructor() {
    for (const event of ['pointerdown', 'keydown', 'scroll']) {
      document.addEventListener(event, this.activity, { passive: true, capture: true });
    }
    document.addEventListener('visibilitychange', this.visibility);
  }

  setContext(memberId: string | null): void {
    if (!this.contextReady || memberId !== this.memberId) this.lastSentAt = 0;
    this.contextReady = true;
    this.memberId = memberId;
    this.trackActivity();
  }

  private trackActivity(): void {
    const memberId = this.memberId;
    if (!this.available || !this.contextReady || document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (this.lastSentAt && now - this.lastSentAt < 60_000) return;
    this.lastSentAt = now;
    this.trackingQueue = this.trackingQueue.then(async () => {
      if (memberId !== this.memberId) return;
      const { data, errors } = memberId
        ? await this.recordMember(memberId)
        : await this.anonymousClient.mutations.recordAnonymousActivity();
      if (errors?.length) throw errors;
      if (data !== true) throw new Error('Le serveur n’a pas confirmé la mesure de fréquentation.');
      this.recordingFailed = false;
    }).catch(error => {
      this.recordingFailed = true;
      console.warn('[MemberUsage] Activity recording failed:', error);
    });
  }

  private async recordMember(memberId: string) {
    const session = await this.authSession();
    const authToken = session.tokens?.idToken?.toString();
    if (!authToken) throw new Error('La mesure nécessite une session connectée valide.');
    return this.client.mutations.recordMemberActivity({ memberId }, { authToken });
  }

  async getStats() {
    if (!this.available) throw new Error('La comparaison des consultations nécessite le déploiement du backend et la mise à jour des outputs Amplify.');
    await this.trackingQueue;
    const now = new Date();
    const today = memberUsageDate(now);
    const lower = new Date(`${today}T12:00:00Z`);
    lower.setUTCDate(1);
    lower.setUTCMonth(lower.getUTCMonth() - 11);
    const filter = { date: { ge: lower.toISOString().slice(0, 10) } };
    const [rows, anonymousRows] = await Promise.all([
      listUsageRows(nextToken => this.client.models.MemberUsageDaily.list({
        filter, selectionSet: ['memberId', 'date', 'consultations'], limit: 1000, nextToken,
      })),
      listUsageRows(nextToken => this.client.models.AnonymousUsageDaily.list({
        filter, selectionSet: ['date', 'consultations'], limit: 1000, nextToken,
      })),
    ]);
    return summarizeMemberUsage(rows, now, anonymousRows);
  }

  ngOnDestroy(): void {
    for (const event of ['pointerdown', 'keydown', 'scroll']) {
      document.removeEventListener(event, this.activity, true);
    }
    document.removeEventListener('visibilitychange', this.visibility);
  }
}
