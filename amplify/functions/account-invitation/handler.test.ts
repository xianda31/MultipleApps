import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  AdminAddUserToGroupCommand, AdminCreateUserCommand, AdminDeleteUserCommand,
  AdminListGroupsForUserCommand, AdminSetUserPasswordCommand, ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SendEmailCommand } from '@aws-sdk/client-ses';
import { handler as publicHandler } from './public';
import { handler as adminHandler, ses } from './admin';
import { cognito, db, tokenHash, type Invitation } from './shared';

process.env['MEMBER_TABLE'] = 'members';
process.env['INVITATION_TABLE'] = 'invitations';
process.env['USER_POOL_ID'] = 'pool';
process.env['PUBLIC_BASE_URL'] = 'https://example.test';

const token = 'a'.repeat(43);
const hash = tokenHash(token);
const now = Math.floor(Date.now() / 1000);
const member = { id: 'm1', email: 'person@example.test', firstname: 'Marie', lastname: 'Exemple', lifecycleStatus: 'ACTIVE', accept_mailing: false };
const base: Invitation = {
  pk: 'member#m1', memberId: 'm1', email: member.email, hash,
  status: 'pending', expiresAt: now + 3600, sentAt: now, ttl: now + 7200,
};
const request = (path: string, values: object = {}) => ({
  rawPath: `/api/account-invitation/${path}`,
  body: JSON.stringify({ token, ...values }),
  requestContext: { http: { sourceIp: '127.0.0.1' } },
});
const adminRequest = (path: string) => ({
  rawPath: `/api/account-invitation/${path}`,
  body: JSON.stringify({ memberId: 'm1' }),
  requestContext: { authorizer: { jwt: { claims: { 'cognito:groups': ['Administrateur'], sub: 'administrator' } } } },
});

function database(context: TestContext, overrides: { pointer?: Partial<Invitation>; record?: Partial<typeof member> } = {}) {
  const pointer = { ...base, ...overrides.pointer };
  const invite = { ...base, pk: `token#${hash}`, ...overrides.pointer };
  const record = { ...member, ...overrides.record };
  let claims = 0;
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.TableName === 'members') return { Item: { ...record } };
      return { Item: command.input.Key?.['pk'] === pointer.pk ? { ...pointer } : { ...invite } };
    }
    if (command instanceof UpdateCommand) {
      if (command.input.TableName === 'members') {
        assert.equal(command.input.ConditionExpression, 'email = :email AND lifecycleStatus = :active');
        assert.equal(command.input.ExpressionAttributeValues?.[':email'], record.email);
        record.accept_mailing = command.input.ExpressionAttributeValues?.[':enabled'] === true;
      }
      return {};
    }
    if (command instanceof TransactWriteCommand) {
      const updates = command.input.TransactItems ?? [];
      const next = updates[0]?.Update?.ExpressionAttributeValues?.[':status']
        ?? updates[0]?.Update?.ExpressionAttributeValues?.[':processing'];
      if (next === 'processing') {
        if (pointer.status !== 'pending' || invite.status !== 'pending') {
          throw Object.assign(new Error('Already claimed'), { name: 'TransactionCanceledException' });
        }
        assert.equal(updates[2]?.ConditionCheck?.ExpressionAttributeValues?.[':email'], record.email);
        claims++;
      }
      if (next) {
        pointer.status = next;
        invite.status = next;
      }
      return {};
    }
    throw new Error('Unexpected database command');
  });
  return { pointer, invite, record, get claims() { return claims; } };
}

test('inspection does not consume the invitation; successful completion cannot be replayed', async context => {
  const state = database(context);
  const commands: unknown[] = [];
  context.mock.method(cognito, 'send', async (command: unknown) => {
    commands.push(command);
    if (command instanceof ListUsersCommand) return { Users: [] };
    if (command instanceof AdminCreateUserCommand) return { User: { Username: 'new-user' } };
    if (command instanceof AdminAddUserToGroupCommand || command instanceof AdminSetUserPasswordCommand) return {};
    throw new Error('Unexpected Cognito command');
  });
  const inspection = await publicHandler(request('inspect'));
  assert.equal(inspection.statusCode, 200);
  assert.equal(state.pointer.status, 'pending');
  assert.equal(JSON.parse(inspection.body).name, 'Marie Exemple');
  assert.equal(inspection.body.includes(token), false);
  const result = await publicHandler(request('complete', { password: 'Password1!' }));
  assert.equal(result.statusCode, 200);
  assert.equal(state.pointer.status, 'used');
  assert.equal(state.claims, 1);
  assert.equal(state.record.accept_mailing, true);
  assert.equal(commands.filter(command => command instanceof AdminCreateUserCommand).length, 1);
  assert.equal((commands.find(command => command instanceof AdminAddUserToGroupCommand) as AdminAddUserToGroupCommand).input.GroupName, 'Membre');
  assert.equal((await publicHandler(request('complete', { password: 'Password1!' }))).statusCode, 400);
});

test('expired, replaced or changed-member invitations do not permit account creation', async context => {
  const state = database(context);
  context.mock.method(cognito, 'send', async () => { throw new Error('Cognito must not be called'); });
  state.pointer.hash = 'another-hash';
  assert.equal((await publicHandler(request('inspect'))).statusCode, 400);
  state.pointer.hash = hash;
  state.invite.expiresAt = now - 1;
  assert.equal((await publicHandler(request('complete', { password: 'Password1!' }))).statusCode, 400);
});

