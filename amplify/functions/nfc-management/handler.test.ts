import assert from 'node:assert/strict';
import { afterEach, test, mock } from 'node:test';
import { GetCommand, ScanCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { client, commitNfc as persistNfc } from './handler';

process.env['NFC_LOCK_TABLE'] = 'NfcLock';
const token = 'b814482e-3c45-4df4-a3ef-b7a4ec0446e7';
const commitNfc = (input: unknown, actor: string) => persistNfc(input, actor, token);

for (const model of ['Member', 'MemberNfcCard', 'NfcCardRequest', 'NfcHistory', 'NfcImportBatch']) {
  process.env[`${model}_TABLE`] = model;
}
afterEach(() => mock.restoreAll());
const now = '2026-11-14T10:00:00.000Z';
const card = {
  uid: '04E50142E37384', licenseNumber: '00123456', kind: 'WHITE', stockState: 'ASSIGNED',
  status: 'ACTIVE', assignedAt: now, assignedBy: 'client', createdAt: now, updatedAt: now,
};

test('writes card and audit atomically with a member activation guard and server identity', async () => {
  let transaction: TransactWriteCommand | undefined;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return {};
    if (command instanceof ScanCommand) return command.input.TableName === 'Member'
      ? { Items: [{ id: 'one', license_number: card.licenseNumber, lifecycleStatus: 'ACTIVE' }] } : { Items: [] };
    if (command instanceof TransactWriteCommand) { transaction = command; return {}; }
    throw new Error('Unexpected command');
  });
  const saved = await commitNfc({ action: 'ASSIGN', changes: [{ entity: 'card', expectedVersion: null, record: card }] }, 'trusted');
  assert.equal(saved[0].entity, 'card');
  const writes = transaction!.input.TransactItems!;
  assert.equal(writes.length, 4);
  assert.equal(writes[0].Put?.Item?.['assignedBy'], 'trusted');
  assert.equal(writes[0].Put?.ConditionExpression, 'attribute_not_exists(#key)');
  assert.equal(writes[1].Put?.Item?.['actor'], 'trusted');
  assert.equal(writes[2].Update?.TableName, 'Member');
  assert.match(writes[2].Update!.ConditionExpression!, /attribute_not_exists\(#revision\)/);
  assert.equal(writes[3].ConditionCheck?.TableName, 'NfcLock');
  assert.equal(writes[3].ConditionCheck?.ExpressionAttributeValues?.[':token'], token);
  assert.equal(writes[3].ConditionCheck?.ExpressionAttributeValues?.[':owner'], 'trusted');
  assert.equal(writes[3].ConditionCheck?.ExpressionAttributeValues?.[':kind'], 'workspace');
});

test('rejects stale versions and a disabled white-card transfer before any write', async () => {
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { ...card, status: 'DISABLED' } };
    throw new Error('No writes expected');
  });
  await assert.rejects(commitNfc({
    action: 'ASSIGN', changes: [{ entity: 'card', expectedVersion: 'stale', record: card }],
  }, 'trusted'), /concurrente/);
  await assert.rejects(commitNfc({
    action: 'ASSIGN', changes: [{ entity: 'card', expectedVersion: now, record: { ...card, licenseNumber: '00876543' } }],
  }, 'trusted'), /Transfert interdit/);
});

test('rejects inactive holders and propagates transaction failures', async () => {
  let active = false;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return {};
    if (command instanceof ScanCommand) return command.input.TableName === 'Member'
      ? { Items: [{ id: 'one', license_number: card.licenseNumber, lifecycleStatus: active ? 'ACTIVE' : 'BANNED' }] }
      : { Items: [] };
    if (command instanceof TransactWriteCommand) throw new Error('TransactionCanceledException');
    throw new Error('Unexpected command');
  });
  const input = { action: 'ASSIGN', changes: [{ entity: 'card', expectedVersion: null, record: card }] };
  await assert.rejects(commitNfc(input, 'trusted'), /non actif/);
  active = true;
  await assert.rejects(commitNfc(input, 'trusted'), /TransactionCanceledException/);
});

test('rejects another active card and permits an update of the same active card', async () => {
  let existing = { ...card, uid: '04E50142E37385' };
  let transaction: TransactWriteCommand | undefined;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return {};
    if (command instanceof ScanCommand) return command.input.TableName === 'Member'
      ? { Items: [{ id: 'one', license_number: card.licenseNumber, lifecycleStatus: 'ACTIVE', nfcCardRevision: 'revision' }] }
      : { Items: [existing] };
    if (command instanceof TransactWriteCommand) { transaction = command; return {}; }
    throw new Error('Unexpected command');
  });
  const input = { action: 'ASSIGN', changes: [{ entity: 'card', expectedVersion: null, record: card }] };
  await assert.rejects(commitNfc(input, 'trusted'), /autre carte active/);
  existing = card;
  await commitNfc(input, 'trusted');
  const guard = transaction!.input.TransactItems!.find(item => item.Update)?.Update;
  assert.match(guard!.ConditionExpression!, /#revision = :revision/);
  assert.equal(guard!.ExpressionAttributeValues![':revision'], 'revision');
});

