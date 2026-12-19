import {
  AdminDeleteUserCommand, AdminListGroupsForUserCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { beginEmailChange } from './email-change';
import { BatchGetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  bodyOf, cognito, db, findAccounts, getMember, invitationTable, memberKey,
  newToken, normalizeEmail, rateLimit, requiredEnv, response, tokenHash, tokenKey,
  userPool, validEmail, type Invitation,
} from './shared';

export const ses = new SESClient({});
const lifetime = 7 * 24 * 60 * 60;

interface Event {
  rawPath?: string;
  body?: string | null;
  headers?: Record<string, string | undefined>;
  requestContext?: { authorizer?: { jwt?: { claims?: Record<string, unknown> } } };
}

function isAdmin(claims: Record<string, unknown> | undefined): boolean {
  const raw = claims?.['cognito:groups'];
  const groups = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.replace(/[\[\]"]/g, '').split(/[,\s]+/) : [];
  return groups.some(group => group === 'Administrateur' || group === 'Systeme');
}

function displayStatus(item: Invitation, now: number): string {
  if (item.status === 'processing' && item.processingAt && item.processingAt <= now - 120) return 'failed';
  return item.status === 'pending' && item.expiresAt <= now ? 'expired' : item.status;
}

async function statuses(ids: unknown) {
  if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !id || id.length > 128)) {
    return response(400, { error: 'Liste d’adhérents invalide.' });
  }
  const keys = [...new Set(ids as string[])].map(id => ({ pk: memberKey(id) }));
  if (!keys.length) return response(200, { statuses: [] });
  const table = invitationTable();
  const items: Invitation[] = [];
  let remaining = keys;
  let attempts = 0;
  do {
    const result = await db.send(new BatchGetCommand({
      RequestItems: { [table]: { Keys: remaining, ConsistentRead: true } },
    }));
    items.push(...(result.Responses?.[table] ?? []) as Invitation[]);
    remaining = (result.UnprocessedKeys?.[table]?.Keys ?? []) as typeof keys;
    if (remaining.length && ++attempts >= 5) throw new Error('Unable to load invitation statuses');
    if (remaining.length) await new Promise(resolve => setTimeout(resolve, 100));
  } while (remaining.length);
  const now = Math.floor(Date.now() / 1000);
  return response(200, {
    statuses: items.map(item => ({
      memberId: item.memberId, status: displayStatus(item, now), expiresAt: item.expiresAt, sentAt: item.sentAt,
    })),
  });
}

async function sendInvitation(id: string, event: Event) {
  const origin = requiredEnv('PUBLIC_BASE_URL').replace(/\/$/, '');
  const parsedOrigin = new URL(origin);
  const isLocalhost = parsedOrigin.protocol === 'http:'
    && (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1');
  if ((!isLocalhost && parsedOrigin.protocol !== 'https:') || parsedOrigin.origin !== origin) {
    throw new Error('PUBLIC_BASE_URL must be an HTTPS origin or a local HTTP origin, without a path');
  }
  if (event.headers?.origin !== origin) {
    return response(403, { error: 'L’adresse du site ne correspond pas à cet environnement. Contactez le support.' });
  }
  const member = await getMember(id);
  const email = normalizeEmail(member?.email);
  if (!member || member.lifecycleStatus !== 'ACTIVE' || !validEmail(email)) {
    return response(400, { error: 'Cet adhérent actif doit avoir une adresse e-mail valide.' });
  }
  if ((await findAccounts(email)).length) {
    return response(409, { error: 'Un compte existe déjà pour cette adresse. Actualisez la liste.' });
  }
  const now = Math.floor(Date.now() / 1000);
  const token = newToken();
  const hash = tokenHash(token);
  const invitation: Invitation = {
    pk: memberKey(id), memberId: id, email, hash, status: 'pending',
    sentAt: now, expiresAt: now + lifetime, ttl: now + lifetime + 30 * 86400,
  };
  try {
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Put: {
        TableName: invitationTable(), Item: invitation,
        ConditionExpression: 'attribute_not_exists(pk) OR ((#status <> :processing OR processingAt < :stale) AND (attribute_not_exists(sentAt) OR sentAt < :cooldown))',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':processing': 'processing', ':cooldown': now - 60, ':stale': now - 120 },
      } },
      { Put: { TableName: invitationTable(), Item: { ...invitation, pk: tokenKey(hash) }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  } catch (error) {
    if (error instanceof Error && error.name === 'TransactionCanceledException') {
      return response(409, { error: 'Une invitation est en cours de traitement ou vient d’être envoyée. Patientez avant de réessayer.' });
    }
    throw error;
  }
  const link = `${origin}/front/creation-compte#${token}`;
  try {
    await ses.send(new SendEmailCommand({
      Source: '"Bridge Club Saint-Orens" <noreply@bridgeclubsaintorens.fr>',
      Destination: { ToAddresses: [email] },
      Message: {
        Subject: { Data: 'Créez votre compte Bridge Club Saint-Orens', Charset: 'UTF-8' },
        Body: { Text: { Charset: 'UTF-8', Data: `Bonjour,\n\nLe Bridge Club Saint-Orens vous invite à créer votre compte.\n\nCliquez sur ce lien pour choisir votre mot de passe :\n${link}\n\nCe lien personnel expire dans 7 jours. Ne le transférez à personne.\n\nSi vous n’attendiez pas cette invitation, ignorez ce message ou contactez le club.` } },
      },
    }));
  } catch (error) {
    try {
      await db.send(new UpdateCommand({
        TableName: invitationTable(), Key: { pk: memberKey(id) },
        UpdateExpression: 'SET #status = :failed',
        ConditionExpression: '#hash = :hash AND #status = :pending',
        ExpressionAttributeNames: { '#status': 'status', '#hash': 'hash' },
        ExpressionAttributeValues: { ':failed': 'failed', ':pending': 'pending', ':hash': hash },
      }));
    } catch (updateError) {
      console.error('[account-invitation] Failed to record delivery error', updateError);
    }
    console.error('[account-invitation] SES delivery failed', error);
    return response(502, { error: 'L’envoi a échoué. Vérifiez la configuration du service de messagerie avant de réessayer.' });
  }
  console.info('[account-invitation] Invitation sent', {
    memberId: id, actor: event.requestContext?.authorizer?.jwt?.claims?.['sub'],
  });
  return response(200, { status: 'pending', expiresAt: invitation.expiresAt });
}

async function deleteAccount(id: string, claims: Record<string, unknown>) {
  const member = await getMember(id);
  const email = normalizeEmail(member?.email);
  if (!member || !validEmail(email)) return response(400, { error: 'Fiche adhérent ou adresse e-mail invalide.' });
  const accounts = await findAccounts(email);
  if (accounts.length !== 1 || !accounts[0].Username) {
    return response(409, { error: 'Impossible d’identifier un compte unique. Vérifiez les droits d’accès.' });
  }
  const username = accounts[0].Username;
  const groups = await cognito.send(new AdminListGroupsForUserCommand({ UserPoolId: userPool(), Username: username }));
  const names = (groups.Groups ?? []).map(group => group.GroupName);
  if (groups.NextToken || names.length !== 1 || names[0] !== 'Membre'
      || username === claims['cognito:username'] || accounts[0].Attributes?.some(a => a.Name === 'sub' && a.Value === claims['sub'])) {
    return response(403, { error: 'Seuls les comptes ayant exclusivement le droit Membre peuvent être supprimés.' });
  }
  try {
    await db.send(new UpdateCommand({
      TableName: invitationTable(), Key: { pk: memberKey(id) },
      UpdateExpression: 'SET #status = :revoked, memberId = :memberId, #ttl = :ttl',
      ConditionExpression: 'attribute_not_exists(#status) OR #status <> :processing OR processingAt < :stale',
      ExpressionAttributeNames: { '#status': 'status', '#ttl': 'ttl' },
      ExpressionAttributeValues: {
        ':revoked': 'revoked', ':processing': 'processing', ':memberId': id,
        ':ttl': Math.floor(Date.now() / 1000) + 30 * 86400, ':stale': Math.floor(Date.now() / 1000) - 120,
      },
    }));
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      return response(409, { error: 'Une création de compte est en cours pour cet adhérent.' });
    }
    throw error;
  }
  await cognito.send(new AdminDeleteUserCommand({ UserPoolId: userPool(), Username: username }));
  console.info('[account-invitation] Member account deleted', { memberId: id, actor: claims['sub'] });
  return response(200, { deleted: true });
}

export async function handler(event: Event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims;
  if (!isAdmin(claims)) return response(403, { error: 'Accès réservé aux administrateurs.' });
  try {
    const body = bodyOf(event);
    const path = event.rawPath ?? '';
    if (path.endsWith('/status')) return await statuses(body['memberIds']);
    const id = body['memberId'];
    if (typeof id !== 'string' || !id || id.length > 128) return response(400, { error: 'Adhérent invalide.' });
    if (path.endsWith('/send')) {
      if (!await rateLimit(`send:${String(claims?.['sub'])}`, 30, 3600)) return response(429, { error: 'Trop de demandes. Réessayez plus tard.' });
      return await sendInvitation(id, event);
    }
    if (path.endsWith('/delete')) return await deleteAccount(id, claims!);
    if (path.endsWith('/change-email')) {
      if (!await rateLimit(`email-change:${String(claims?.['sub'])}`, 1000, 3600)) {
        return response(429, { error: 'Trop de demandes. Réessayez plus tard.' });
      }
      return await beginEmailChange(id, body['currentEmail'], body['newEmail']);
    }
    return response(404, { error: 'Opération inconnue.' });
  } catch (error) {
    console.error('[account-invitation] Admin operation failed', error);
    return response(500, { error: 'Opération impossible. Veuillez réessayer ou contacter le support.' });
  }
}