test('a change to the member email makes the old invitation invalid', async context => {
  database(context, { record: { email: 'new@example.test' } });
  context.mock.method(cognito, 'send', async () => { throw new Error('Cognito must not be called'); });
  assert.equal((await publicHandler(request('inspect'))).statusCode, 400);
});

test('a concurrent finalization can claim an invitation only once', async context => {
  const state = database(context);
  let creations = 0;
  context.mock.method(cognito, 'send', async (command: unknown) => {
    if (command instanceof ListUsersCommand) return { Users: [] };
    if (command instanceof AdminCreateUserCommand) { creations++; return { User: { Username: 'new-user' } }; }
    if (command instanceof AdminAddUserToGroupCommand || command instanceof AdminSetUserPasswordCommand) return {};
    throw new Error('Unexpected Cognito command');
  });
  const results = await Promise.all([
    publicHandler(request('complete', { password: 'Password1!' })),
    publicHandler(request('complete', { password: 'Password1!' })),
  ]);
  assert.equal(results.filter(result => result.statusCode === 200).length, 1);
  assert.equal(creations, 1);
  assert.equal(state.claims, 1);
});

test('a partially failed creation does not allow the same link to be retried', async context => {
  const state = database(context);
  context.mock.method(cognito, 'send', async (command: unknown) => {
    if (command instanceof ListUsersCommand) return { Users: [] };
    if (command instanceof AdminCreateUserCommand) return { User: { Username: 'new-user' } };
    if (command instanceof AdminAddUserToGroupCommand) throw new Error('Group update failed');
    throw new Error('Unexpected Cognito command');
  });
  assert.equal((await publicHandler(request('complete', { password: 'Password1!' }))).statusCode, 500);
  assert.equal(state.pointer.status, 'failed');
  assert.equal(state.record.accept_mailing, false);
  assert.equal((await publicHandler(request('complete', { password: 'Password1!' }))).statusCode, 400);
});

test('deletion refuses privileged accounts even if they also belong to Membre', async context => {
  database(context);
  let deleted = false;
  context.mock.method(cognito, 'send', async (command: unknown) => {
    if (command instanceof ListUsersCommand) return { Users: [{ Username: 'user', Attributes: [{ Name: 'email', Value: member.email }] }] };
    if (command instanceof AdminListGroupsForUserCommand) return { Groups: [{ GroupName: 'Membre' }, { GroupName: 'Administrateur' }] };
    if (command instanceof AdminDeleteUserCommand) { deleted = true; return {}; }
    throw new Error('Unexpected Cognito command');
  });
  assert.equal((await adminHandler(adminRequest('delete'))).statusCode, 403);
  assert.equal(deleted, false);
});

test('deletion revokes the invitation and removes only the Cognito member account', async context => {
  const mutations: UpdateCommand[] = [];
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: member };
    if (command instanceof UpdateCommand) { mutations.push(command); return {}; }
    throw new Error('Unexpected database command');
  });
  let deleted = false;
  context.mock.method(cognito, 'send', async (command: unknown) => {
    if (command instanceof ListUsersCommand) return { Users: [{ Username: 'user', Attributes: [{ Name: 'email', Value: member.email }] }] };
    if (command instanceof AdminListGroupsForUserCommand) return { Groups: [{ GroupName: 'Membre' }] };
    if (command instanceof AdminDeleteUserCommand) { deleted = command.input.Username === 'user'; return {}; }
    throw new Error('Unexpected Cognito command');
  });
  assert.equal((await adminHandler(adminRequest('delete'))).statusCode, 200);
  assert.equal(deleted, true);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].input.TableName, 'invitations');
  assert.equal(mutations[0].input.ExpressionAttributeValues?.[':revoked'], 'revoked');
});

test('non-administrators cannot access account administration', async () => {
  const request = adminRequest('delete');
  request.requestContext.authorizer.jwt.claims['cognito:groups'] = ['Membre'];
  assert.equal((await adminHandler(request)).statusCode, 403);
});

test('invitation sends a personal fragment link without storing the secret', async context => {
  let written = '';
  let sent: SendEmailCommand | undefined;
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: member };
    if (command instanceof UpdateCommand) return {};
    if (command instanceof TransactWriteCommand) { written = JSON.stringify(command.input); return {}; }
    throw new Error('Unexpected database command');
  });
  context.mock.method(cognito, 'send', async (command: unknown) => {
    if (command instanceof ListUsersCommand) return { Users: [] };
    throw new Error('Unexpected Cognito command');
  });
  context.mock.method(ses, 'send', async (command: unknown) => {
    if (!(command instanceof SendEmailCommand)) throw new Error('Unexpected SES command');
    sent = command;
    return {};
  });
  const result = await adminHandler({ ...adminRequest('send'), headers: { origin: 'https://example.test' } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(sent?.input.Destination?.ToAddresses, [member.email]);
  const text = sent?.input.Message?.Body?.Text?.Data ?? '';
  const secret = text.match(/creation-compte#([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(secret);
  assert.equal(written.includes(secret), false);
  assert.equal(written.includes(tokenHash(secret)), true);
});

test('invitation sending rejects a different application origin', async context => {
  context.mock.method(ses, 'send', async () => { throw new Error('SES must not be called'); });
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof UpdateCommand) return {};
    throw new Error('Member data must not be read');
  });
  const result = await adminHandler({ ...adminRequest('send'), headers: { origin: 'https://wrong.example.test' } });
  assert.equal(result.statusCode, 403);
});
