import { Injectable, OnDestroy } from '@angular/core';
import { generateClient } from 'aws-amplify/api';
import { BehaviorSubject } from 'rxjs';
import type { Schema } from '../../../../../../../amplify/data/resource';

type CashierRole = 'pointage' | 'boutique';
export type CashierPresenceState = 'inactive' | 'checking' | 'unknown' | 'clear' | 'conflict';
type PresenceInput = { id: string; gameId: string; role: CashierRole; ttl: number };
type Presence = PresenceInput & { updatedAt?: string | null };

@Injectable({ providedIn: 'root' })
export class TournamentCashierPresenceStore {
  private readonly client = generateClient<Schema>({ authMode: 'userPool' });

  async write(presence: PresenceInput, created: boolean): Promise<string> {
    const model = this.client.models.TournamentCashierPresence;
    const first = created ? await model.update(presence) : await model.create(presence);
    if (first.data?.updatedAt && !first.errors?.length) return first.data.updatedAt;
    const second = created ? await model.create(presence) : await model.update(presence);
    if (second.data?.updatedAt && !second.errors?.length) return second.data.updatedAt;
    const errors = [...(first.errors ?? []), ...(second.errors ?? [])];
    throw new Error(errors.map(error => error.message).join('\n') || 'Présence caisse non enregistrée.');
  }

  async list(gameId: string): Promise<Presence[]> {
    const items: Presence[] = [];
    let nextToken: string | null | undefined;
    do {
      const page = await this.client.models.TournamentCashierPresence.cashierPresenceByGame(
        { gameId }, { nextToken: nextToken || undefined },
      );
      if (page.errors?.length) throw new Error(page.errors.map(error => error.message).join('\n'));
      items.push(...page.data);
      nextToken = page.nextToken;
    } while (nextToken);
    return items;
  }

  async remove(id: string): Promise<void> {
    const result = await this.client.models.TournamentCashierPresence.delete({ id });
    if (result.errors?.length) throw new Error(result.errors.map(error => error.message).join('\n'));
  }
}

interface PresenceSession {
  id: string;
  gameId: string;
  role: CashierRole;
  created: boolean;
  writeAttempted: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

@Injectable()
export class TournamentCashierPresenceMonitor implements OnDestroy {
  private session?: PresenceSession;
  private readonly stateSubject = new BehaviorSubject<CashierPresenceState>('inactive');
  readonly state$ = this.stateSubject.asObservable();

  constructor(private store: TournamentCashierPresenceStore) {}

  start(gameId: string, role: CashierRole): void {
    if (this.session?.gameId === gameId && this.session.role === role) return;
    this.stop();
    const session: PresenceSession = { id: crypto.randomUUID(), gameId, role, created: false, writeAttempted: false };
    this.session = session;
    this.stateSubject.next('checking');
    void this.refresh(session);
  }

  stop(): void {
    const session = this.session;
    this.session = undefined;
    if (session?.timer) clearTimeout(session.timer);
    this.stateSubject.next('inactive');
    if (session?.writeAttempted) this.remove(session.id);
  }

  ngOnDestroy(): void {
    this.stop();
    this.stateSubject.complete();
  }

  private async refresh(session: PresenceSession): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const presence: PresenceInput = {
      id: session.id, gameId: session.gameId, role: session.role,
      ttl: now + 86400,
    };
    session.writeAttempted = true;
    const write = this.store.write(presence, session.created);
    void write.then(() => {
      if (this.session !== session) this.remove(session.id);
    }, error => console.error('[Caisse tournoi] Écriture de présence impossible :', error));
    try {
      const writtenAt = await this.withTimeout(write);
      if (this.session !== session) return;
      const serverTime = Date.parse(writtenAt);
      if (!Number.isFinite(serverTime)) throw new Error('Horodatage serveur de la caisse invalide.');
      session.created = true;
      const items = await this.withTimeout(this.store.list(session.gameId));
      if (this.session !== session) return;
      const conflict = items.some(item => {
        if (item.gameId !== session.gameId || item.role === session.role) return false;
        const updatedAt = Date.parse(item.updatedAt ?? '');
        if (!Number.isFinite(updatedAt)) throw new Error('Horodatage de présence caisse invalide.');
        return updatedAt > serverTime - 150_000;
      });
      this.stateSubject.next(conflict ? 'conflict' : 'clear');
    } catch (error) {
      if (this.session !== session) return;
      console.error('[Caisse tournoi] Vérification de présence impossible :', error);
      this.stateSubject.next('unknown');
    }
    if (this.session === session) session.timer = setTimeout(() => void this.refresh(session), 10_000);
  }

  private async withTimeout<T>(request: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Délai de vérification de la caisse dépassé.')), 8_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private remove(id: string): void {
    void this.store.remove(id).catch(error => {
      console.error('[Caisse tournoi] Libération de présence impossible :', error);
    });
  }
}
