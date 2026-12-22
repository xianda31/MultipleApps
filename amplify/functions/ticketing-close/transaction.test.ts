import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { reconcilePhysicalPayments } from './reconciliation';
import { ClosureTables, ClosureRequest, commitClosure, readClosureHistory, reopenClosure } from './transaction';

const tables: ClosureTables = { closures: 'closures', entries: 'entries', products: 'products' };
const input: ClosureRequest = {
  eventId: 'event', eventTitle: 'Repas', season: '2026/2027', date: '2026-11-26',
  productUpdatedAt: 'v1', productCode: 'Noel26',
  unpaidReservations: [{ id: 'unpaid', memberName: 'Camille', isMember: true, amountCents: 1500 }],
  reconciliation: reconcilePhysicalPayments(
    [{ id: 'payment', mode: 'cash', amountCents: 3000, reservationCount: 1 }],
    [{ id: 'reservation', paymentId: 'payment', amountCents: 3000 }],
    { cash: 2800, cheque: 0 }, 'Écart', 'EVENT',
  ),
};
const now = new Date('2026-11-26T14:00:00Z');

function fixture() {
  const data = new Map<string, Map<string, Record<string, unknown>>>();
  for (const table of Object.values(tables)) data.set(table, new Map());
  data.get(tables.products)!.set('event', { id: 'event', updatedAt: 'v1' });
  let loseResponse = false;
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-3' }));
  client.send = (async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: data.get(command.input.TableName!)!.get(String(command.input.Key!['id'])) };
    }
    if (command instanceof UpdateCommand) {
      const root = data.get(tables.closures)!.get(String(command.input.Key!['id']));
      const sequence = command.input.ExpressionAttributeValues![':sequence'];
      if (!root || root['reopened'] === true || (root['latestSequence'] ?? 1) !== sequence) {
        throw new Error('condition failed');
      }
      root['reopened'] = true;
      root['latestSequence'] = sequence;
      return {};
    }
    if (command instanceof TransactWriteCommand) {
      const actions = command.input.TransactItems!;
      const update = actions.find(action => action.Update)?.Update;
      const root = update && data.get(update.TableName!)!.get(String(update.Key!['id']));
      if (data.get(tables.products)!.get('event')?.['updatedAt']
          !== actions.find(action => action.ConditionCheck)?.ConditionCheck?.ExpressionAttributeValues?.[':updatedAt']
        || actions.some(action => action.Put && data.get(action.Put.TableName!)!.has(String(action.Put.Item!['id'])))
        || (update && (!root || root['reopened'] !== true || root['latestSequence'] !== update.ExpressionAttributeValues?.[':previous']))) {
        throw new Error('transaction cancelled');
      }
      for (const action of actions) {
        if (action.Put) data.get(action.Put.TableName!)!.set(String(action.Put.Item!['id']), action.Put.Item!);
      }
      if (update && root) {
        root['reopened'] = false;
        root['latestSequence'] = update.ExpressionAttributeValues![':sequence'];
      }
      if (loseResponse) throw new Error('response lost');
      return {};
    }
    throw new Error('Unexpected database command');
  }) as typeof client.send;
  return { client, data, loseResponse: () => { loseResponse = true; } };
}

test('commits a report and deposits atomically, and replays after a lost response', async () => {
  const f = fixture();
  f.loseResponse();
  const first = await commitClosure(f.client, tables, input, now);
  assert.equal(first.replayed, true);
  assert.equal(f.data.get(tables.closures)!.size, 1);
  assert.equal(f.data.get(tables.entries)!.size, 1);
  assert.equal(f.data.get(tables.entries)!.get(first.entryIds[0])?.['ticketingClosureId'], first.closureId);
  assert.equal(f.data.get(tables.entries)!.get(first.entryIds[0])?.['bank_report'], null);
  assert.deepEqual(f.data.get(tables.entries)!.get(first.entryIds[0])?.['operations'], [
    { label: 'Billetterie : dépôt espèces', values: { EVENT: 28 }, productCodes: '#Noel26' },
  ]);
  assert.deepEqual(f.data.get(tables.closures)!.get(first.closureId)?.['unpaidReservations'], input.unpaidReservations);
  const second = await commitClosure(f.client, tables, input, now);
  assert.deepEqual(second, first);
  assert.equal(f.data.get(tables.entries)!.size, 1);
  await assert.rejects(commitClosure(f.client, tables, { ...input, date: '2026-11-27' }, now), /clôture différente/);
});

test('refuses a product changed after the snapshot', async () => {
  const f = fixture();
  f.data.get(tables.products)!.get('event')!['updatedAt'] = 'v2';
  await assert.rejects(commitClosure(f.client, tables, input, now), /transaction cancelled/);
  assert.equal(f.data.get(tables.closures)!.size, 0);
});

test('detects an incomplete stored closure on retry', async () => {
  const f = fixture();
  const result = await commitClosure(f.client, tables, input, now);
  f.data.get(tables.entries)!.delete(result.entryIds[0]);
  await assert.rejects(commitClosure(f.client, tables, input, now), /incomplètes/);
});

test('reopens a legacy report and atomically closes a complementary 5 euro discrepancy exactly once', async () => {
  const f = fixture();
  const first = await commitClosure(f.client, tables, input, now);
  const root = f.data.get(tables.closures)!.get(first.closureId)!;
  delete root['sequence'];
  delete root['latestSequence'];
  delete root['reopened'];
  const originalReconciliation = structuredClone(root['reconciliation']);
  assert.equal((await readClosureHistory(f.client, tables.closures, 'event')).closed, true);

  await reopenClosure(f.client, tables.closures, 'event', 1);
  assert.equal((await readClosureHistory(f.client, tables.closures, 'event')).closed, false);
  const complement: ClosureRequest = {
    ...input, sequence: 2, unpaidReservations: [],
    reconciliation: reconcilePhysicalPayments([], [], { cash: 500, cheque: 0 }, 'Espèces retrouvées', 'EVENT'),
  };
  f.loseResponse();
  const second = await commitClosure(f.client, tables, complement, now);
  assert.equal(second.replayed, true);
  assert.notEqual(second.closureId, first.closureId);
  assert.equal(f.data.get(tables.entries)!.size, 2);
  assert.deepEqual(f.data.get(tables.entries)!.get(second.entryIds[0])?.['amounts'], { bank_in: 5 });
  assert.deepEqual(root['reconciliation'], originalReconciliation);
  const state = await readClosureHistory(f.client, tables.closures, 'event');
  assert.equal(state.closed, true);
  assert.equal(state.reports.length, 2);
  assert.equal(complement.reconciliation.modes[0].differenceCents, 500);
  await assert.rejects(reopenClosure(f.client, tables.closures, 'event', 1), /condition failed/);
  assert.deepEqual(await commitClosure(f.client, tables, complement, now), second);
  assert.equal(f.data.get(tables.entries)!.size, 2);
});

test('rejects a complementary closure without reopening and detects missing historical reports', async () => {
  const f = fixture();
  await commitClosure(f.client, tables, input, now);
  await assert.rejects(commitClosure(f.client, tables, { ...input, sequence: 2 }, now), /transaction cancelled/);
  assert.equal(f.data.get(tables.entries)!.size, 1);
  const root = [...f.data.get(tables.closures)!.values()][0];
  root['latestSequence'] = 2;
  await assert.rejects(readClosureHistory(f.client, tables.closures, 'event'), /incomplet/);
});
