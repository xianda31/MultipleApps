import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { PaidReservation, PhysicalPayment, PhysicalPaymentMode } from './reconciliation';

export interface SnapshotTables {
  payments: string;
  reservations: string;
}

export interface PhysicalSnapshot {
  payments: PhysicalPayment[];
  reservations: PaidReservation[];
  unpaidReservations: Array<{ id: string; memberName: string; isMember: boolean; memberId?: string }>;
}

async function scanEvent(
  client: DynamoDBDocumentClient, table: string, field: 'productId' | 'expectedProductId', eventId: string,
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const page = await client.send(new ScanCommand({
      TableName: table, ConsistentRead: true,
      FilterExpression: '#event = :event',
      ExpressionAttributeNames: { '#event': field },
      ExpressionAttributeValues: { ':event': eventId },
      ExclusiveStartKey: cursor,
    }));
    rows.push(...(page.Items ?? []));
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  return rows;
}

function cents(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0
    || !Number.isSafeInteger(Math.round(value * 100))
    || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    throw new Error('Montant du registre invalide.');
  }
  return Math.round(value * 100);
}

export function priceUnpaidReservations(
  reservations: PhysicalSnapshot['unpaidReservations'], price: unknown, nonMemberPrice: unknown,
): Array<PhysicalSnapshot['unpaidReservations'][number] & { amountCents: number }> {
  const memberCents = cents(price);
  const nonMemberCents = nonMemberPrice == null ? memberCents : cents(nonMemberPrice);
  return reservations.map(reservation => ({
    ...reservation, amountCents: reservation.isMember ? memberCents : nonMemberCents,
  }));
}

function physicalMode(value: unknown): value is PhysicalPaymentMode {
  return value === 'cash' || value === 'cheque';
}

/**
 * Read the complete physical payment snapshot for the event.
 */
export async function readPhysicalSnapshot(
  client: DynamoDBDocumentClient, tables: SnapshotTables, eventId: string,
  accountedPaymentIds: ReadonlySet<string> = new Set(),
): Promise<PhysicalSnapshot> {
  if (!eventId.trim()) throw new Error('Événement manquant.');
  const [paymentRows, reservationRows] = await Promise.all([
    scanEvent(client, tables.payments, 'productId', eventId),
    scanEvent(client, tables.reservations, 'expectedProductId', eventId),
  ]);
  const activePayments = paymentRows.filter(row =>
    row['status'] === 'active' && physicalMode(row['paymentMode']) && !row['accountedAt']
    && !accountedPaymentIds.has(String(row['id'])));
  const physicalReservations = reservationRows.filter(row =>
    row['reservationStatus'] === 'sold' && row['paidChannel'] === 'billetterie'
    && physicalMode(row['paymentMode']) && !row['accountedAt']
    && !accountedPaymentIds.has(String(row['paymentId'])));

  const payments: PhysicalPayment[] = activePayments.map(row => {
    if (typeof row['id'] !== 'string' || !row['id']
      || !physicalMode(row['paymentMode'])
      || typeof row['reservationCount'] !== 'number') throw new Error('Encaissement physique invalide.');
    return {
      id: row['id'], mode: row['paymentMode'],
      amountCents: cents(row['totalAmount']), reservationCount: row['reservationCount'],
    };
  });
  const reservations: PaidReservation[] = physicalReservations.map(row => {
    if (typeof row['id'] !== 'string' || !row['id'] || typeof row['paymentId'] !== 'string' || !row['paymentId']) {
      throw new Error('Réservation physique sans encaissement.');
    }
    return { id: row['id'], paymentId: row['paymentId'], amountCents: cents(row['paidAmount']) };
  });
  const modeByPayment = new Map(payments.map(payment => [payment.id, payment.mode]));
  for (const row of physicalReservations) {
    if (modeByPayment.get(String(row['paymentId'])) !== row['paymentMode']) {
      throw new Error('Mode ou état de l’encaissement incohérent avec sa réservation.');
    }
  }
  const unpaidReservations = reservationRows
    .filter(row => row['reservationStatus'] === 'reserved')
    .map(row => {
      if (typeof row['id'] !== 'string' || !row['id']
        || typeof row['memberName'] !== 'string' || !row['memberName'].trim()
        || typeof row['isMember'] !== 'boolean'
        || (row['memberId'] != null && typeof row['memberId'] !== 'string')) {
        throw new Error('Réservation impayée invalide.');
      }
      return {
        id: row['id'], memberName: row['memberName'], isMember: row['isMember'],
        ...(typeof row['memberId'] === 'string' ? { memberId: row['memberId'] } : {}),
      };
    }).sort((a, b) => a.id.localeCompare(b.id));
  return { payments, reservations, unpaidReservations };
}
