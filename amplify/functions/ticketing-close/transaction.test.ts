import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { reconcilePhysicalPayments } from './reconciliation';
import { ClosureTables, ClosureRequest, commitClosure } from './transaction';

const tables: ClosureTables = { closures: 'closures', entries: 'entries', products: 'products' };
const input: ClosureRequest = {
  eventId: 'event', eventTitle: 'Repas', season: '2026/2027', date: '2026-11-26',
  productUpdatedAt: 'v1',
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
    if (command instanceof TransactWriteCommand) {
      const actions = command.input.TransactItems!;
      if (data.get(tables.products)!.get('event')?.['updatedAt']
          !== actions.find(action => action.ConditionCheck)?.ConditionCheck?.ExpressionAttributeValues?.[':updatedAt']
        || actions.some(action => action.Put && data.get(action.Put.TableName!)!.has(String(action.Put.Item!['id'])))) {
        throw new Error('transaction cancelled');
      }
      for (const action of actions) {
        if (action.Put) data.get(action.Put.TableName!)!.set(String(action.Put.Item!['id']), action.Put.Item!);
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
