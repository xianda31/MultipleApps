import assert from 'node:assert/strict';
import test from 'node:test';
import { physicalDepositEntries, reconcilePhysicalPayments, PhysicalPayment, PaidReservation } from './reconciliation';

const payments: PhysicalPayment[] = [
  { id: 'cash', mode: 'cash', amountCents: 3000, reservationCount: 2 },
  { id: 'cheque', mode: 'cheque', amountCents: 1500, reservationCount: 1 },
];
const reservations: PaidReservation[] = [
  { id: 'one', paymentId: 'cash', amountCents: 1500 },
  { id: 'two', paymentId: 'cash', amountCents: 1500 },
  { id: 'three', paymentId: 'cheque', amountCents: 1500 },
];

test('reconciles grouped cash and cheque payments against the amounts counted', () => {
  const result = reconcilePhysicalPayments(payments, reservations, { cash: 2800, cheque: 1600 }, '  Écart constaté  ', 'EVENT');
  assert.equal(result.comment, 'Écart constaté');
  assert.deepEqual(result.modes, [
    { mode: 'cash', expectedCents: 3000, countedCents: 2800, differenceCents: -200,
      revenueAccount: 'EVENT', paymentIds: ['cash'], reservationIds: ['one', 'two'] },
    { mode: 'cheque', expectedCents: 1500, countedCents: 1600, differenceCents: 100,
      revenueAccount: 'EVENT', paymentIds: ['cheque'], reservationIds: ['three'] },
  ]);
});

test('requires a comment when either physical payment mode differs, including offsetting differences', () => {
  assert.throws(
    () => reconcilePhysicalPayments(payments, reservations, { cash: 2900, cheque: 1600 }, ' ', 'EVENT'),
    /commentaire/,
  );
  assert.doesNotThrow(() => reconcilePhysicalPayments(payments, reservations, { cash: 3000, cheque: 1500 }, '', 'EVENT'));
});

test('refuses incomplete or inconsistent snapshots instead of accounting a partial total', () => {
  assert.throws(() => reconcilePhysicalPayments(payments, reservations.slice(0, 2), { cash: 3000, cheque: 1500 }, '', 'EVENT'), /incomplètes/);
  assert.throws(() => reconcilePhysicalPayments(payments, [{ ...reservations[0], amountCents: 1499 }, ...reservations.slice(1)],
    { cash: 3000, cheque: 1500 }, '', 'EVENT'), /différent/);
  assert.throws(() => reconcilePhysicalPayments([...payments, payments[0]], reservations,
    { cash: 3000, cheque: 1500 }, '', 'EVENT'), /double/);
  assert.throws(() => reconcilePhysicalPayments(payments, [...reservations, { ...reservations[0], id: 'unknown', paymentId: 'unknown' }],
    { cash: 3000, cheque: 1500 }, '', 'EVENT'), /sans encaissement/);
});

test('uses the event revenue account even for an unexpected amount, and rejects invalid input', () => {
  const result = reconcilePhysicalPayments([], [], { cash: 100, cheque: 0 }, 'excédent', 'EVENT');
  assert.equal(result.modes[0].revenueAccount, 'EVENT');
  assert.equal(result.modes[0].countedCents, 100);
  assert.throws(() => reconcilePhysicalPayments(payments, reservations, { cash: -1, cheque: 1500 }, '', 'EVENT'), /invalide/);
  assert.throws(() => reconcilePhysicalPayments(payments, reservations, { cash: 3000.5, cheque: 1500 }, '', 'EVENT'), /invalide/);
  assert.throws(() => reconcilePhysicalPayments(payments, reservations, { cash: 3000, cheque: 1500 }, '', ' '), /compte de recette/i);
});

test('prepares balanced bank deposits for the amounts counted and excludes the comment from tags', () => {
  const reconciliation = reconcilePhysicalPayments(payments, reservations, { cash: 2800, cheque: 1500 }, 'Commentaire privé', 'EVENT');
  const entries = physicalDepositEntries(reconciliation, 'Repas', '2026/2027', '2026-11-26');
  assert.deepEqual(entries, [
    { season: '2026/2027', date: '2026-11-26', tag: 'Repas — écart de caisse espèces -2,00 €',
      transaction_id: 'dépôt_collecte_espèces', amounts: { bank_in: 28 },
      operations: [{ label: 'Billetterie : dépôt espèces', values: { EVENT: 28 } }] },
    { season: '2026/2027', date: '2026-11-26', tag: 'Repas',
      transaction_id: 'dépôt_collecte_chèques', amounts: { bank_in: 15 },
      operations: [{ label: 'Billetterie : dépôt chèques', values: { EVENT: 15 } }] },
  ]);
  assert.equal(entries.some(entry => entry.tag.includes('Commentaire privé')), false);
});

test('does not prepare a zero-value deposit while retaining its discrepancy in the report', () => {
  const reconciliation = reconcilePhysicalPayments(payments, reservations, { cash: 0, cheque: 1500 }, 'Espèces manquantes', 'EVENT');
  const entries = physicalDepositEntries(reconciliation, 'Repas', '2026/2027', '2026-11-26');
  assert.equal(reconciliation.modes[0].differenceCents, -3000);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].transaction_id, 'dépôt_collecte_chèques');
});

test('includes the event product code in both cash and cheque deposit operations', () => {
  const reconciliation = reconcilePhysicalPayments(payments, reservations, { cash: 3000, cheque: 1500 }, '', 'EVENT');
  const entries = physicalDepositEntries(reconciliation, 'Repas', '2026/2027', '2026-11-26', ' Noel26 ');
  assert.deepEqual(entries.map(entry => entry.operations[0].productCodes), ['#Noel26', '#Noel26']);
});

test('does not invent a product code when the event has none', () => {
  const reconciliation = reconcilePhysicalPayments(payments, reservations, { cash: 3000, cheque: 1500 }, '', 'EVENT');
  const entries = physicalDepositEntries(reconciliation, 'Repas', '2026/2027', '2026-11-26', ' ');
  assert.equal(entries.some(entry => 'productCodes' in entry.operations[0]), false);
});
