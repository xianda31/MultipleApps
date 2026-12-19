import { AdminGetUserCommand, AdminUpdateUserAttributesCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, GetCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  cognito, db, findAccounts, getMember, invitationTable, memberKey, memberTable, newToken,
  normalizeEmail, response, tokenHash, userPool, validEmail,
} from './shared';

async function withLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const key = `email-change-lock#${id}`;
  const owner = newToken();
  const now = Math.floor(Date.now() / 1000);
  try {
    await db.send(new UpdateCommand({
      TableName: invitationTable(), Key: { pk: key },
      UpdateExpression: 'SET #owner = :owner, expiresAt = :expiresAt, #ttl = :ttl',
      ConditionExpression: 'attribute_not_exists(pk) OR expiresAt < :now',
      ExpressionAttributeNames: { '#owner': 'owner', '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':owner': owner, ':expiresAt': now + 120, ':ttl': now + 300, ':now': now },
    }));
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      throw new Error('Un changement d’adresse est déjà en cours. Réessayez.');
    }
    throw error;
  }
  try {
    return await operation();
  } finally {
    try {
      await db.send(new DeleteCommand({
        TableName: invitationTable(), Key: { pk: key },
        ConditionExpression: '#owner = :owner',
        ExpressionAttributeNames: { '#owner': 'owner' },
        ExpressionAttributeValues: { ':owner': owner },
      }));
    } catch (error) {
      console.error('[email-change] Unable to release lock', { id, error });
    }
  }
}

async function assertUniqueEmail(memberId: string, email: string): Promise<void> {
  let next: Record<string, unknown> | undefined;
  do {
    const page = await db.send(new ScanCommand({
      TableName: memberTable(), ProjectionExpression: 'id, email', ConsistentRead: true, ExclusiveStartKey: next,
    }));
    if ((page.Items ?? []).some(item => item['id'] !== memberId && normalizeEmail(item['email']) === email)) {
      throw new Error('Cette adresse est déjà utilisée par une autre fiche adhérent.');
    }
    next = page.LastEvaluatedKey;
  } while (next);
}

async function updateMemberEmail(memberId: string, oldEmail: string, newEmail: string): Promise<void> {
  await db.send(new TransactWriteCommand({ TransactItems: [
    { Update: {
      TableName: memberTable(), Key: { id: memberId },
      UpdateExpression: 'SET email = :newEmail, updatedAt = :updatedAt',
      ConditionExpression: 'email = :oldEmail AND lifecycleStatus = :active',
      ExpressionAttributeValues: {
        ':newEmail': newEmail, ':oldEmail': oldEmail, ':active': 'ACTIVE',
        ':updatedAt': new Date().toISOString(),
      },
    } },
    { ConditionCheck: {
      TableName: invitationTable(), Key: { pk: memberKey(memberId) },
      ConditionExpression: 'attribute_not_exists(pk) OR #status <> :processing',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':processing': 'processing' },
    } },
  ] }));
}

export async function beginEmailChange(memberId: string, expectedEmail: unknown, proposedEmail: unknown) {
  if (typeof expectedEmail !== 'string' || typeof proposedEmail !== 'string'
    || !validEmail(normalizeEmail(proposedEmail))) {
    return response(400, { error: 'Adresse e-mail invalide.' });
  }
  const newEmail = normalizeEmail(proposedEmail);
  try {
    return await withLock(memberId, () => withLock(`target#${tokenHash(newEmail)}`, async () => {
      const member = await getMember(memberId);
      if (!member || member.lifecycleStatus !== 'ACTIVE' || member.email !== expectedEmail) {
        return response(409, { error: 'La fiche a changé. Actualisez le répertoire.' });
      }
      if (normalizeEmail(member.email) === newEmail) return response(200, { status: 'unchanged' });
      await assertUniqueEmail(memberId, newEmail);
      const invitation = await db.send(new GetCommand({
        TableName: invitationTable(), Key: { pk: memberKey(memberId) }, ConsistentRead: true,
      }));
      if (invitation.Item?.['status'] === 'processing') {
        return response(409, { error: 'Une création de compte est en cours pour cet adhérent.' });
      }
      const oldEmail = normalizeEmail(member.email);
      if (validEmail(oldEmail)) await assertUniqueEmail(memberId, oldEmail);
      const [oldAccounts, targetAccounts] = await Promise.all([
        validEmail(oldEmail) ? findAccounts(oldEmail) : Promise.resolve([]),
        findAccounts(newEmail),
      ]);
      if (oldAccounts.length > 1 || targetAccounts.length) {
        return response(409, { error: 'Un compte utilise déjà une de ces adresses. Vérifiez son identité.' });
      }
      if (!oldAccounts.length) {
        await updateMemberEmail(memberId, member.email, newEmail);
        return response(200, { status: 'updated', accountUpdated: false });
      }
      const username = oldAccounts[0].Username;
      const sub = oldAccounts[0].Attributes?.find(attribute => attribute.Name === 'sub')?.Value;
      if (!username || !sub) throw new Error('Compte Cognito sans identifiant stable.');
      const account = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPool(), Username: username }));
      const attributes = account.UserAttributes ?? [];
      if (attributes.find(attribute => attribute.Name === 'sub')?.Value !== sub
        || normalizeEmail(attributes.find(attribute => attribute.Name === 'email')?.Value) !== oldEmail) {
        return response(409, { error: 'Le compte a changé. Actualisez le répertoire.' });
      }
      const verified = attributes.find(attribute => attribute.Name === 'email_verified')?.Value === 'true';
      await cognito.send(new AdminUpdateUserAttributesCommand({
        UserPoolId: userPool(), Username: username,
        UserAttributes: [{ Name: 'email', Value: newEmail }, { Name: 'email_verified', Value: 'true' }],
      }));
      try {
        await updateMemberEmail(memberId, member.email, newEmail);
      } catch (error) {
        const current = await getMember(memberId);
        if (current?.email === newEmail) return response(200, { status: 'updated', accountUpdated: true });
        if (current?.email === member.email) {
          try {
            await cognito.send(new AdminUpdateUserAttributesCommand({
              UserPoolId: userPool(), Username: username,
              UserAttributes: [
                { Name: 'email', Value: member.email },
                { Name: 'email_verified', Value: String(verified) },
              ],
            }));
          } catch (rollbackError) {
            console.error('[email-change] Account rollback failed; manual repair required', { memberId, rollbackError });
          }
        } else {
          console.error('[email-change] Member changed during account update; manual repair required', { memberId });
        }
        throw error;
      }
      return response(200, { status: 'updated', accountUpdated: true });
    }));
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith('Un changement d’adresse est déjà')
      || error.message.startsWith('Cette adresse est déjà'))) {
      return response(409, { error: error.message });
    }
    throw error;
  }
}
