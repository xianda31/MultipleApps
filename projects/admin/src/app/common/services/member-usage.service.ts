import { Injectable, OnDestroy } from '@angular/core';
import { generateClient } from 'aws-amplify/api';
import { fetchAuthSession } from 'aws-amplify/auth';
import type { Schema } from '../../../../../../amplify/data/resource';
import outputs from '../../../../../../amplify_outputs.json';
import { AnonymousUsageDay, MEMBER_USAGE_TIMEOUT_MS, MemberUsageDay, PageUsageDay, memberUsageDate } from '../../../../../common/member-usage';

const usageMutations: Record<string, { name: string; arguments?: object }> = outputs.data.model_introspection.mutations;

export interface UsagePeriod {
  period: string;
  members: number | null;
  consultations: number | null;
  anonymousConsultations: number | null;
}

export interface MonthlyUsagePeriod extends UsagePeriod {
  observedDays: number;
  averageDailyMembers: number | null;
  averageDailySessionsPerMember: number | null;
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
  const summarizeMonth = (period: string, historical = false): MonthlyUsagePeriod => {
    const matches = (row: { date: string }) => row.date.startsWith(period);
    const totals = summarize(period, matches, historical);
    const memberDays = new Set(scoped.filter(matches).map(row => `${row.date}:${row.memberId}`)).size;
    const firstDay = `${period}-01`;
    const start = measuredSince && measuredSince > firstDay ? measuredSince : firstDay;
    const end = period === today.slice(0, 7)
      ? today
      : new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const observedDays = measuredSince && start <= end
      ? (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1
      : 0;
    return {
      ...totals,
      observedDays,
      averageDailyMembers: observedDays ? memberDays / observedDays : null,
      averageDailySessionsPerMember: memberDays && totals.consultations !== null
        ? totals.consultations / memberDays
        : null,
    };
  };
  const summarizeChartMonth = (period: string): UsagePeriod => {
    const firstDay = `${period}-01`;
    const end = period === today.slice(0, 7)
      ? today
      : new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const memberAvailable = measuredSince !== null && measuredSince <= end;
    const anonymousAvailable = anonymousSince !== null && anonymousSince <= end;
    const starts = [firstDay];
    if (memberAvailable) starts.push(measuredSince);
    if (anonymousAvailable) starts.push(anonymousSince);
    const start = starts.reduce((latest, candidate) => candidate > latest ? candidate : latest);
    const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
    const inWindow = (row: { date: string }) => row.date >= start && row.date <= end;
    const memberRows = scoped.filter(inWindow);
    const dailyMembers = new Set(memberRows.map(row => `${row.date}:${row.memberId}`)).size;
    return {
      period,
      members: memberAvailable ? dailyMembers / days : null,
      consultations: memberAvailable ? memberRows.reduce((total, row) => total + row.consultations, 0) / days : null,
      anonymousConsultations: anonymousAvailable
        ? anonymousRows.filter(inWindow).reduce((total, row) => total + row.consultations, 0) / days
        : null,
    };
  };
  const months = Array.from({ length: 12 }, (_, index) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - index, 1)).toISOString().slice(0, 7)
  );
  return {
    measuredSince,
    today: summarize(today, row => row.date === today),
    month: summarizeMonth(today.slice(0, 7)),
    byDay: Array.from({ length: 30 }, (_, index) => {
      const day = new Date(date);
      day.setUTCDate(day.getUTCDate() - index);
      const key = day.toISOString().slice(0, 10);
      return summarize(key, row => row.date === key, true);
    }),
    byMonth: months.map(key => summarizeMonth(key, true)),
    chartAveragesByMonth: months.map(summarizeChartMonth),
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
  pageRecordingFailed = false;
  readonly pageStatsAvailable =
    Object.prototype.hasOwnProperty.call(outputs.data.model_introspection.models, 'PageUsageDaily')
    && Object.prototype.hasOwnProperty.call(usageMutations, 'recordPageView');
  readonly available = ['MemberUsageDaily', 'AnonymousUsageDaily'].every(model =>
    Object.prototype.hasOwnProperty.call(outputs.data.model_introspection.models, model)
  );
  readonly reclassificationAvailable = ['recordMemberActivity', 'recordAnonymousActivity'].every(name =>
    Object.prototype.hasOwnProperty.call(usageMutations[name]?.arguments ?? {}, 'anonymousSessionToken')
  );
  private readonly anonymousTokenKey = 'bcsto.member-usage.anonymous-token';
  private readonly connectedActivityKey = 'bcsto.member-usage.connected-activity';
  private contextReady = false;
  private memberId: string | null = null;
  private lastSentAt = 0;
  private readonly client = generateClient<Schema>({ authMode: 'userPool' });
  private readonly anonymousClient = generateClient<Schema>({ authMode: 'iam' });
  private readonly authSession = fetchAuthSession;
  private trackingQueue: Promise<void> = Promise.resolve();
  private pageTrackingQueue: Promise<void> = Promise.resolve();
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
      // Keep anonymous recording and login reclassification ordered across tabs.
      await navigator.locks.request('bcsto.member-usage.activity', async () => {
        if (memberId !== this.memberId) return;
        const lastConnectedActivity = Number(localStorage.getItem(this.connectedActivityKey));
        if (memberId || lastConnectedActivity > 0 && now - lastConnectedActivity < MEMBER_USAGE_TIMEOUT_MS) {
          localStorage.setItem(this.connectedActivityKey, String(Math.max(now, lastConnectedActivity)));
          if (!memberId) return;
        }
        const { data, errors } = memberId
          ? await this.recordMember(memberId)
          : await this.recordAnonymous();
        if (errors?.length) throw errors;
        if (data !== true) throw new Error('Le serveur n’a pas confirmé la mesure de fréquentation.');
        this.recordingFailed = false;
      });
    }).catch(error => {
      this.recordingFailed = true;
      console.warn('[MemberUsage] Activity recording failed:', error);
    });
  }

  private async recordMember(memberId: string) {
    const session = await this.authSession();
    const authToken = session.tokens?.idToken?.toString();
    if (!authToken) throw new Error('La mesure nécessite une session connectée valide.');
    const anonymousSessionToken = this.reclassificationAvailable ? this.readAnonymousToken() : null;
    const result = await this.client.mutations.recordMemberActivity({
      memberId, ...(anonymousSessionToken ? { anonymousSessionToken } : {}),
    }, { authToken });
    if (anonymousSessionToken && result.data === true && !result.errors?.length
      && localStorage.getItem(this.anonymousTokenKey) === anonymousSessionToken) {
      localStorage.removeItem(this.anonymousTokenKey);
    }
    return result;
  }

  private readAnonymousToken(): string | null {
    const token = localStorage.getItem(this.anonymousTokenKey) ?? sessionStorage.getItem(this.anonymousTokenKey);
    if (token) localStorage.setItem(this.anonymousTokenKey, token);
    sessionStorage.removeItem(this.anonymousTokenKey);
    return token;
  }

  private recordAnonymous() {
    if (!this.reclassificationAvailable) return this.anonymousClient.mutations.recordAnonymousActivity({});
    let anonymousSessionToken = this.readAnonymousToken();
    if (!anonymousSessionToken) {
      anonymousSessionToken = Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(this.anonymousTokenKey, anonymousSessionToken);
    }
    return this.anonymousClient.mutations.recordAnonymousActivity({ anonymousSessionToken });
  }

  trackPageView(page: string): Promise<void> {
    if (!this.pageStatsAvailable) return Promise.resolve();
    this.pageTrackingQueue = this.pageTrackingQueue.then(async () => {
      const session = await this.authSession();
      const authToken = session.tokens?.idToken?.toString();
      const result = authToken
        ? await this.client.mutations.recordPageView({ page }, { authToken })
        : await this.anonymousClient.mutations.recordPageView({ page });
      if (result.errors?.length) throw result.errors;
      if (result.data !== true) throw new Error('Le serveur n’a pas confirmé la mesure de la page.');
      this.pageRecordingFailed = false;
    }).catch(error => {
      this.pageRecordingFailed = true;
      console.warn('[MemberUsage] Page recording failed:', error);
    });
    return this.pageTrackingQueue;
  }

  async getPageStats(): Promise<PageUsageDay[]> {
    if (!this.pageStatsAvailable) {
      throw new Error('Le classement des pages nécessite le déploiement du backend et la mise à jour des outputs Amplify.');
    }
    await this.pageTrackingQueue;
    return listUsageRows(nextToken => this.client.models.PageUsageDaily.list({
      filter: this.usageDateFilter(), selectionSet: ['page', 'date', 'views'], limit: 1000, nextToken,
    }));
  }

  private usageDateFilter() {
    const today = memberUsageDate();
    const lower = new Date(`${today}T12:00:00Z`);
    lower.setUTCDate(1);
    lower.setUTCMonth(lower.getUTCMonth() - 11);
    return { date: { ge: lower.toISOString().slice(0, 10), le: today } };
  }

  async getStats() {
    if (!this.available) throw new Error('La comparaison des consultations nécessite le déploiement du backend et la mise à jour des outputs Amplify.');
    await this.trackingQueue;
    const now = new Date();
    const filter = this.usageDateFilter();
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
