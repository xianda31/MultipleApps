import { createHash, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { Schema } from '../../data/resource';
import { MEMBER_USAGE_TIMEOUT_MS, memberUsageDate } from '../../../projects/common/member-usage';

export const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));

function table(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Configuration de fréquentation absente : ${name}.`);
  return value;
}

function usageTtl(now: Date): number {
  const expiresAt = new Date(now);
  expiresAt.setUTCMonth(expiresAt.getUTCMonth() + 13);
  return Math.floor(expiresAt.getTime() / 1000);
}

export async function recordPageView(page: string, now = new Date()): Promise<void> {
  if (page.length > 200 || !/^(?:\/autres|\/(?:front|back)(?:\/(?:[a-zA-Z0-9_-]+|:param))*)$/.test(page)) {
    throw new Error('Une route de page normalisée est requise.');
  }
  const timestamp = now.toISOString();
  await client.send(new UpdateCommand({
    TableName: table('PAGE_DAILY_TABLE'),
    Key: { page, date: memberUsageDate(now) },
    UpdateExpression: 'SET createdAt = if_not_exists(createdAt, :now), updatedAt = :now, #ttl = :ttl ADD #views :one',
    ExpressionAttributeNames: { '#ttl': 'ttl', '#views': 'views' },
    ExpressionAttributeValues: { ':now': timestamp, ':ttl': usageTtl(now), ':one': 1 },
  }));
}

export async function recordMemberActivity(
  memberId: string, email: string, now = new Date(), anonymousSessionToken?: string,
): Promise<void> {
  validateAnonymousToken(anonymousSessionToken);
  const { Item: member } = await client.send(new GetCommand({
    TableName: table('MEMBER_TABLE'), Key: { id: memberId }, ConsistentRead: true,
    ProjectionExpression: 'email, lifecycleStatus',
  }));
  if (!member || typeof member['email'] !== 'string'
    || member['email'].trim().toLowerCase() !== email.trim().toLowerCase()
    || member['lifecycleStatus'] !== 'ACTIVE') {
    throw new Error('Le compte connecté ne correspond pas à un membre actif.');
  }
  await recordActivity(memberId, { memberId, date: memberUsageDate(now) }, table('DAILY_TABLE'), now, anonymousSessionToken);
}

export async function recordAnonymousActivity(
  identity: { cognitoIdentityId?: string | null; cognitoIdentityAuthType?: string | null } | null,
  now = new Date(),
  anonymousSessionToken?: string,
): Promise<void> {
  validateAnonymousToken(anonymousSessionToken);
  if (!identity?.cognitoIdentityId || identity.cognitoIdentityAuthType !== 'unauthenticated') {
    throw new Error('Une identité de navigateur anonyme est requise.');
  }
  const anonymousId = createHash('sha256').update(identity.cognitoIdentityId).digest('hex');
  await recordActivity(`anonymous:${anonymousId}`, { date: memberUsageDate(now) }, table('ANONYMOUS_DAILY_TABLE'), now, anonymousSessionToken);
}

function validateAnonymousToken(token?: string): void {
  if (token !== undefined && !/^[a-f0-9]{64}$/.test(token)) {
    throw new Error('Jeton de consultation anonyme invalide.');
  }
}

function linkKey(token: string): string {
  return `link:${createHash('sha256').update(token).digest('hex')}`;
}

async function readState(actorId: string): Promise<Record<string, unknown> | undefined> {
  const { Item } = await client.send(new GetCommand({
    TableName: table('STATE_TABLE'), Key: { memberId: actorId }, ConsistentRead: true,
  }));
  return Item;
}

function lastActivity(state?: Record<string, unknown>): number {
  if (!state) return NaN;
  if (typeof state['lastSeenAt'] !== 'string' || !Number.isFinite(Date.parse(state['lastSeenAt']))
    || typeof state['version'] !== 'string') {
    throw new Error('État de fréquentation invalide.');
  }
  return Date.parse(state['lastSeenAt']);
}

async function anonymousConsultation(token: string, now: Date) {
  const link = await readState(linkKey(token));
  if (!link) return undefined;
  const actorId = link['anonymousActorId'];
  if (typeof actorId !== 'string' || !actorId.startsWith('anonymous:')
    || typeof link['consultationId'] !== 'string' || typeof link['ttl'] !== 'number') {
    throw new Error('Liaison de consultation anonyme invalide.');
  }
  if (link['ttl'] <= now.getTime() / 1000) return undefined;
  const state = await readState(actorId);
  const lastSeen = lastActivity(state);
  if (!state || state['claimedMemberId'] || state['consultationId'] !== link['consultationId']
    || now.getTime() - lastSeen >= MEMBER_USAGE_TIMEOUT_MS) return undefined;
  const date = state['consultationDate'];
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Date de consultation anonyme invalide.');
  }
  return { actorId, state, date };
}

function putState(actorId: string, item: Record<string, unknown>, state?: Record<string, unknown>) {
  return { Put: {
    TableName: table('STATE_TABLE'),
    Item: { ...item, memberId: actorId },
    ConditionExpression: state ? '#version = :previous' : 'attribute_not_exists(memberId)',
    ...(state ? {
      ExpressionAttributeNames: { '#version': 'version' },
      ExpressionAttributeValues: { ':previous': state['version'] },
    } : {}),
  } };
}

function updateDay(dailyTable: string, key: { date: string; memberId?: string }, increment: number, timestamp: string, ttl: number) {
  return { Update: {
    TableName: dailyTable, Key: key,
    UpdateExpression: 'SET createdAt = if_not_exists(createdAt, :now), updatedAt = :now, #ttl = :ttl ADD consultations :increment',
    ExpressionAttributeNames: { '#ttl': 'ttl' },
    ExpressionAttributeValues: { ':now': timestamp, ':ttl': ttl, ':increment': increment },
  } };
}

async function recordActivity(
  actorId: string, dailyKey: { date: string; memberId?: string }, dailyTable: string, now: Date, anonymousSessionToken?: string,
): Promise<void> {
  const timestamp = now.toISOString();
  const ttl = usageTtl(now);
  for (let attempt = 0; attempt < 4; attempt++) {
    const state = await readState(actorId);
    const lastSeen = lastActivity(state);
    const increment = !state || now.getTime() - lastSeen >= MEMBER_USAGE_TIMEOUT_MS ? 1 : 0;
    const claim = dailyKey.memberId && anonymousSessionToken
      ? await anonymousConsultation(anonymousSessionToken, now) : undefined;
    const consultationDate = increment ? claim?.date ?? dailyKey.date : state?.['consultationDate'];
    const consultationId = increment ? randomUUID() : state?.['consultationId'];
    const stateItem = {
      lastSeenAt: Number.isFinite(lastSeen) && lastSeen > now.getTime() ? new Date(lastSeen).toISOString() : timestamp,
      version: randomUUID(), ttl: Math.floor(now.getTime() / 1000) + 86400,
      ...(typeof consultationDate === 'string' && typeof consultationId === 'string'
        ? { consultationDate, consultationId } : {}),
      ...(!increment && typeof state?.['claimedMemberId'] === 'string'
        ? { claimedMemberId: state['claimedMemberId'] } : {}),
    };
    const attributedKey = increment && claim ? { ...dailyKey, date: claim.date } : dailyKey;
    const items: NonNullable<TransactWriteCommandInput['TransactItems']> = [
      putState(actorId, stateItem, state),
      updateDay(dailyTable, attributedKey, increment, timestamp, ttl),
    ];
    if (claim) {
      if (attributedKey.date !== dailyKey.date) items.push(updateDay(dailyTable, dailyKey, 0, timestamp, ttl));
      items.push(
        putState(claim.actorId, { ...claim.state, claimedMemberId: dailyKey.memberId, version: randomUUID() }, claim.state),
        { Update: {
          TableName: table('ANONYMOUS_DAILY_TABLE'), Key: { date: claim.date },
          UpdateExpression: 'SET updatedAt = :now ADD consultations :increment',
          ConditionExpression: 'consultations >= :one',
          ExpressionAttributeValues: { ':now': timestamp, ':increment': -1, ':one': 1 },
        } },
      );
    } else if (!dailyKey.memberId && anonymousSessionToken && typeof consultationId === 'string') {
      items.push({ Put: {
        TableName: table('STATE_TABLE'),
        Item: {
          memberId: linkKey(anonymousSessionToken), anonymousActorId: actorId, consultationId,
          ttl: stateItem.ttl,
        },
        ConditionExpression: 'attribute_not_exists(memberId) OR anonymousActorId = :actor',
        ExpressionAttributeValues: { ':actor': actorId },
      } });
    }
    try {
      await client.send(new TransactWriteCommand({
        TransactItems: items,
      }));
      return;
    } catch (error) {
      const conflict = error instanceof Error && error.name === 'TransactionCanceledException'
        && 'CancellationReasons' in error && Array.isArray(error.CancellationReasons)
        && error.CancellationReasons.some(reason =>
          reason?.Code === 'ConditionalCheckFailed' || reason?.Code === 'TransactionConflict');
      if (!conflict || attempt === 3) throw error;
      await setTimeout(20 * 2 ** attempt + Math.floor(Math.random() * 20));
    }
  }
}

type UsageEvent = Pick<Parameters<Schema['recordMemberActivity']['functionHandler']>[0], 'arguments' | 'identity'>
  | Pick<Parameters<Schema['recordPageView']['functionHandler']>[0], 'arguments' | 'identity'>
  | (Pick<Parameters<Schema['recordAnonymousActivity']['functionHandler']>[0], 'identity'> & {
    arguments?: { anonymousSessionToken?: string | null } | null;
  });

export const handler = async (event: UsageEvent): Promise<boolean> => {
  try {
    const identity = event.identity;
    const args = event.arguments ?? {};
    if ('page' in args) {
      const guest = identity && 'cognitoIdentityId' in identity
        && identity.cognitoIdentityId && identity.cognitoIdentityAuthType === 'unauthenticated';
      const connected = identity && 'claims' in identity && 'sub' in identity && identity.sub;
      if (!guest && !connected) throw new Error('Une identité de navigateur est requise.');
      if (typeof args.page !== 'string') throw new Error('Une route de page normalisée est requise.');
      await recordPageView(args.page);
      return true;
    }
    if (!('memberId' in args)) {
      if (!identity || !('cognitoIdentityId' in identity)) {
        throw new Error('Une identité de navigateur anonyme est requise.');
      }
      await recordAnonymousActivity(identity, new Date(), args.anonymousSessionToken ?? undefined);
      return true;
    }
    if (!identity || !('claims' in identity) || !('sub' in identity)
      || typeof identity.claims['email'] !== 'string'
      || ![true, 'true'].includes(identity.claims['email_verified'])) {
      throw new Error('Un compte connecté avec une adresse vérifiée est requis.');
    }
    if (typeof args.memberId !== 'string' || !args.memberId) {
      throw new Error('Une référence de membre valide est requise.');
    }
    await recordMemberActivity(args.memberId, identity.claims['email'], new Date(), args.anonymousSessionToken ?? undefined);
    return true;
  } catch (error) {
    console.error('[MemberUsage]', error instanceof Error ? error.name : 'UnknownError');
    throw error;
  }
};
