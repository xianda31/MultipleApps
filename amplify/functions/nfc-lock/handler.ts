import { createHash, randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import type { AmplifyGraphQlResolverEvent } from 'aws-lambda';
import type { Schema } from '../../data/resource';

const LEASE_MS = 45_000;
const PRIORITY_MS = 30_000;
const KEY = { id: 'shared-nfc' };
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('acquire'), kind: z.enum(['checkin', 'workspace']), label: z.string().max(120) }),
  z.object({ action: z.literal('renew'), token: z.string().uuid() }),
  z.object({ action: z.literal('release'), token: z.string().uuid() }),
]);
const collectorSchema = z.object({
  token: z.string().uuid(), sessionId: z.string().min(1),
  generation: z.number().int().positive(),
  status: z.enum(['active', 'paused', 'stopped']), tournament: z.string().max(120), message: z.string().max(1000),
});
const verdictSchema = z.object({
  token: z.string().uuid(), sessionId: z.string().min(1), scanId: z.string().min(1),
  result: z.enum(['accepted', 'refused', 'read']), message: z.string().max(1000),
});

export const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export function lockTable(): string {
  const table = process.env['NFC_LOCK_TABLE'];
  if (!table) throw new Error('Configuration du verrou NFC absente.');
  return table;
}

export function lockCondition(token: string, owner: string, kind?: 'checkin' | 'workspace') {
  return {
    TableName: lockTable(), Key: KEY,
    ConditionExpression: '#token = :token AND #owner = :owner AND expiresAt > :now'
      + (kind ? ' AND #kind = :kind' : ''),
    ExpressionAttributeNames: { '#token': 'token', '#owner': 'owner', ...(kind ? { '#kind': 'kind' } : {}) },
    ExpressionAttributeValues: { ':token': token, ':owner': owner, ':now': Date.now(), ...(kind ? { ':kind': kind } : {}) },
  };
}

function isConditionalFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

export async function controlLock(input: unknown, owner: string): Promise<object> {
  const request = inputSchema.parse(input);
  const table = lockTable();
  const now = Date.now();
  if (request.action === 'status') {
    const { Item } = await client.send(new GetCommand({ TableName: table, Key: KEY, ConsistentRead: true }));
    return Item && typeof Item['expiresAt'] === 'number' && Item['expiresAt'] > now
      ? { occupied: true, kind: Item['kind'], label: Item['label'], expiresAt: Item['expiresAt'] }
      : { occupied: false };
  }
  if (request.action === 'acquire') {
    const token = randomUUID();
    try {
      await client.send(new UpdateCommand({
        TableName: table, Key: KEY,
        UpdateExpression: 'SET #owner = :owner, #token = :token, #kind = :kind, #label = :label, expiresAt = :expires REMOVE priorityUntil',
        ConditionExpression: '(attribute_not_exists(expiresAt) OR expiresAt <= :now)'
          + (request.kind === 'workspace' ? ' AND (attribute_not_exists(priorityUntil) OR priorityUntil <= :now)' : ''),
        ExpressionAttributeNames: { '#owner': 'owner', '#token': 'token', '#kind': 'kind', '#label': 'label' },
        ExpressionAttributeValues: { ':owner': owner, ':token': token, ':kind': request.kind,
          ':label': request.label, ':now': now, ':expires': now + LEASE_MS },
      }));
      return { acquired: true, token, expiresAt: now + LEASE_MS };
    } catch (error) {
      if (!isConditionalFailure(error)) throw error;
      if (request.kind === 'checkin') {
        try {
          await client.send(new UpdateCommand({
            TableName: table, Key: KEY,
            UpdateExpression: 'SET priorityUntil = :priority',
            ConditionExpression: '#kind = :workspace AND expiresAt > :now',
            ExpressionAttributeNames: { '#kind': 'kind' },
            ExpressionAttributeValues: { ':workspace': 'workspace', ':now': now, ':priority': now + PRIORITY_MS },
          }));
        } catch (priorityError) {
          if (!isConditionalFailure(priorityError)) throw priorityError;
        }
      }
      return { acquired: false, ...(await controlLock({ action: 'status' }, owner)) };
    }
  }
  const condition = lockCondition(request.token, owner);
  try {
    await client.send(new UpdateCommand({
      ...condition,
      UpdateExpression: request.action === 'renew'
        ? 'SET expiresAt = :expires' : 'REMOVE #owner, #token, #kind, #label, expiresAt',
      ExpressionAttributeNames: { ...condition.ExpressionAttributeNames,
        ...(request.action === 'release' ? { '#kind': 'kind', '#label': 'label' } : {}) },
      ExpressionAttributeValues: { ...condition.ExpressionAttributeValues,
        ...(request.action === 'renew' ? { ':expires': now + LEASE_MS } : {}) },
    }));
    return request.action === 'renew' ? { renewed: true, expiresAt: now + LEASE_MS } : { released: true };
  } catch (error) {
    if (!isConditionalFailure(error)) throw error;
    throw new Error('Le verrou NFC a expiré ou appartient à un autre poste.');
  }
}

