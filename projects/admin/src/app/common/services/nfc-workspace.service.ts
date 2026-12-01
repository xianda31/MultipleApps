import { Injectable } from '@angular/core';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../../../../../../amplify/data/resource';
import {
  cardRequestSchema, importBatchSchema, historySchema, nfcCardSchema, nfcChangeSchema, nfcMemberSchema,
  type CardRequest, type ImportBatch, type ImportCheck, type ImportRow, type NfcCard,
  type NfcChange, type NfcHistory, type NfcSnapshot,
} from '../../../../../common/nfc-contract';
import { activeCardForMember, changeCard, changeRequest, normalizeUid, validateImport, type CardAction } from '../../back/nfc/nfc-domain';

function json(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

async function pages<T>(load: (nextToken?: string | null) => Promise<{
  data: T[]; nextToken?: string | null; errors?: { message: string }[];
}>): Promise<T[]> {
  const all: T[] = [];
  let nextToken: string | null | undefined;
  do {
    const result = await load(nextToken);
    if (result.errors?.length) throw new Error(result.errors.map(error => error.message).join('; '));
    all.push(...result.data);
    nextToken = result.nextToken;
  } while (nextToken);
  return all;
}

@Injectable({ providedIn: 'root' })
export class NfcWorkspaceService {
  private get client() { return generateClient<Schema>({ authMode: 'userPool' }); }

  async snapshot(): Promise<NfcSnapshot> {
    const models = this.client.models;
    const [cards, members, requests, batches] = await Promise.all([
      pages(token => models.MemberNfcCard.list({ nextToken: token })),
      pages(token => models.Member.list({ nextToken: token })),
      pages(token => models.NfcCardRequest.list({ nextToken: token })),
      pages(token => models.NfcImportBatch.list({ nextToken: token })),
    ]);
    return {
      cards: cards.map(card => nfcCardSchema.parse(card)),
      members: members.map(member => nfcMemberSchema.parse(member)),
      requests: requests.map(request => cardRequestSchema.parse(request)),
      batches: batches.map(batch => importBatchSchema.parse({
        ...batch, rows: json(json(batch.rows)), results: json(json(batch.results)),
      })),
    };
  }

  async summary(licenseNumber: string): Promise<{ cards: NfcCard[]; request: CardRequest | null }> {
    const models = this.client.models;
    const [cards, request] = await Promise.all([
      pages(token => models.MemberNfcCard.memberNfcCardsByLicense({ licenseNumber }, { nextToken: token })),
      models.NfcCardRequest.get({ licenseNumber }),
    ]);
    if (request.errors?.length) throw new Error(request.errors.map(error => error.message).join('; '));
    return {
      cards: cards.map(card => nfcCardSchema.parse(card)),
      request: request.data ? cardRequestSchema.parse(request.data) : null,
    };
  }

  async history(subject: string): Promise<NfcHistory[]> {
    const entries = await pages(token => this.client.models.NfcHistory.nfcHistoryBySubject(
      { subject }, { nextToken: token },
    ));
    return entries.map(entry => historySchema.parse({ ...entry, before: json(entry.before), after: json(entry.after) }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async commit(action: string, changes: NfcChange[], lockToken: string, cardChecks: { uid: string; updatedAt: string }[] = []): Promise<NfcChange[]> {
    const result = await this.client.mutations.manageNfc({ input: JSON.stringify({ action, changes, cardChecks, lockToken }) });
    if (result.errors?.length) throw new Error(result.errors.map(error => error.message).join('; '));
    try {
      // AWSJSON peut encapsuler la chaîne JSON déjà renvoyée par la Lambda.
      const data = json(json(result.data));
      const saved = nfcChangeSchema.array().parse(data);
      if (saved.length !== changes.length) throw new Error('Nombre de modifications confirmé incorrect.');
      return saved;
    } catch (cause) {
      throw new Error('Enregistrement NFC non confirmé. Actualisez pour vérifier avant de réessayer.', { cause });
    }
  }

  async card(action: CardAction, uid: string, snapshot: NfcSnapshot, license: string | undefined, lockToken: string): Promise<void> {
    uid = normalizeUid(uid);
    const previous = snapshot.cards.find(card => card.uid === uid);
    if (action === 'ASSIGN' && license && activeCardForMember(snapshot.cards, license, uid)) {
      throw new Error('Cet adhérent possède déjà une autre carte active.');
    }
    const record = changeCard(action, uid, previous, license, snapshot.members, '', new Date().toISOString());
    await this.commit(action, [{ entity: 'card', expectedVersion: previous?.updatedAt ?? null, record }], lockToken);
  }

  async request(
    license: string, stage: CardRequest['stage'], snapshot: NfcSnapshot, lockToken: string,
    orderReference?: string, orderQuantity?: number, uid?: string,
  ): Promise<void> {
    const previous = snapshot.requests.find(request => request.licenseNumber === license);
    const record = changeRequest(previous, license, stage, snapshot.members, new Date().toISOString(),
      orderReference, orderQuantity, snapshot.cards.find(card => card.uid === uid));
    await this.commit(`REQUEST_${stage}`, [{ entity: 'request', expectedVersion: previous?.updatedAt ?? null, record }], lockToken);
  }

  preview(rows: ImportRow[], snapshot: NfcSnapshot): ImportCheck[] {
    return validateImport(rows, snapshot.members, snapshot.cards);
  }

  async createBatch(filename: string, rows: ImportRow[], lockToken: string): Promise<ImportBatch> {
    const snapshot = await this.snapshot();
    const checked = this.preview(rows, snapshot);
    if (checked.some(row => row.outcome === 'ERROR')) throw new Error('Le lot contient des anomalies. Relancez les vérifications.');
    if (new TextEncoder().encode(JSON.stringify(checked)).length > 140_000) {
      throw new Error('Lot trop volumineux pour conserver son rapport. Scindez le fichier.');
    }
    const now = new Date().toISOString();
    const record: ImportBatch = {
      id: crypto.randomUUID(), filename, rows: checked, results: [], cursor: 0, actor: '', createdAt: now, updatedAt: now,
    };
    const [saved] = await this.commit('IMPORT_START', [{ entity: 'batch', expectedVersion: null, record }], lockToken);
    if (saved.entity !== 'batch') throw new Error('Réponse de création du lot invalide.');
    return saved.record;
  }

  async importNext(batch: ImportBatch, snapshot: NfcSnapshot, lockToken: string): Promise<ImportBatch> {
    if (batch.cursor >= batch.rows.length) throw new Error('Import déjà terminé.');
    const row = batch.rows[batch.cursor];
    const result = { ...this.preview([row], snapshot)[0], line: row.line };
    const changes: NfcChange[] = [];
    if (result.outcome === 'CREATE') {
      const card = changeCard('ASSIGN', result.uid, undefined, result.licenseNumber,
        snapshot.members, '', new Date().toISOString());
      changes.push({ entity: 'card', expectedVersion: null, record: card });
    }
    const next: ImportBatch = { ...batch, cursor: batch.cursor + 1, results: [...batch.results, result] };
    changes.push({ entity: 'batch', expectedVersion: batch.updatedAt, record: next });
    const existing = snapshot.cards.find(card => card.uid === result.uid);
    const checks = result.outcome === 'SKIP' && existing ? [{ uid: existing.uid, updatedAt: existing.updatedAt }] : [];
    const saved = await this.commit('IMPORT_ROW', changes, lockToken, checks);
    const updated = saved.find(change => change.entity === 'batch');
    if (!updated || updated.entity !== 'batch') throw new Error('Progression de l’import non confirmée.');
    return updated.record;
  }
}