test('serializes concurrent activations even if both scans see no active card', async () => {
  let revision = 'initial';
  let waiting = 0;
  let release!: () => void;
  const bothScanned = new Promise<void>(resolve => { release = resolve; });
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return {};
    if (command instanceof ScanCommand && command.input.TableName === 'Member') {
      return { Items: [{ id: 'one', license_number: card.licenseNumber, lifecycleStatus: 'ACTIVE', nfcCardRevision: revision }] };
    }
    if (command instanceof ScanCommand) {
      if (++waiting === 2) release();
      await bothScanned;
      return { Items: [] };
    }
    if (command instanceof TransactWriteCommand) {
      const guard = command.input.TransactItems!.find(item => item.Update)!.Update!;
      if (guard.ExpressionAttributeValues![':revision'] !== revision) throw new Error('TransactionCanceledException');
      revision = guard.ExpressionAttributeValues![':nextRevision'] as string;
      return {};
    }
    throw new Error('Unexpected command');
  });
  const activate = (uid: string) => commitNfc({
    action: 'ASSIGN', changes: [{ entity: 'card', expectedVersion: null, record: { ...card, uid } }],
  }, 'trusted');
  const results = await Promise.allSettled([activate(card.uid), activate('04E50142E37385')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
});

test('rejects two active cards in one transaction but permits an atomic replacement', async () => {
  let transaction: TransactWriteCommand | undefined;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return command.input.Key?.['uid'] === card.uid ? { Item: card } : {};
    if (command instanceof ScanCommand) return command.input.TableName === 'Member'
      ? { Items: [{ id: 'one', license_number: card.licenseNumber, lifecycleStatus: 'ACTIVE' }] }
      : { Items: [card] };
    if (command instanceof TransactWriteCommand) { transaction = command; return {}; }
    throw new Error('Unexpected command');
  });
  const replacement = { ...card, uid: '04E50142E37385' };
  const changes = [
    { entity: 'card', expectedVersion: now, record: card },
    { entity: 'card', expectedVersion: null, record: replacement },
  ];
  await assert.rejects(commitNfc({ action: 'ASSIGN', changes }, 'trusted'), /autre carte active/);
  changes[0].record = { ...card, status: 'DISABLED' };
  await commitNfc({ action: 'ASSIGN', changes }, 'trusted');
  assert.equal(transaction!.input.TransactItems!.filter(item => item.Update?.TableName === 'Member').length, 1);
});

test('clears the sparse licence index on return while preserving the former holder in audit', async () => {
  let transaction: TransactWriteCommand | undefined;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: card };
    if (command instanceof TransactWriteCommand) { transaction = command; return {}; }
    throw new Error('Unexpected command');
  });
  await commitNfc({
    action: 'RETURN', changes: [{
      entity: 'card', expectedVersion: now,
      record: { ...card, status: 'DISABLED', stockState: 'AVAILABLE', licenseNumber: null, assignedAt: null, assignedBy: null },
    }],
  }, 'trusted');
  assert.equal(transaction!.input.TransactItems![0].Put?.Item?.['licenseNumber'], undefined);
  assert.equal(JSON.parse(transaction!.input.TransactItems![1].Put?.Item?.['before']).licenseNumber, card.licenseNumber);
});

test('allows only a disabled personal card to be corrected to white without other changes', async () => {
  let previous = { ...card, kind: 'PERSONAL', status: 'DISABLED' };
  let transaction: TransactWriteCommand | undefined;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: previous };
    if (command instanceof TransactWriteCommand) { transaction = command; return {}; }
    throw new Error('Unexpected command');
  });

  const record = { ...previous, kind: 'WHITE' };
  const commit = (action: string, next: typeof record) => commitNfc({
    action, changes: [{ entity: 'card', expectedVersion: now, record: next }],
  }, 'trusted');
  await commit('CLASSIFY_WHITE', record);
  assert.equal(transaction!.input.TransactItems![0].Put?.Item?.['kind'], 'WHITE');
  assert.equal(transaction!.input.TransactItems![1].Put?.Item?.['action'], 'CLASSIFY_WHITE');
  await assert.rejects(commit('ASSIGN', record), /type de carte/);
  await assert.rejects(commit('CLASSIFY_WHITE', { ...record, licenseNumber: '00876543' }), /type de carte/);
  previous = { ...previous, status: 'ACTIVE' };
  await assert.rejects(commit('CLASSIFY_WHITE', record), /type de carte/);
  previous = { ...previous, status: 'DISABLED', stockState: 'RETIRED' };
  await assert.rejects(commit('CLASSIFY_WHITE', { ...record, stockState: 'RETIRED' }), /type de carte/);
});

test('restores lost and retired cards only through an explicit non-activating action', async () => {
  let previous = { ...card, status: 'DISABLED', stockState: 'RETIRED' };
  let transaction: TransactWriteCommand | undefined;
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: previous };
    if (command instanceof TransactWriteCommand) { transaction = command; return {}; }
    throw new Error('Unexpected command');
  });
  const record = { ...previous, stockState: 'ASSIGNED' };
  const commit = (action: string, next: typeof record) => commitNfc({
    action, changes: [{ entity: 'card', expectedVersion: now, record: next }],
  }, 'trusted');
  await assert.rejects(commit('RETURN', record), /explicite/);
  await assert.rejects(commit('RESTORE', { ...record, licenseNumber: '00876543' }), /Transfert interdit/);
  await assert.rejects(commit('RESTORE', { ...record, status: 'ACTIVE' }), /hors service/);
  await commit('RESTORE', record);
  assert.equal(transaction!.input.TransactItems![1].Put?.Item?.['action'], 'RESTORE');
  previous = { ...previous, stockState: 'LOST', kind: 'PERSONAL' };
  await commit('RESTORE', { ...record, kind: 'PERSONAL' });
  previous = { ...previous, stockState: 'ASSIGNED' };
  await assert.rejects(commit('RESTORE', { ...record, kind: 'PERSONAL' }), /invalide/);
});

test('rejects a new card without a type', async () => {
  mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return {};
    throw new Error('No writes expected');
  });
  await assert.rejects(commitNfc({
    action: 'REGISTER_WHITE', changes: [{
      entity: 'card', expectedVersion: null,
      record: { ...card, kind: null, status: 'DISABLED', stockState: 'ASSIGNED' },
    }],
  }, 'trusted'), /type/);
});
