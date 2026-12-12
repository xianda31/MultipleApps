import { createHash, randomBytes } from 'node:crypto';
import { CognitoIdentityProviderClient, ListUsersCommand, type UserType } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
export const cognito = new CognitoIdentityProviderClient({});
export const invitationTable = () => requiredEnv('INVITATION_TABLE');
export const memberTable = () => requiredEnv('MEMBER_TABLE');
export const userPool = () => requiredEnv('USER_POOL_ID');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const memberKey = (id: string) => `member#${id}`;
export const tokenKey = (hash: string) => `token#${hash}`;

export interface MemberRecord {
  id: string;
  email: string;
  firstname?: string;
  lastname?: string;
  lifecycleStatus: string;
}

export interface Invitation {
  pk: string;
  memberId: string;
  email: string;
  hash: string;
  status: 'pending' | 'processing' | 'used' | 'failed' | 'revoked';
  expiresAt: number;
  sentAt: number;
  processingAt?: number;
  ttl: number;
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing configuration: ${name}`);
  return value;
}

export function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !email.includes('?');
}

export async function getMember(id: string): Promise<MemberRecord | undefined> {
  const result = await db.send(new GetCommand({
    TableName: memberTable(), Key: { id }, ConsistentRead: true,
  }));
  return result.Item as MemberRecord | undefined;
}

export async function findAccounts(email: string): Promise<UserType[]> {
  const matches: UserType[] = [];
  let next: string | undefined;
  do {
    const result = await cognito.send(new ListUsersCommand({
      UserPoolId: userPool(), Limit: 60, PaginationToken: next,
    }));
    matches.push(...(result.Users ?? []).filter(user =>
      normalizeEmail(user.Attributes?.find(attribute => attribute.Name === 'email')?.Value) === email));
    next = result.PaginationToken;
  } while (next);
  return matches;
}

export function response(statusCode: number, body: object) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    body: JSON.stringify(body),
  };
}

export function bodyOf(event: { body?: string | null }): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(event.body ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function rateLimit(key: string, limit: number, seconds: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(now / seconds);
  try {
    await db.send(new UpdateCommand({
      TableName: invitationTable(),
      Key: { pk: `rate#${tokenHash(key)}#${bucket}` },
      UpdateExpression: 'SET #ttl = :ttl ADD attempts :one',
      ConditionExpression: 'attribute_not_exists(attempts) OR attempts < :limit',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':ttl': (bucket + 2) * seconds, ':one': 1, ':limit': limit },
    }));
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
    throw error;
  }
}
