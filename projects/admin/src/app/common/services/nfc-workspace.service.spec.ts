import { NfcWorkspaceService } from './nfc-workspace.service';
import type { ImportBatch, NfcSnapshot, NfcChange } from '../../../../../common/nfc-contract';
import { changeCard } from '../../back/nfc/nfc-domain';

describe('NFC import persistence', () => {
  const token = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';
  const now = '2026-11-14T10:00:00.000Z';
  const row = { uid: '04E50142E37384', licenseNumber: '00123456', firstname: 'Alex', lastname: 'Exemple' };
  const snapshot: NfcSnapshot = {
    members: [{ id: 'one', license_number: row.licenseNumber, firstname: row.firstname, lastname: row.lastname, lifecycleStatus: 'ACTIVE' }],
    cards: [], requests: [], batches: [],
  };
  const batch: ImportBatch = {
    id: '2d9a979e-2ca7-44a4-bb84-ce9d69967c5e', filename: 'cards.csv', actor: 'operator',
    rows: [{ ...row, line: 2, outcome: 'CREATE', message: 'Nouvelle attribution' }],
    results: [], cursor: 0, createdAt: now, updatedAt: now,
  };

  it('reads persisted batches whether AWSJSON wraps their arrays once or twice', async () => {
    const service = new NfcWorkspaceService();
    const empty = { list: async () => ({ data: [] }) };
    const models = {
      MemberNfcCard: empty, Member: empty, NfcCardRequest: empty,
      NfcImportBatch: { list: async () => ({ data: [
        batch,
        { ...batch, rows: JSON.stringify(batch.rows), results: JSON.stringify(batch.results) },
        { ...batch, rows: JSON.stringify(JSON.stringify(batch.rows)), results: JSON.stringify(JSON.stringify(batch.results)) },
      ] }) },
    };
    Object.defineProperty(service, 'client', { get: () => ({ models }) });

    const loaded = await service.snapshot();
    expect(loaded.batches).toEqual([batch, batch, batch]);
  });

  it('commits a new attribution and its batch progress together', async () => {
    const service = new NfcWorkspaceService();
    const commit = spyOn(service, 'commit').and.callFake(async (_action, changes) => changes);
    const saved = await service.importNext(batch, snapshot, token);
    expect(saved.cursor).toBe(1);
    const changes = commit.calls.mostRecent().args[1];
    expect(changes.map(change => change.entity)).toEqual(['card', 'batch']);
    expect(changes[0].expectedVersion).toBeNull();
    expect(changes[1].expectedVersion).toBe(now);
    expect(batch.cursor).toBe(0);
  });

  it('blocks assignment to a member who already has another active card', async () => {
    const service = new NfcWorkspaceService();
    const commit = spyOn(service, 'commit').and.callFake(async (_action, changes) => changes);
    const active = changeCard('ASSIGN', row.uid, undefined, row.licenseNumber, snapshot.members, 'operator', now);
    await expectAsync(service.card('ASSIGN', '04E50142E37385', { ...snapshot, cards: [active] }, row.licenseNumber, token))
      .toBeRejectedWithError(/autre carte active/);
    expect(commit).not.toHaveBeenCalled();
    await service.card('ASSIGN', '04E50142E37385', { ...snapshot, cards: [{ ...active, status: 'DISABLED' }] }, row.licenseNumber, token);
    expect(commit).toHaveBeenCalled();
  });

  it('skips identical associations under a version check and records incompatible rows as errors', async () => {
    const service = new NfcWorkspaceService();
    const commit = spyOn(service, 'commit').and.callFake(async (_action, changes) => changes);
    const card = changeCard('ASSIGN', row.uid, undefined, row.licenseNumber, snapshot.members, 'operator', now);
    const saved = await service.importNext(batch, { ...snapshot, cards: [card] }, token);
    expect(saved.results[0].outcome).toBe('SKIP');
    expect(commit.calls.mostRecent().args[3]).toEqual([{ uid: card.uid, updatedAt: card.updatedAt }]);
    const failed = await service.importNext(batch, { ...snapshot, cards: [{ ...card, status: 'DISABLED' }] }, token);
    expect(failed.results[0].outcome).toBe('ERROR');
    expect(commit.calls.mostRecent().args[1].map(change => change.entity)).toEqual(['batch']);
  });

  it('does not advance the local cursor when an atomic write fails', async () => {
    const service = new NfcWorkspaceService();
    spyOn(service, 'commit').and.rejectWith(new Error('Concurrent update'));
    await expectAsync(service.importNext(batch, snapshot, token)).toBeRejectedWithError('Concurrent update');
    expect(batch.cursor).toBe(0);
    expect(batch.results).toEqual([]);
  });

  it('revalidates the complete file before creating a persistent batch', async () => {
    const service = new NfcWorkspaceService();
    spyOn(service, 'snapshot').and.resolveTo(snapshot);
    const commit = spyOn(service, 'commit');
    await expectAsync(service.createBatch('cards.csv', [row, row], token)).toBeRejectedWithError(/anomalies/);
    expect(commit).not.toHaveBeenCalled();
  });

  it('imports a supplier licence without padding using the member directory value', async () => {
    const service = new NfcWorkspaceService();
    spyOn(service, 'snapshot').and.resolveTo(snapshot);
    const commit = spyOn(service, 'commit').and.callFake(async (_action, changes) => changes);
    const created = await service.createBatch('cards.csv', [{ ...row, licenseNumber: '123456' }], token);
    const completed = await service.importNext(created, snapshot, token);

    expect(created.rows[0].licenseNumber).toBe('00123456');
    expect(completed.results[0].outcome).toBe('CREATE');
    const card = commit.calls.mostRecent().args[1][0];
    expect(card.entity).toBe('card');
    if (card.entity !== 'card') fail('Carte attendue');
    else expect(card.record.licenseNumber).toBe('00123456');
  });

  it('propagates backend errors instead of returning a success-shaped result', async () => {
    const service = new NfcWorkspaceService();
    Object.defineProperty(service, 'client', { get: () => ({
      mutations: { manageNfc: async () => ({ errors: [{ message: 'Conflict' }] }) },
    }) });
    await expectAsync(service.commit('IMPORT_START', [] as NfcChange[], token)).toBeRejectedWithError('Conflict');
  });

  it('confirms an attribution when AWSJSON wraps the serialized Lambda result', async () => {
    const service = new NfcWorkspaceService();
    const card = changeCard('ASSIGN', row.uid, undefined, row.licenseNumber, snapshot.members, 'operator', now);
    const changes: NfcChange[] = [{ entity: 'card', expectedVersion: null, record: card }];
    Object.defineProperty(service, 'client', { get: () => ({
      mutations: { manageNfc: async () => ({ data: JSON.stringify(JSON.stringify(changes)) }) },
    }) });

    await expectAsync(service.commit('ASSIGN', changes, token)).toBeResolvedTo(changes);
  });

  it('keeps an incomplete acknowledgement visibly unconfirmed', async () => {
    const service = new NfcWorkspaceService();
    const changes: NfcChange[] = [{ entity: 'batch', expectedVersion: null, record: batch }];
    Object.defineProperty(service, 'client', { get: () => ({
      mutations: { manageNfc: async () => ({ data: '[]' }) },
    }) });

    await expectAsync(service.commit('IMPORT_START', changes, token)).toBeRejectedWithError(/non confirmé.*Actualisez/);
  });
});
