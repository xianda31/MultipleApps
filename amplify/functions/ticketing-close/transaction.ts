import { createHash } from 'node:crypto';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ClosureReconciliation, physicalDepositEntries } from './reconciliation';

export interface ClosureTables {
  closures: string;
  entries: string;
  products: string;
}

export interface ClosureRequest {
  eventId: string;
  eventTitle: string;
  season: string;
  date: string;
  productUpdatedAt: string;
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

async function getRecord(client: DynamoDBDocumentClient, table: string, id: string): Promise<Record<string, unknown> | undefined> {
  return (await client.send(new GetCommand({ TableName: table, Key: { id }, ConsistentRead: true }))).Item;
}

async function replay(
  client: DynamoDBDocumentClient, tables: ClosureTables, closure: Record<string, unknown>, fingerprint: string,
): Promise<ClosureResult> {
  if (closure['fingerprint'] !== fingerprint) throw new Error('Cet événement possède déjà une clôture différente.');
  if (typeof closure['id'] !== 'string' || !Array.isArray(closure['entryIds'])
    || !closure['entryIds'].every(id => typeof id === 'string')) {
    throw new Error('Fiche de clôture invalide.');
  }
  const entryIds: string[] = closure['entryIds'];
  const entries = await Promise.all(entryIds.map(id => getRecord(client, tables.entries, id)));
  if (entries.some(entry => !entry || entry['ticketingClosureId'] !== closure['id'])) {
    throw new Error('Écritures de clôture incomplètes. Contactez un responsable.');
  }
  return { closureId: closure['id'], entryIds, replayed: true };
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
  const entries = physicalDepositEntries(input.reconciliation, input.eventTitle, input.season, input.date);
  const closureId = closureIdForEvent(input.eventId);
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
