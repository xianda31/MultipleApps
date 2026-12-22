import { createHash } from 'node:crypto';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ClosureReconciliation, physicalDepositEntries } from './reconciliation';

export interface ClosureTables {
  closures: string;
  entries: string;
  products: string;
}

export interface ClosureRequest {
  eventId: string;
  eventTitle: string;
  productCode?: string;
  season: string;
  date: string;
  productUpdatedAt: string;
  sequence?: number;
  reconciliation: ClosureReconciliation;
  unpaidReservations: Array<{ id: string; memberName: string; isMember: boolean; memberId?: string; amountCents: number }>;
}

export interface ClosureResult {
  closureId: string;
  entryIds: string[];
  replayed: boolean;
}

function stableId(prefix: string, value: string): string {
  return `${prefix}-${createHash('sha256').update(value).digest('hex')}`;
}

export function closureIdForEvent(eventId: string): string {
  return stableId('ticketing-close', eventId);
}

export function closureIdForSequence(eventId: string, sequence: number): string {
  return sequence === 1 ? closureIdForEvent(eventId) : stableId('ticketing-close-period', JSON.stringify([eventId, sequence]));
}

async function getRecord(client: DynamoDBDocumentClient, table: string, id: string): Promise<Record<string, unknown> | undefined> {
  return (await client.send(new GetCommand({ TableName: table, Key: { id }, ConsistentRead: true }))).Item;
}

export async function readClosureHistory(client: DynamoDBDocumentClient, table: string, eventId: string): Promise<{
  reports: Record<string, unknown>[]; closed: boolean;
}> {
  const first = await getRecord(client, table, closureIdForEvent(eventId));
  if (!first) return { reports: [], closed: false };
  if (first['eventId'] !== eventId) throw new Error('Fiche de clôture invalide.');
  const sequence = first['latestSequence'] ?? 1;
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1
    || (first['reopened'] !== undefined && typeof first['reopened'] !== 'boolean')) {
    throw new Error('État des clôtures invalide.');
  }
  const reports = [first];
  for (let index = 2; index <= sequence; index++) {
    const report = await getRecord(client, table, closureIdForSequence(eventId, index));
    if (!report || report['eventId'] !== eventId || report['sequence'] !== index) {
      throw new Error('Historique des clôtures incomplet.');
    }
    reports.push(report);
  }
  return { reports, closed: first['reopened'] !== true };
}

export async function reopenClosure(
  client: DynamoDBDocumentClient, table: string, eventId: string, expectedSequence: number,
): Promise<void> {
  await client.send(new UpdateCommand({
    TableName: table, Key: { id: closureIdForEvent(eventId) },
    UpdateExpression: 'SET reopened = :open, latestSequence = :sequence',
    ConditionExpression: 'attribute_exists(id) AND (attribute_not_exists(reopened) OR reopened = :closed) AND (latestSequence = :sequence OR (attribute_not_exists(latestSequence) AND :sequence = :one))',
    ExpressionAttributeValues: { ':open': true, ':closed': false, ':sequence': expectedSequence, ':one': 1 },
  }));
}

export async function verifyClosureEntries(
  client: DynamoDBDocumentClient, tables: ClosureTables, closure: Record<string, unknown>,
): Promise<{ closureId: string; entryIds: string[] }> {
  if (typeof closure['id'] !== 'string' || !Array.isArray(closure['entryIds'])
    || !closure['entryIds'].every(id => typeof id === 'string')) {
    throw new Error('Fiche de clôture invalide.');
  }
  const entryIds: string[] = closure['entryIds'];
  const entries = await Promise.all(entryIds.map(id => getRecord(client, tables.entries, id)));
  if (entries.some(entry => !entry || entry['ticketingClosureId'] !== closure['id'])) {
    throw new Error('Écritures de clôture incomplètes. Contactez un responsable.');
  }
  return { closureId: closure['id'], entryIds };
}

async function replay(
  client: DynamoDBDocumentClient, tables: ClosureTables, closure: Record<string, unknown>, fingerprint: string,
): Promise<ClosureResult> {
  if (closure['fingerprint'] !== fingerprint) throw new Error('Cet événement possède déjà une clôture différente.');
  return { ...await verifyClosureEntries(client, tables, closure), replayed: true };
}

/**
 * The caller must validate the server snapshot and the accounting season.
 */
export async function commitClosure(
  client: DynamoDBDocumentClient,
  tables: ClosureTables,
  input: ClosureRequest,
  now: Date,
): Promise<ClosureResult> {
  if (!input.eventId.trim() || !input.productUpdatedAt.trim()
    || !Number.isFinite(now.getTime())) {
    throw new Error('Demande de clôture invalide.');
  }
  const entries = physicalDepositEntries(input.reconciliation, input.eventTitle, input.season, input.date, input.productCode);
  const sequence = input.sequence ?? 1;
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Numéro de clôture invalide.');
  const closureId = closureIdForSequence(input.eventId, sequence);
  const fingerprint = stableId('ticketing-close-input', JSON.stringify(input));
  const existing = await getRecord(client, tables.closures, closureId);
  if (existing) return replay(client, tables, existing, fingerprint);

  const createdAt = now.toISOString();
  const entryIds = entries.map(entry => stableId('ticketing-entry', `${closureId}:${entry.transaction_id}`));
  const report = {
    id: closureId,
    eventId: input.eventId,
    eventTitle: input.eventTitle.trim(),
    season: input.season,
    date: input.date,
    productUpdatedAt: input.productUpdatedAt,
    unpaidReservations: input.unpaidReservations,
    reconciliation: input.reconciliation,
    entryIds,
    fingerprint,
    createdAt,
    updatedAt: createdAt,
    __typename: 'TicketingClosure',
    sequence,
    ...(sequence === 1 ? { latestSequence: 1, reopened: false } : {}),
  };
  try {
    await client.send(new TransactWriteCommand({
      TransactItems: [
        { Put: {
          TableName: tables.closures,
          Item: report,
          ConditionExpression: 'attribute_not_exists(id)',
        } },
        { ConditionCheck: {
          TableName: tables.products,
          Key: { id: input.eventId },
          ConditionExpression: 'updatedAt = :updatedAt',
          ExpressionAttributeValues: { ':updatedAt': input.productUpdatedAt },
        } },
        ...(sequence > 1 ? [{ Update: {
          TableName: tables.closures,
          Key: { id: closureIdForEvent(input.eventId) },
          UpdateExpression: 'SET reopened = :closed, latestSequence = :sequence',
          ConditionExpression: 'reopened = :open AND latestSequence = :previous',
          ExpressionAttributeValues: {
            ':closed': false, ':open': true, ':sequence': sequence, ':previous': sequence - 1,
          },
        } }] : []),
        ...entries.map((entry, index) => ({ Put: {
          TableName: tables.entries,
          Item: {
            ...entry, id: entryIds[index], ticketingClosureId: closureId,
            bank_report: null, createdAt, updatedAt: createdAt, __typename: 'BookEntry',
          },
          ConditionExpression: 'attribute_not_exists(id)',
        } })),
      ],
    }));
    return { closureId, entryIds, replayed: false };
  } catch (error) {
    const saved = await getRecord(client, tables.closures, closureId);
    if (saved) return replay(client, tables, saved, fingerprint);
    throw error;
  }
}
