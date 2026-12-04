import { createHash, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { Schema } from '../../data/resource';
import { MEMBER_USAGE_TIMEOUT_MS, memberUsageDate } from '../../../projects/common/member-usage';

export const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));

function table(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Configuration de fréquentation absente : ${name}.`);
  return value;
}

export async function recordMemberActivity(memberId: string, email: string, now = new Date()): Promise<void> {
  const { Item: member } = await client.send(new GetCommand({
    TableName: table('MEMBER_TABLE'), Key: { id: memberId }, ConsistentRead: true,
    ProjectionExpression: 'email, lifecycleStatus',
  }));
  if (!member || typeof member['email'] !== 'string'
    || member['email'].trim().toLowerCase() !== email.trim().toLowerCase()
    || member['lifecycleStatus'] !== 'ACTIVE') {
    throw new Error('Le compte connecté ne correspond pas à un membre actif.');
  }
  await recordActivity(memberId, { memberId, date: memberUsageDate(now) }, table('DAILY_TABLE'), now);
}

export async function recordAnonymousActivity(
  identity: { cognitoIdentityId?: string | null; cognitoIdentityAuthType?: string | null } | null,
  now = new Date(),
): Promise<void> {
  if (!identity?.cognitoIdentityId || identity.cognitoIdentityAuthType !== 'unauthenticated') {
    throw new Error('Une identité de navigateur anonyme est requise.');
  }
  const anonymousId = createHash('sha256').update(identity.cognitoIdentityId).digest('hex');
  await recordActivity(`anonymous:${anonymousId}`, { date: memberUsageDate(now) }, table('ANONYMOUS_DAILY_TABLE'), now);
}

async function recordActivity(
  actorId: string, dailyKey: { date: string; memberId?: string }, dailyTable: string, now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  const expiresAt = new Date(now);
  expiresAt.setUTCMonth(expiresAt.getUTCMonth() + 13);
  const ttl = Math.floor(expiresAt.getTime() / 1000);
  for (let attempt = 0; attempt < 4; attempt++) {
    const { Item: state } = await client.send(new GetCommand({
      TableName: table('STATE_TABLE'), Key: { memberId: actorId }, ConsistentRead: true,
    }));
    const lastSeen = state ? Date.parse(state['lastSeenAt']) : NaN;
    if (state && (!Number.isFinite(lastSeen) || typeof state['version'] !== 'string')) {
      throw new Error('État de fréquentation invalide.');
    }
    const increment = !state || now.getTime() - lastSeen >= MEMBER_USAGE_TIMEOUT_MS ? 1 : 0;
    try {
      await client.send(new TransactWriteCommand({
        TransactItems: [
          { Put: {
            TableName: table('STATE_TABLE'),
            Item: {
              memberId: actorId, lastSeenAt: Number.isFinite(lastSeen) && lastSeen > now.getTime()
                ? new Date(lastSeen).toISOString() : timestamp,
              version: randomUUID(), ttl: Math.floor(now.getTime() / 1000) + 86400,
            },
            ConditionExpression: state ? '#version = :previous' : 'attribute_not_exists(memberId)',
            ...(state ? {
              ExpressionAttributeNames: { '#version': 'version' },
              ExpressionAttributeValues: { ':previous': state['version'] },
            } : {}),
          } },
          { Update: {
            TableName: dailyTable, Key: dailyKey,
            UpdateExpression: 'SET createdAt = if_not_exists(createdAt, :now), updatedAt = :now, #ttl = :ttl ADD consultations :increment',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: { ':now': timestamp, ':ttl': ttl, ':increment': increment },
          } },
        ],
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
  | (Pick<Parameters<Schema['recordAnonymousActivity']['functionHandler']>[0], 'identity'> & {
    arguments?: Record<string, never> | null;
  });

export const handler = async (event: UsageEvent): Promise<boolean> => {
  try {
    const identity = event.identity;
    const args = event.arguments ?? {};
    if (!('memberId' in args)) {
      if (!identity || !('cognitoIdentityId' in identity)) {
        throw new Error('Une identité de navigateur anonyme est requise.');
      }
      await recordAnonymousActivity(identity);
      return true;
    }
    if (!identity || !('claims' in identity) || !('sub' in identity)
      || typeof identity.claims['email'] !== 'string'
      || ![true, 'true'].includes(identity.claims['email_verified'])) {
      throw new Error('Un compte connecté avec une adresse vérifiée est requis.');
    }
    await recordMemberActivity(args.memberId, identity.claims['email']);
    return true;
  } catch (error) {
    console.error('[MemberUsage]', error instanceof Error ? error.name : 'UnknownError');
    throw error;
  }
};
