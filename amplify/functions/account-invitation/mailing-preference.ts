import { ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { db, memberTable, normalizeEmail } from './shared';

export async function enableMemberMailing(id: string, email: string, activeOnly = false): Promise<void> {
  await db.send(new UpdateCommand({
    TableName: memberTable(),
    Key: { id },
    UpdateExpression: 'SET accept_mailing = :enabled',
    ConditionExpression: activeOnly ? 'email = :email AND lifecycleStatus = :active' : 'email = :email',
    ExpressionAttributeValues: {
      ':enabled': true, ':email': email, ...(activeOnly ? { ':active': 'ACTIVE' } : {}),
    },
  }));
}

export async function enableMailingForEmail(email: string): Promise<void> {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new Error('Missing account email');
  const matches: { id: string; email: string }[] = [];
  let next: Record<string, unknown> | undefined;
  do {
    const page = await db.send(new ScanCommand({
      TableName: memberTable(),
      ProjectionExpression: 'id, email',
      ConsistentRead: true,
      ExclusiveStartKey: next,
    }));
    for (const item of page.Items ?? []) {
      if (typeof item['id'] === 'string' && typeof item['email'] === 'string'
          && normalizeEmail(item['email']) === normalized) {
        matches.push({ id: item['id'], email: item['email'] });
      }
    }
    next = page.LastEvaluatedKey;
  } while (next);
  if (matches.length === 0) {
    console.warn('[account-mailing] No member matches the confirmed account');
    return;
  }
  if (matches.length > 1) {
    throw new Error(`Expected one member for the confirmed account; found ${matches.length}`);
  }
  await enableMemberMailing(matches[0].id, matches[0].email);
}
