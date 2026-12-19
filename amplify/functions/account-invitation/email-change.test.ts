import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { AdminGetUserCommand, AdminUpdateUserAttributesCommand, ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, GetCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { beginEmailChange } from './email-change';
import { handler as adminHandler } from './admin';
import { cognito, db } from './shared';

process.env['MEMBER_TABLE'] = 'members';
process.env['INVITATION_TABLE'] = 'invitations';
process.env['USER_POOL_ID'] = 'pool';

function setup(context: TestContext, oldEmail = '?', accountEmail?: string) {
  const member = { id: 'm1', email: oldEmail, lifecycleStatus: 'ACTIVE', accept_mailing: false };
  const members: Array<{ id: string; email: string }> = [member];
  const accounts = accountEmail ? [{ Username: 'account-1', email: accountEmail, verified: 'false' }] : [];
  const locks = new Set<string>();
  let failUpdate = false;
  let invitationProcessing = false;
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      return command.input.TableName === 'members' ? { Item: { ...member } }
        : { Item: invitationProcessing ? { status: 'processing' } : undefined };
    }
    if (command instanceof ScanCommand) return { Items: members.map(item => ({ ...item })) };
    if (command instanceof UpdateCommand) {
      const key = String(command.input.Key?.['pk']);
      if (key.startsWith('rate#')) return {};
      if (locks.has(key)) throw Object.assign(new Error('locked'), { name: 'ConditionalCheckFailedException' });
      locks.add(key);
      return {};
    }
    if (command instanceof DeleteCommand) {
      locks.delete(String(command.input.Key?.['pk']));
      return {};
    }
    if (command instanceof TransactWriteCommand) {
      if (failUpdate) throw new Error('member update failed');
      const values = command.input.TransactItems?.[0]?.Update?.ExpressionAttributeValues;
      assert.equal(values?.[':oldEmail'], member.email);
      member.email = String(values?.[':newEmail']);
      return {};
    }
    throw new Error('Unexpected database command');
  });
  context.mock.method(cognito, 'send', async (command: unknown) => {
    if (command instanceof ListUsersCommand) {
      return { Users: accounts.map(account => ({
        Username: account.Username,
        Attributes: [{ Name: 'email', Value: account.email }, { Name: 'sub', Value: `sub-${account.Username}` }],
      })) };
    }
    if (command instanceof AdminGetUserCommand) {
      const account = accounts.find(item => item.Username === command.input.Username)!;
      return { UserAttributes: [
        { Name: 'email', Value: account.email }, { Name: 'sub', Value: `sub-${account.Username}` },
        { Name: 'email_verified', Value: account.verified },
      ] };
    }
    if (command instanceof AdminUpdateUserAttributesCommand) {
      const account = accounts.find(item => item.Username === command.input.Username)!;
      account.email = command.input.UserAttributes?.find(attribute => attribute.Name === 'email')?.Value ?? '';
      account.verified = command.input.UserAttributes?.find(attribute => attribute.Name === 'email_verified')?.Value ?? '';
      return {};
    }
    throw new Error('Unexpected Cognito command');
  });
  return {
    member, members, accounts,
    failUpdate: (value: boolean) => { failUpdate = value; },
    setProcessing: (value: boolean) => { invitationProcessing = value; },
  };
}

test('invalid historical email is replaced without changing consent or creating an account', async context => {
  const state = setup(context);
  const result = await beginEmailChange('m1', '?', 'New@Example.test');
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { status: 'updated', accountUpdated: false });
  assert.equal(state.member.email, 'new@example.test');
  assert.equal(state.member.accept_mailing, false);
  assert.equal(state.accounts.length, 0);
});

test('existing account keeps its username while email changes without confirmation', async context => {
  const state = setup(context, 'old@example.test', 'old@example.test');
  const result = await beginEmailChange('m1', 'old@example.test', 'new@example.test');
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { status: 'updated', accountUpdated: true });
  assert.deepEqual(state.accounts[0], { Username: 'account-1', email: 'new@example.test', verified: 'true' });
  assert.equal(state.member.email, 'new@example.test');
  assert.equal(state.member.accept_mailing, false);
});

test('an unchanged email does not claim that a change or account update occurred', async context => {
  setup(context, 'same@example.test', 'same@example.test');
  const result = await beginEmailChange('m1', 'same@example.test', 'SAME@example.test');
  assert.deepEqual(JSON.parse(result.body), { status: 'unchanged' });
});

test('duplicate member or account email, invalid input and stale data are rejected', async context => {
  const state = setup(context);
  assert.equal((await beginEmailChange('m1', '?', '?')).statusCode, 400);
  assert.equal((await beginEmailChange('m1', 'stale', 'new@example.test')).statusCode, 409);
  state.members.push({ id: 'm2', email: 'NEW@example.test' });
  assert.equal((await beginEmailChange('m1', '?', 'new@example.test')).statusCode, 409);
  state.members.pop();
  state.accounts.push({ Username: 'other', email: 'new@example.test', verified: 'true' });
  assert.equal((await beginEmailChange('m1', '?', 'new@example.test')).statusCode, 409);
  assert.equal(state.member.email, '?');
});

test('a shared historical email cannot be used to identify an account', async context => {
  const state = setup(context, 'old@example.test', 'old@example.test');
  state.members.push({ id: 'm2', email: 'OLD@example.test' });
  assert.equal((await beginEmailChange('m1', 'old@example.test', 'new@example.test')).statusCode, 409);
  assert.equal(state.accounts[0].email, 'old@example.test');
});

test('concurrent corrections and active account creation are blocked', async context => {
  const state = setup(context);
  const results = await Promise.all([
    beginEmailChange('m1', '?', 'first@example.test'),
    beginEmailChange('m1', '?', 'second@example.test'),
  ]);
  assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 409]);
  state.setProcessing(true);
  assert.equal((await beginEmailChange('m1', state.member.email, 'third@example.test')).statusCode, 409);
});

test('failed member update restores the previous account email and verification status; retry succeeds', async context => {
  const state = setup(context, 'old@example.test', 'old@example.test');
  state.failUpdate(true);
  await assert.rejects(beginEmailChange('m1', 'old@example.test', 'new@example.test'), /member update failed/);
  assert.equal(state.member.email, 'old@example.test');
  assert.equal(state.accounts[0].email, 'old@example.test');
  assert.equal(state.accounts[0].verified, 'false');
  state.failUpdate(false);
  assert.equal((await beginEmailChange('m1', 'old@example.test', 'new@example.test')).statusCode, 200);
});

test('only an administrator can use the correction route', async context => {
  const state = setup(context);
  const event = {
    rawPath: '/api/account-invitation/change-email',
    body: JSON.stringify({ memberId: 'm1', currentEmail: '?', newEmail: 'new@example.test' }),
    requestContext: { authorizer: { jwt: { claims: { 'cognito:groups': ['Contributeur'], sub: 'user' } } } },
  };
  assert.equal((await adminHandler(event)).statusCode, 403);
  assert.equal(state.member.email, '?');
  event.requestContext.authorizer.jwt.claims['cognito:groups'] = ['Administrateur'];
  assert.equal((await adminHandler(event)).statusCode, 200);
});
