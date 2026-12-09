import assert from 'node:assert/strict';
import test from 'node:test';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { priceUnpaidReservations, readPhysicalSnapshot } from './snapshot';

const tables = { payments: 'payments', reservations: 'reservations' };

function fixture() {
  const payments: Array<Record<string, unknown>> = [
    { id: 'cash', paymentMode: 'cash', status: 'active', totalAmount: 15, reservationCount: 1 },
    { id: 'card', paymentMode: 'card', status: 'active', totalAmount: 15, reservationCount: 1 },
    { id: 'cancelled', paymentMode: 'cheque', status: 'cancelled', totalAmount: 15, reservationCount: 1 },
  ];
  const reservations: Array<Record<string, unknown>> = [
    { id: 'alice', reservationStatus: 'sold', paidChannel: 'billetterie', paymentMode: 'cash', paymentId: 'cash', paidAmount: 15 },
    { id: 'bob', reservationStatus: 'sold', paidChannel: 'billetterie', paymentMode: 'card', paymentId: 'card', paidAmount: 15 },
  ];
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-3' }));
  client.send = (async (command: unknown) => {
    if (!(command instanceof ScanCommand)) throw new Error('Unexpected database command');
    assert.equal(command.input.ConsistentRead, true);
    const rows = command.input.TableName === tables.payments ? payments : reservations;
    return command.input.ExclusiveStartKey
      ? { Items: rows.slice(1) }
      : { Items: rows.slice(0, 1), LastEvaluatedKey: { id: 'next' } };
  }) as typeof client.send;
  return { client, payments, reservations };
}

test('reads every page and excludes card and cancelled payments', async () => {
  const f = fixture();
  assert.deepEqual(await readPhysicalSnapshot(f.client, tables, 'event'), {
    payments: [{ id: 'cash', mode: 'cash', amountCents: 1500, reservationCount: 1 }],
    reservations: [{ id: 'alice', paymentId: 'cash', amountCents: 1500 }],
    unpaidReservations: [],
  });
});

test('captures unpaid reservations without including them in the physical payments', async () => {
  const f = fixture();
  f.reservations.push({ id: 'unpaid', memberName: 'Camille', memberId: 'member', isMember: true, reservationStatus: 'reserved' });
  const snapshot = await readPhysicalSnapshot(f.client, tables, 'event');
  assert.deepEqual(snapshot.unpaidReservations, [
    { id: 'unpaid', memberName: 'Camille', memberId: 'member', isMember: true },
  ]);
  assert.equal(snapshot.payments.length, 1);
});

test('prices unpaid members and guests in closure reports, including zero and missing guest prices', () => {
  const unpaid = [
    { id: 'member', memberName: 'Member', isMember: true },
    { id: 'guest', memberName: 'Guest', isMember: false },
  ];
  assert.deepEqual(priceUnpaidReservations(unpaid, 15, 20).map(row => row.amountCents), [1500, 2000]);
  assert.deepEqual(priceUnpaidReservations(unpaid, 15, 0).map(row => row.amountCents), [1500, 0]);
  assert.deepEqual(priceUnpaidReservations(unpaid, 15, null).map(row => row.amountCents), [1500, 1500]);
  assert.throws(() => priceUnpaidReservations(unpaid, 15, 20.001), /invalide/);
});

test('excludes previously closed payments and their linked reservations, but keeps later payments', async () => {
  const f = fixture();
  f.payments.push({ id: 'later', paymentMode: 'cheque', status: 'active', totalAmount: 30, reservationCount: 2 });
  f.reservations.push(
    { id: 'c', reservationStatus: 'sold', paidChannel: 'billetterie', paymentMode: 'cheque', paymentId: 'later', paidAmount: 15 },
    { id: 'd', reservationStatus: 'sold', paidChannel: 'billetterie', paymentMode: 'cheque', paymentId: 'later', paidAmount: 15 },
  );
  const snapshot = await readPhysicalSnapshot(f.client, tables, 'event', new Set(['cash']));
  assert.deepEqual(snapshot.payments.map(payment => payment.id), ['later']);
  assert.deepEqual(snapshot.reservations.map(reservation => reservation.id), ['c', 'd']);
});

test('refuses mismatched modes and invalid stored amounts', async () => {
  const f = fixture();
  f.reservations[0]['paymentMode'] = 'cheque';
  await assert.rejects(readPhysicalSnapshot(f.client, tables, 'event'), /incohérent/);
  f.reservations[0]['paymentMode'] = 'cash';
  f.payments[0]['totalAmount'] = 1.001;
  await assert.rejects(readPhysicalSnapshot(f.client, tables, 'event'), /Montant du registre invalide/);
});
