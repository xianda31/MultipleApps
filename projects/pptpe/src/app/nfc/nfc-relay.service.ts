import { Injectable, NgZone, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { generateClient } from 'aws-amplify/data';
import { Observable, Subscription, defer, repeat, retry, timer } from 'rxjs';
import type { Schema } from '../../../../../amplify/data/resource';
import { AcrBleReaderService, type AcrReaderState } from './acr-ble-reader.service';

type ReaderSessionStatus = 'scanning' | 'ready' | 'not_found' | 'error' | 'stopped';

export interface CollectorState {
  /** `absent` : aucun heartbeat récent de fees-collector (page fermée, autre source ou PC hors ligne). */
  status: 'active' | 'paused' | 'stopped' | 'absent';
  tournament: string;
  message: string;
}

export interface ScanFeedback {
  uid: string;
  result: 'pending' | 'accepted' | 'refused' | 'read' | 'unanswered';
  message: string;
  at: Date;
}

/** Motifs du buzzer ACR1555U (durées en ms) selon le verdict. */
export const BUZZER_PATTERNS: Record<Exclude<ScanFeedback['result'], 'pending'>, number[]> = {
  accepted: [500],
  refused: [100, 100, 500],
  read: [60],
  unanswered: [100, 100, 100],
};

const HEARTBEAT_MS = 15_000;
const SUBSCRIPTION_RETRY_MS = 5_000;
const STALE_SECONDS = 45;
const TTL_SECONDS = 3600;
const ANSWER_TIMEOUT_MS = 10_000;
const FEEDBACK_DISPLAY_MS = 3_000;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export function reconnectNfcSubscription<T>(source: () => Observable<T>, description: string): Observable<T> {
  return defer(source).pipe(
    retry({ delay: (error) => {
      console.warn(`[ppTPE][NFC] Abonnement ${description} interrompu, reconnexion`, error);
      return timer(SUBSCRIPTION_RETRY_MS);
    } }),
    repeat({ delay: SUBSCRIPTION_RETRY_MS }),
  );
}

export function toReaderSessionStatus(status: AcrReaderState['status']): ReaderSessionStatus {
  switch (status) {
    case 'scanning': return 'scanning';
    case 'ready':
    case 'read-error': return 'ready';
    case 'not-found': return 'not_found';
    case 'stopped':
    case 'idle': return 'stopped';
    default: return 'error';
  }
}

/**
 * Relaie le lecteur ACR1555U vers fees-collector via AppSync : publie l'état du lecteur
 * et chaque UID lu, puis affiche l'état de la session de pointage et son verdict.
 */
@Injectable({ providedIn: 'root' })
export class NfcRelayService {
  private readonly zone = inject(NgZone);
  private readonly reader = inject(AcrBleReaderService);
  private readonly readerState$ = toObservable(this.reader.state);
  private client?: ReturnType<typeof generateClient<Schema>>;
  private sessionId: string | null = null;
  private subscriptions: Subscription[] = [];
  private heartbeat?: ReturnType<typeof setInterval>;
  private answerTimer?: ReturnType<typeof setTimeout>;
  private answerPoll?: ReturnType<typeof setInterval>;
  private feedbackTimer?: ReturnType<typeof setTimeout>;
  private pendingScanId: string | null = null;
  private pendingPublications = 0;
  private collectorStatus: 'active' | 'paused' | 'stopped' | null = null;
  private collectorTournament = '';
  private collectorMessage = '';
  private collectorUpdatedAt = 0;
  private collectorRevision = 0;
  private collectorSequence = 0;

  readonly collector = signal<CollectorState>({ status: 'absent', tournament: '', message: '' });
  readonly feedback = signal<ScanFeedback | null>(null);
  readonly lastReading = signal<ScanFeedback | null>(null);
  readonly connected = signal(false);

  get hasPendingReads(): boolean {
    return this.pendingPublications > 0 || this.pendingScanId !== null;
  }

  attach(sessionId: string): void {
    if (this.sessionId === sessionId) return;
    this.detach();
    this.sessionId = sessionId;
    this.client = generateClient<Schema>();
    const client = this.client;
    this.connected.set(true);

    this.subscriptions.push(
      this.readerState$.subscribe(() => void this.publishReader()),
      this.reader.scans$.subscribe((scan) => {
        this.pendingPublications++;
        void this.publishScan(scan.uid).catch(error => {
          console.error('[ppTPE][NFC] Traitement de lecture impossible', error);
        }).finally(() => { this.pendingPublications--; });
      }),
      reconnectNfcSubscription(
        () => client.subscriptions.onNfcVerdictPublished({ sessionId }), 'aux verdicts',
      ).subscribe((scan) => this.zone.run(() => this.applyVerdict(scan))),
      reconnectNfcSubscription(
        () => client.subscriptions.onNfcCollectorPublished({ id: sessionId }), 'à fees-collector',
      ).subscribe((session) => this.zone.run(() => this.applyCollector(session))),
    );
    void this.syncCollector();
    this.heartbeat = setInterval(() => {
      void this.publishReader();
      void this.syncCollector();
      this.zone.run(() => this.refreshCollector());
    }, HEARTBEAT_MS);
  }

  private async syncCollector(): Promise<void> {
    const id = this.sessionId;
    const client = this.client;
    if (!id || !client) return;
    const revision = this.collectorRevision;
    try {
      const { data, errors } = await client.models.NfcReaderSession.get({ id });
      if (errors?.length) throw new Error(errors.map(error => error.message).join('; '));
      if (!data) throw new Error('Session NFC introuvable.');
      if (this.sessionId === id && this.client === client && this.collectorRevision === revision) {
        this.zone.run(() => this.applyCollector(data));
      }
    } catch (error) {
      if (this.sessionId === id && this.client === client) {
        console.warn('[ppTPE][NFC] Synchronisation du pointage impossible', error);
      }
    }
  }

  detach(): void {
    if (this.sessionId && this.client) {
      void this.upsertSession({ status: 'stopped', message: 'ppTPE déconnecté.' });
    }
    this.subscriptions.forEach((subscription) => subscription.unsubscribe());
    this.subscriptions = [];
    clearInterval(this.heartbeat);
    clearTimeout(this.answerTimer);
    clearInterval(this.answerPoll);
    clearTimeout(this.feedbackTimer);
    this.sessionId = null;
    this.client = undefined;
    this.pendingScanId = null;
    this.collectorStatus = null;
    this.collectorUpdatedAt = 0;
    this.collectorSequence = 0;
    this.connected.set(false);
    this.collector.set({ status: 'absent', tournament: '', message: '' });
    this.feedback.set(null);
    this.lastReading.set(null);
  }

  private async publishReader(): Promise<void> {
    const state = this.reader.state();
    await this.upsertSession({
      status: toReaderSessionStatus(state.status),
      message: state.message,
      readerName: state.terminal ?? null,
      readerBattery: this.reader.battery().level,
    });
  }

  private async upsertSession(fields: {
    status: ReaderSessionStatus; message: string; readerName?: string | null; readerBattery?: number | null;
  }): Promise<void> {
    const id = this.sessionId;
    const client = this.client;
    if (!id || !client) return;
    const payload = { id, ...fields, readerUpdatedAt: nowSeconds(), ttl: nowSeconds() + TTL_SECONDS };
    try {
      // update() ne lève pas d'exception si l'enregistrement n'existe pas : il renvoie des erreurs.
      const { errors } = await client.models.NfcReaderSession.update(payload);
      if (errors?.length) await client.models.NfcReaderSession.create(payload);
    } catch (error) {
      console.warn('[ppTPE][NFC] Publication de l’état du lecteur impossible', error);
    }
  }

  private async publishScan(uid: string): Promise<void> {
    const id = this.sessionId;
    const client = this.client;
    if (!id || !client) return;

    if (!this.isCollectorActive()) {
      // Une demande ponctuelle de l'Espace NFC peut précéder la notification AppSync.
      const revision = this.collectorRevision;
      try {
        const { data, errors } = await client.models.NfcReaderSession.get({ id });
        if (errors?.length) throw new Error(errors.map(error => error.message).join('; '));
        if (this.client !== client || this.sessionId !== id) return;
        if (data && this.collectorRevision === revision) this.applyCollector(data);
      } catch (error) {
        if (this.client !== client || this.sessionId !== id) return;
        if (!this.isCollectorActive()) {
          console.warn('[ppTPE][NFC] Vérification de la demande de lecture impossible', error);
          this.showFeedback({ uid, result: 'unanswered', message: 'Demande de lecture non vérifiée : vérifiez la connexion réseau.' });
          return;
        }
      }
    }

    if (!this.isCollectorActive()) {
      const { status, message } = this.collector();
      const reason = status === 'paused' ? 'pointage suspendu'
        : status === 'stopped' ? 'demande de lecture ou pointage terminé' : 'aucune demande de lecture ni pointage actif';
      this.zone.run(() => this.showFeedback({
        uid, result: 'unanswered', message: `Carte non traitée : ${reason}.${message ? ` ${message}` : ''}`,
      }));
      return;
    }
    this.showFeedback({ uid, result: 'pending', message: 'Vérification par fees-collector…' }, false);
    try {
      const { data, errors } = await client.models.NfcScan.create({
        uid,
        sessionId: id,
        readerName: this.reader.state().terminal ?? null,
        result: 'pending',
        ttl: nowSeconds() + TTL_SECONDS,
      });
      if (errors?.length || !data) throw new Error(errors?.map((error) => error.message).join('; ') || 'Lecture non publiée.');
      this.pendingScanId = data.id;
      clearTimeout(this.answerTimer);
      clearInterval(this.answerPoll);
      this.answerTimer = setTimeout(() => this.zone.run(() => {
        if (this.pendingScanId !== data.id) return;
        this.pendingScanId = null;
        clearInterval(this.answerPoll);
        this.showFeedback({ uid, result: 'unanswered', message: 'Pas de réponse de fees-collector : vérifiez le pointage sur le PC.' });
      }), ANSWER_TIMEOUT_MS);
      // La réponse peut arriver avant que la publication de la lecture soit confirmée.
      const syncVerdict = () => void client.models.NfcScan.get({ id: data.id }).then(current => {
        if (current.errors?.length) throw new Error(current.errors.map(error => error.message).join('; '));
        const scan = current.data;
        if (scan && this.client === client && this.sessionId === id) this.zone.run(() => this.applyVerdict(scan));
      }).catch(error => console.warn('[ppTPE][NFC] Vérification du verdict impossible', error));
      syncVerdict();
      this.answerPoll = setInterval(syncVerdict, 2_000);
    } catch (error) {
      console.warn('[ppTPE][NFC] Publication de la lecture impossible', error);
      this.zone.run(() => this.showFeedback({ uid, result: 'unanswered', message: 'Lecture non transmise : vérifiez la connexion réseau.' }));
    }
  }

  private applyVerdict(scan: Schema['NfcScan']['type']): void {
    if (scan.id !== this.pendingScanId || !scan.result || scan.result === 'pending') return;
    this.pendingScanId = null;
    clearTimeout(this.answerTimer);
    clearInterval(this.answerPoll);
    this.showFeedback({ uid: scan.uid, result: scan.result, message: scan.message ?? '' });
  }

  private applyCollector(session: Schema['NfcReaderSession']['type']): void {
    if (session.collectorSequence != null && session.collectorSequence < this.collectorSequence) return;
    if (session.collectorSequence != null) this.collectorSequence = session.collectorSequence;
    this.collectorRevision++;
    this.collectorStatus = session.collectorStatus ?? null;
    this.collectorTournament = session.collectorTournament ?? '';
    this.collectorMessage = session.collectorMessage ?? '';
    this.collectorUpdatedAt = session.collectorUpdatedAt ?? 0;
    this.refreshCollector();
  }

  private refreshCollector(): void {
    if (this.isCollectorActive()) {
      this.collector.set({ status: 'active', tournament: this.collectorTournament, message: '' });
    } else if (this.collectorStatus === 'paused' || this.collectorStatus === 'stopped') {
      // Un arrêt reste affiché tel quel : fees-collector ne republie plus de heartbeat dans cet état.
      this.collector.set({ status: this.collectorStatus, tournament: this.collectorTournament, message: this.collectorMessage });
    } else {
      this.collector.set({ status: 'absent', tournament: '', message: '' });
    }
  }

  private isCollectorActive(): boolean {
    return this.collectorStatus === 'active' && nowSeconds() - this.collectorUpdatedAt <= STALE_SECONDS;
  }

  private showFeedback(feedback: Omit<ScanFeedback, 'at'>, expires = true): void {
    clearTimeout(this.feedbackTimer);
    const shown = { ...feedback, at: new Date() };
    this.feedback.set(shown);
    if (expires) {
      this.lastReading.set(shown);
      if (feedback.result !== 'pending') {
        void this.reader.beep(BUZZER_PATTERNS[feedback.result]);
      }
      this.feedbackTimer = setTimeout(() => this.zone.run(() => this.feedback.set(null)), FEEDBACK_DISPLAY_MS);
    }
  }
}