function modelTable(model: 'NfcReaderSession' | 'NfcScan'): string {
  const table = process.env[`${model}_TABLE`];
  if (!table) throw new Error(`Configuration absente : ${model}.`);
  return table;
}

export async function publishCollector(input: unknown, owner: string) {
  const request = collectorSchema.parse(input);
  const table = modelTable('NfcReaderSession');
  const leaseKey = createHash('sha256').update(request.token).digest('hex');
  await client.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: lockCondition(request.token, owner) },
    { Update: {
      TableName: table, Key: { id: request.sessionId },
      UpdateExpression: 'SET collectorStatus = :status, collectorTournament = :tournament, collectorMessage = :message, collectorUpdatedAt = :now, updatedAt = :updated, collectorLeaseKey = :lease, collectorGeneration = :generation ADD collectorSequence :one',
      ConditionExpression: 'attribute_exists(id) AND (attribute_not_exists(collectorLeaseKey) OR collectorLeaseKey <> :lease OR collectorGeneration < :generation)',
      ExpressionAttributeValues: { ':status': request.status, ':tournament': request.tournament, ':message': request.message,
        ':now': Math.floor(Date.now() / 1000), ':updated': new Date().toISOString(), ':one': 1,
        ':lease': leaseKey, ':generation': request.generation },
    } },
  ] }));
  const { Item } = await client.send(new GetCommand({ TableName: table, Key: { id: request.sessionId }, ConsistentRead: true }));
  if (!Item) throw new Error('Session de tablette introuvable.');
  return Item;
}

export async function publishVerdict(input: unknown, owner: string) {
  const request = verdictSchema.parse(input);
  const table = modelTable('NfcScan');
  await client.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: lockCondition(request.token, owner, request.result === 'read' ? 'workspace' : 'checkin') },
    { Update: {
      TableName: table, Key: { id: request.scanId },
      UpdateExpression: 'SET #result = :result, #message = :message, updatedAt = :updated',
      ConditionExpression: '#result = :pending AND sessionId = :session',
      ExpressionAttributeNames: { '#result': 'result', '#message': 'message' },
      ExpressionAttributeValues: { ':result': request.result, ':message': request.message,
        ':pending': 'pending', ':session': request.sessionId, ':updated': new Date().toISOString() },
    } },
  ] }));
  const { Item } = await client.send(new GetCommand({ TableName: table, Key: { id: request.scanId }, ConsistentRead: true }));
  if (!Item) throw new Error('Lecture NFC introuvable.');
  return Item;
}

type NfcEvent = AmplifyGraphQlResolverEvent<Parameters<Schema['controlNfcLock']['functionHandler']>[0]['arguments']>;

export const handler = async (event: NfcEvent) => {
  if (!event.identity || !('sub' in event.identity)) throw new Error('Authentification requise.');
  const input: unknown = typeof event.arguments.input === 'string'
    ? JSON.parse(event.arguments.input) : event.arguments.input;
  switch (event.fieldName) {
    case 'controlNfcLock': return JSON.stringify(await controlLock(input, event.identity.sub));
    case 'publishNfcCollector': return publishCollector(input, event.identity.sub);
    case 'publishNfcVerdict': return publishVerdict(input, event.identity.sub);
    default: throw new Error('Opération NFC inconnue.');
  }
};
