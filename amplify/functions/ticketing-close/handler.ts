import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { reconcilePhysicalPayments } from './reconciliation';
import { readPhysicalSnapshot } from './snapshot';
import { commitClosure, readClosureHistory, reopenClosure, verifyClosureEntries } from './transaction';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const s3 = new S3Client({});
const id = z.string().trim().min(1);
const cents = z.number().int().nonnegative().safe();
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('state'), eventId: id }),
  z.object({ action: z.literal('preview'), eventId: id }),
  z.object({ action: z.literal('reopen'), eventId: id, sequence: z.number().int().positive().safe() }),
  z.object({
    action: z.literal('close'), eventId: id,
    sequence: z.number().int().positive().safe(),
    expectedCashCents: cents, expectedChequeCents: cents, countedCashCents: cents, countedChequeCents: cents,
    comment: z.string(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
]);

function environment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Configuration billetterie absente : ${name}.`);
  return value;
}

function tables() {
  return {
    closures: environment('CLOSURES_TABLE'),
    entries: environment('BOOK_ENTRY_TABLE'), products: environment('PRODUCT_TABLE'),
    reservations: environment('RESERVATIONS_TABLE'), payments: environment('PAYMENTS_TABLE'),
  };
}

async function getRecord(table: string, id: string) {
  return (await client.send(new GetCommand({ TableName: table, Key: { id }, ConsistentRead: true }))).Item;
}

function parisDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find(item => item.type === type)?.value;
  const year = part('year'), month = part('month'), day = part('day');
  if (!year || !month || !day) throw new Error('Date comptable indisponible.');
  return `${year}-${month}-${day}`;
}

function seasonOf(date: string): string {
  const parsed = new Date(`${date}T12:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('Date comptable invalide.');
  }
  const year = parsed.getUTCFullYear() - (parsed.getUTCMonth() < 6 ? 1 : 0);
  return `${year}/${year + 1}`;
}

async function accountingSeason(today: string): Promise<string> {
  const response = await s3.send(new GetObjectCommand({
    Bucket: environment('STORAGE_BUCKET_NAME'), Key: 'system/system_configuration.txt',
  }));
  if (!response.Body) throw new Error('Configuration comptable indisponible.');
  const config: unknown = JSON.parse(await response.Body.transformToString());
  if (!config || typeof config !== 'object' || !('accounting_initialized_season' in config)
    || typeof config.accounting_initialized_season !== 'string'
    || config.accounting_initialized_season !== seasonOf(today)) {
    throw new Error('La saison comptable n’est pas ouverte.');
  }
  return config.accounting_initialized_season;
}

export async function handler(event: { arguments: { input: unknown } }): Promise<string> {
  const raw = typeof event.arguments.input === 'string' ? JSON.parse(event.arguments.input) : event.arguments.input;
  const input = inputSchema.parse(raw);
  const names = tables();
  const now = new Date();
  const history = await readClosureHistory(client, names.closures, input.eventId);
  if (input.action === 'state') {
    return JSON.stringify({
      closure: history.closed ? history.reports[history.reports.length - 1] : null,
      reports: history.reports, nextSequence: history.reports.length + 1,
    });
  }
  if (input.action === 'reopen') {
    if (history.reports.length !== input.sequence || !history.reports.length) {
      throw new Error('La clôture a changé ; actualisez la page.');
    }
    if (history.closed) await reopenClosure(client, names.closures, input.eventId, input.sequence);
    return JSON.stringify({ reopened: true });
  }
  const accountedIds = new Set(history.reports.flatMap(report => z.object({
    reconciliation: z.object({ modes: z.array(z.object({ paymentIds: z.array(z.string()) })) }),
  }).parse(report).reconciliation.modes.flatMap(mode => mode.paymentIds)));
  if (input.action === 'preview') {
    if (history.closed) throw new Error('Cet événement est déjà clôturé.');
    const product = await getRecord(names.products, input.eventId);
    if (!product || typeof product['name'] !== 'string' || typeof product['account'] !== 'string'
      || typeof product['updatedAt'] !== 'string') throw new Error('Produit événement introuvable ou invalide.');
    const snapshot = await readPhysicalSnapshot(client, names, input.eventId, accountedIds);
    const expectedCashCents = snapshot.payments.filter(payment => payment.mode === 'cash')
      .reduce((sum, payment) => sum + payment.amountCents, 0);
    const expectedChequeCents = snapshot.payments.filter(payment => payment.mode === 'cheque')
      .reduce((sum, payment) => sum + payment.amountCents, 0);
    const expected = reconcilePhysicalPayments(
      snapshot.payments, snapshot.reservations, { cash: expectedCashCents, cheque: expectedChequeCents }, '', product['account'],
    );
    return JSON.stringify({
      expectedCashCents: expected.modes[0].expectedCents,
      expectedChequeCents: expected.modes[1].expectedCents,
      sequence: history.reports.length + 1,
    });
  }
  const today = parisDate(now);
  const season = await accountingSeason(today);
  if (input.date > today || seasonOf(input.date) !== season) throw new Error('Date de clôture hors de la saison comptable ouverte.');
  const sequence = input.sequence;
  const existing = history.reports[sequence - 1];
  if (existing) {
    const saved = z.object({
      date: z.string(),
      reconciliation: z.object({
        comment: z.string(),
        modes: z.array(z.object({
          mode: z.enum(['cash', 'cheque']), expectedCents: cents, countedCents: cents,
        })),
      }),
    }).parse(existing);
    const cash = saved.reconciliation.modes.find(mode => mode.mode === 'cash');
    const cheque = saved.reconciliation.modes.find(mode => mode.mode === 'cheque');
    if (saved.date !== input.date
      || saved.reconciliation.comment !== input.comment.trim()
      || cash?.expectedCents !== input.expectedCashCents || cash?.countedCents !== input.countedCashCents
      || cheque?.expectedCents !== input.expectedChequeCents || cheque?.countedCents !== input.countedChequeCents) {
      throw new Error('Cet événement possède déjà une clôture différente.');
    }
    await verifyClosureEntries(client, names, existing);
    return JSON.stringify({ alreadyClosed: true, closure: existing });
  }
  if (history.closed || sequence !== history.reports.length + 1) {
    throw new Error('La clôture a changé ; actualisez la page.');
  }
  const product = await getRecord(names.products, input.eventId);
  if (!product || typeof product['name'] !== 'string' || typeof product['account'] !== 'string'
    || typeof product['updatedAt'] !== 'string') throw new Error('Produit événement introuvable ou invalide.');
  const snapshot = await readPhysicalSnapshot(client, names, input.eventId, accountedIds);
  const price = product['price'];
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0
    || !Number.isSafeInteger(Math.round(price * 100))
    || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6) {
    throw new Error('Prix du produit événement invalide.');
  }
  const reconciliation = reconcilePhysicalPayments(
    snapshot.payments, snapshot.reservations,
    { cash: input.countedCashCents, cheque: input.countedChequeCents }, input.comment, product['account'],
  );
  if (reconciliation.modes[0].expectedCents !== input.expectedCashCents
    || reconciliation.modes[1].expectedCents !== input.expectedChequeCents) {
    throw new Error('Les encaissements attendus ont changé ; recommencez le comptage.');
  }
  return JSON.stringify(await commitClosure(client, names, {
    eventId: input.eventId, eventTitle: product['name'], productUpdatedAt: product['updatedAt'],
    season, date: input.date, sequence,
    reconciliation,
    unpaidReservations: snapshot.unpaidReservations.map(reservation => ({
      ...reservation, amountCents: Math.round(price * 100),
    })),
  }, now));
}
