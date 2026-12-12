import {
  AdminAddUserToGroupCommand, AdminCreateUserCommand, AdminSetUserPasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { enableMemberMailing } from './mailing-preference';
import {
  bodyOf, cognito, db, findAccounts, getMember, invitationTable, memberKey, newToken,
  memberTable, normalizeEmail, rateLimit, response, tokenHash, tokenKey, userPool, type Invitation,
} from './shared';

interface Event {
  rawPath?: string;
  body?: string | null;
  requestContext?: { http?: { sourceIp?: string } };
}

const invalidMessage = 'Ce lien est invalide, expiré ou déjà utilisé. Demandez une nouvelle invitation au club.';
const passwordPattern = /^(?!\s+)(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])(?=.*[\^$*.[\]{}()?"!@#%&/\\,><': ;| _~`=+-]).{8,256}(?<!\s)$/;

async function loadInvitation(hash: string): Promise<{ invitation: Invitation; name: string; memberEmail: string } | null> {
  const result = await db.send(new GetCommand({
    TableName: invitationTable(), Key: { pk: tokenKey(hash) }, ConsistentRead: true,
  }));
  const invitation = result.Item as Invitation | undefined;
  if (!invitation || invitation.status !== 'pending' || invitation.expiresAt <= Math.floor(Date.now() / 1000)) return null;
  const current = await db.send(new GetCommand({
    TableName: invitationTable(), Key: { pk: memberKey(invitation.memberId) }, ConsistentRead: true,
  }));
  const pointer = current.Item as Invitation | undefined;
  if (!pointer || pointer.hash !== hash || pointer.status !== 'pending') return null;
  const member = await getMember(invitation.memberId);
  if (!member || member.lifecycleStatus !== 'ACTIVE' || normalizeEmail(member.email) !== invitation.email) return null;
  return { invitation, name: [member.firstname, member.lastname].filter(Boolean).join(' '), memberEmail: member.email };
}

async function complete(invitation: Invitation, memberEmail: string, password: string) {
  if (!passwordPattern.test(password)) {
    return response(400, { error: 'Le mot de passe doit comporter au moins 8 caractères, une majuscule, une minuscule, un chiffre et un caractère spécial.' });
  }
  if ((await findAccounts(invitation.email)).length) {
    return response(409, { error: 'Un compte existe déjà. Essayez de vous connecter ou contactez le club.' });
  }
  const now = Math.floor(Date.now() / 1000);
  try {
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Update: {
        TableName: invitationTable(), Key: { pk: memberKey(invitation.memberId) },
        UpdateExpression: 'SET #status = :processing, processingAt = :now',
        ConditionExpression: '#status = :pending AND #hash = :hash AND expiresAt > :now',
        ExpressionAttributeNames: { '#status': 'status', '#hash': 'hash' },
        ExpressionAttributeValues: { ':processing': 'processing', ':pending': 'pending', ':hash': invitation.hash, ':now': now },
      } },
      { Update: {
        TableName: invitationTable(), Key: { pk: tokenKey(invitation.hash) },
        UpdateExpression: 'SET #status = :processing, processingAt = :now',
        ConditionExpression: '#status = :pending AND expiresAt > :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':processing': 'processing', ':pending': 'pending', ':now': now },
      } },
      { ConditionCheck: {
        TableName: memberTable(), Key: { id: invitation.memberId },
        ConditionExpression: 'lifecycleStatus = :active AND email = :email',
        ExpressionAttributeValues: { ':active': 'ACTIVE', ':email': memberEmail },
      } },
    ] }));
  } catch (error) {
    if (error instanceof Error && error.name === 'TransactionCanceledException') return response(409, { error: invalidMessage });
    throw error;
  }

  let success = false;
  try {
    const member = await getMember(invitation.memberId);
    if (!member || member.lifecycleStatus !== 'ACTIVE' || normalizeEmail(member.email) !== invitation.email) {
      throw new Error('Member changed during account creation');
    }
    const created = await cognito.send(new AdminCreateUserCommand({
      UserPoolId: userPool(), Username: invitation.email, MessageAction: 'SUPPRESS',
      TemporaryPassword: `Aa1!${newToken()}`,
      UserAttributes: [{ Name: 'email', Value: invitation.email }, { Name: 'email_verified', Value: 'true' }],
      ForceAliasCreation: false,
    }));
    if (!created.User?.Username) throw new Error('Cognito returned no username');
    const username = created.User.Username;
    await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: userPool(), Username: username, GroupName: 'Membre' }));
    await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: userPool(), Username: username, Password: password, Permanent: true }));
    await enableMemberMailing(invitation.memberId, member.email, true);
    success = true;
  } catch (error) {
    console.error('[account-invitation] Account creation failed', {
      memberId: invitation.memberId, errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }
  try {
    await db.send(new TransactWriteCommand({
      TransactItems: [memberKey(invitation.memberId), tokenKey(invitation.hash)].map(pk => ({
        Update: {
          TableName: invitationTable(), Key: { pk },
          UpdateExpression: 'SET #status = :status',
          ConditionExpression: '#status = :processing AND #hash = :hash',
          ExpressionAttributeNames: { '#status': 'status', '#hash': 'hash' },
          ExpressionAttributeValues: { ':status': success ? 'used' : 'failed', ':processing': 'processing', ':hash': invitation.hash },
        },
      })),
    }));
  } catch (error) {
    console.error('[account-invitation] Could not record completion', { memberId: invitation.memberId, error });
  }
  return success
    ? response(200, { created: true, email: invitation.email })
    : response(500, { error: 'La création n’a pas pu être terminée. Essayez de vous connecter ou contactez le club avant de recommencer.' });
}

export async function handler(event: Event) {
  try {
    const ip = event.requestContext?.http?.sourceIp;
    if (!ip || !await rateLimit(`ip:${ip}`, 60, 900)) return response(429, { error: 'Trop de tentatives. Réessayez plus tard.' });
    const body = bodyOf(event);
    const token = body['token'];
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return response(400, { error: invalidMessage });
    const hash = tokenHash(token);
    if (!await rateLimit(`token:${hash}`, 20, 900)) return response(429, { error: 'Trop de tentatives. Réessayez plus tard.' });
    const loaded = await loadInvitation(hash);
    if (!loaded) return response(400, { error: invalidMessage });
    if (event.rawPath?.endsWith('/inspect')) {
      return response(200, { name: loaded.name, email: loaded.invitation.email, expiresAt: loaded.invitation.expiresAt });
    }
    if (event.rawPath?.endsWith('/complete')) {
      const password = body['password'];
      if (typeof password !== 'string') return response(400, { error: 'Mot de passe invalide.' });
      return await complete(loaded.invitation, loaded.memberEmail, password);
    }
    return response(404, { error: 'Opération inconnue.' });
  } catch (error) {
    console.error('[account-invitation] Public operation failed', error);
    return response(500, { error: 'Service momentanément indisponible. Réessayez ou contactez le club.' });
  }
}
