import { Injectable } from '@angular/core';
import { generateClient } from 'aws-amplify/data';
import { z } from 'zod';
import type { Schema } from '../../../../../../amplify/data/resource';

type LockKind = 'checkin' | 'workspace';
const lockResponseSchema = z.object({
  acquired: z.boolean().optional(), token: z.string().uuid().optional(), occupied: z.boolean().optional(),
  kind: z.enum(['checkin', 'workspace']).optional(), label: z.string().optional(),
  renewed: z.boolean().optional(), released: z.boolean().optional(),
});

export interface NfcLease {
  readonly token: string;
  release(): Promise<void>;
}
export type NfcLockStatus = { occupied: boolean; kind?: LockKind; label?: string };

export class NfcLockBusyError extends Error {}

@Injectable({ providedIn: 'root' })
export class NfcLockService {
  private get client() { return generateClient<Schema>({ authMode: 'userPool' }); }

  private async control(input: object): Promise<z.infer<typeof lockResponseSchema>> {
    let timer: number | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('Délai de réponse du verrou NFC dépassé.')), 8_000);
    });
    let result: Awaited<ReturnType<typeof this.client.mutations.controlNfcLock>>;
    try {
      result = await Promise.race([this.client.mutations.controlNfcLock({ input: JSON.stringify(input) }), timeout]);
    } finally {
      window.clearTimeout(timer);
    }
    if (result.errors?.length) throw new Error(result.errors.map(error => error.message).join('; '));
    let data: unknown = result.data;
    for (let i = 0; i < 2 && typeof data === 'string'; i++) data = JSON.parse(data);
    return lockResponseSchema.parse(data);
  }

  async status(): Promise<NfcLockStatus> {
    const response = await this.control({ action: 'status' });
    if (response.occupied === undefined) throw new Error('État du verrou NFC non confirmé.');
    return { occupied: response.occupied, kind: response.kind, label: response.label };
  }

  async acquire(kind: LockKind, label: string, onLost: (error: Error) => void): Promise<NfcLease> {
    const response = await this.control({ action: 'acquire', kind, label: label.slice(0, 120) });
    if (!response.acquired || typeof response.token !== 'string') {
      if (response.acquired !== false) throw new Error('Acquisition du verrou NFC non confirmée.');
      const activity = response.label || (response.kind === 'checkin' ? 'Pointage NFC' : 'Espace NFC');
      throw new NfcLockBusyError(response.occupied
        ? `Lecteur NFC occupé : ${activity}. Réessayez après la fin de l’opération.`
        : 'Pointage NFC prioritaire en attente. Réessayez dans quelques instants.');
    }
    const token = response.token;
    let closed = false;
    let lost = false;
    let renewal: Promise<void> | undefined;
    const timer = window.setInterval(() => {
      if (closed || renewal) return;
      renewal = this.control({ action: 'renew', token }).then(result => {
        if (!result.renewed) throw new Error('Renouvellement du verrou NFC non confirmé.');
      }).catch(error => {
        if (!closed && !lost) {
          lost = true;
          window.clearInterval(timer);
          const failure = error instanceof Error ? error : new Error('Renouvellement du verrou NFC impossible.');
          console.error('[NFC] Verrou perdu', failure);
          onLost(failure);
        }
      }).finally(() => { renewal = undefined; });
    }, 12_000);
    return {
      token,
      release: async () => {
        if (closed) return;
        closed = true;
        window.clearInterval(timer);
        await renewal;
        if (lost) return;
        const result = await this.control({ action: 'release', token });
        if (!result.released) throw new Error('Libération du verrou NFC non confirmée.');
      },
    };
  }
}
