import assert from 'node:assert/strict';
import test, { TestContext } from 'node:test';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { client, handler, recordAnonymousActivity, recordMemberActivity } from './handler';

process.env['MEMBER_TABLE'] = 'Member';
process.env['STATE_TABLE'] = 'UsageState';
process.env['DAILY_TABLE'] = 'UsageDaily';
process.env['ANONYMOUS_DAILY_TABLE'] = 'AnonymousDaily';

function database(context: TestContext) {
  const states = new Map<string, Record<string, unknown>>();
  let writes = 0;
  let conflicts = 0;
  let member = { email: 'member@example.test', lifecycleStatus: 'ACTIVE' };
  const days = new Map<string, number>();
  const transactions: TransactWriteCommand[] = [];
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      const state = states.get(String(command.input.Key?.['memberId']));
      return { Item: command.input.TableName === 'Member' ? { ...member } : state && { ...state } };
    }
    if (command instanceof TransactWriteCommand) {
      const put = command.input.TransactItems?.[0].Put;
      const update = command.input.TransactItems?.[1].Update;
      assert.ok(put?.Item && update?.Key && update.ExpressionAttributeValues);
      const actorId = String(put.Item['memberId']);
      const state = states.get(actorId);
      const expected = put.ExpressionAttributeValues?.[':previous'];
      if (state ? expected !== state['version'] : expected !== undefined) {
        conflicts++;
        throw Object.assign(new Error('Concurrent activity'), {
          name: 'TransactionCanceledException',
          CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
        });
      }
      states.set(actorId, { ...put.Item });
      const day = String(update.Key['date']);
      days.set(day, (days.get(day) ?? 0) + Number(update.ExpressionAttributeValues[':increment']));
      transactions.push(command);
      writes++;
      return {};
    }
    throw new Error('Unexpected database command');
  });
  return {
    days, transactions,
    get writes() { return writes; },
    get conflicts() { return conflicts; },
    setMember(value: typeof member) { member = value; },
  };
}

test('one consultation until exactly 30 minutes after last activity, then a second', async context => {
  const db = database(context);
  const record = (time: string) => recordMemberActivity('member', ' MEMBER@example.test ', new Date(time));
  await record('2026-12-04T10:00:00Z');
  await record('2026-12-04T10:29:59.999Z');
  assert.equal(db.days.get('2026-12-04'), 1);
  await record('2026-12-04T10:59:59.999Z');
  assert.equal(db.days.get('2026-12-04'), 2);
  assert.equal(db.writes, 3);
  const serialized = JSON.stringify(db.transactions);
  for (const forbidden of ['example.test', 'entryPage', 'url', 'ipAddress', 'firstname']) {
    assert.equal(serialized.includes(forbidden), false);
  }
});

test('simultaneous activity from tabs or devices commits only one consultation', async context => {
  const db = database(context);
  await Promise.all([
    recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:00:00Z')),
    recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:00:00Z')),
  ]);
  assert.equal(db.days.get('2026-12-04'), 1);
  assert.equal(db.writes, 2);
  assert.equal(db.conflicts, 1);
});

test('Paris midnight creates activity on the next month without another consultation', async context => {
  const db = database(context);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-01-31T22:50:00Z'));
  await recordMemberActivity('member', 'member@example.test', new Date('2026-01-31T23:05:00Z'));
  assert.deepEqual([...db.days], [['2026-01-31', 1], ['2026-02-01', 0]]);
});

test('Paris summer time determines the activity day as well', async context => {
  const db = database(context);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-06-30T22:05:00Z'));
  assert.deepEqual([...db.days], [['2026-07-01', 1]]);
});

test('another account or an archived member cannot record activity', async context => {
  const db = database(context);
  await assert.rejects(recordMemberActivity('member', 'someone@example.test'), /membre actif/);
  db.setMember({ email: 'member@example.test', lifecycleStatus: 'ARCHIVED' });
  await assert.rejects(recordMemberActivity('member', 'member@example.test'), /membre actif/);
  assert.equal(db.writes, 0);
});

test('anonymous consultations use the same inactivity rule and Paris month boundary', async context => {
  const db = database(context);
  const identity = { cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated' };
  for (const time of [
    '2026-01-31T22:50:00Z', '2026-01-31T23:05:00Z',
    '2026-01-31T23:34:59.999Z', '2026-02-01T00:04:59.999Z',
  ]) await recordAnonymousActivity(identity, new Date(time));
  assert.deepEqual([...db.days], [['2026-01-31', 1], ['2026-02-01', 1]]);
  for (const transaction of db.transactions) {
    const update = transaction.input.TransactItems?.[1].Update;
    assert.equal(update?.TableName, 'AnonymousDaily');
    assert.deepEqual(Object.keys(update?.Key ?? {}), ['date']);
    const state = transaction.input.TransactItems?.[0].Put?.Item;
    assert.equal(Number(state?.['ttl']) - Date.parse(String(state?.['lastSeenAt'])) / 1000 < 86401, true);
  }
  assert.equal(JSON.stringify(db.transactions).includes('browser-one'), false);
});

test('anonymous tabs share a consultation while different browsers remain separate', async context => {
  const db = database(context);
  const identity = { cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated' };
  const now = new Date('2026-12-04T10:00:00Z');
  await Promise.all([
    recordAnonymousActivity(identity, now),
    recordAnonymousActivity(identity, now),
    recordAnonymousActivity({ ...identity, cognitoIdentityId: 'browser-two' }, now),
  ]);
  assert.equal(db.days.get('2026-12-04'), 2);
  assert.equal(db.writes, 3);
  assert.equal(db.conflicts, 1);
});

test('anonymous recording requires an attested unauthenticated browser identity', async context => {
  const db = database(context);
  await assert.rejects(recordAnonymousActivity(null), /identité de navigateur anonyme/);
  await assert.rejects(recordAnonymousActivity({
    cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'authenticated',
  }), /identité de navigateur anonyme/);
  assert.equal(db.writes, 0);
});

test('Lambda accepts the actual Amplify payload without info and checks identity for each operation', async context => {
  const db = database(context);
  const identity = {
    accountId: 'test', cognitoIdentityPoolId: 'pool', cognitoIdentityId: 'browser-one',
    cognitoIdentityAuthType: 'unauthenticated', cognitoIdentityAuthProvider: '',
    sourceIp: [], username: 'test', userArn: 'test',
  };
  for (const args of [undefined, null, {}]) {
    assert.equal(await handler({ arguments: args, identity }), true);
  }
  const connected = {
    sub: 'account', issuer: 'pool', username: 'member', sourceIp: [], defaultAuthStrategy: 'ALLOW',
    claims: { email: 'member@example.test', email_verified: true },
  };
  assert.equal(await handler({ arguments: { memberId: 'member' }, identity: connected }), true);
  context.mock.method(console, 'error', () => undefined);
  await assert.rejects(handler({ arguments: { memberId: 'member' }, identity }), /adresse vérifiée/);
  assert.equal(db.writes, 4);
});

test('permission failures are propagated without retry or partial state updates', async context => {
  let transactions = 0;
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.TableName === 'Member'
        ? { email: 'member@example.test', lifecycleStatus: 'ACTIVE' } : undefined };
    }
    if (command instanceof TransactWriteCommand) {
      transactions++;
      throw Object.assign(new Error('Permission denied'), { name: 'AccessDeniedException' });
    }
    throw new Error('Unexpected database command');
  });
  await assert.rejects(recordMemberActivity('member', 'member@example.test'), /Permission denied/);
  assert.equal(transactions, 1);
});

test('persistent conflicts fail explicitly after a bounded number of attempts', async context => {
  let transactions = 0;
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.TableName === 'Member'
        ? { email: 'member@example.test', lifecycleStatus: 'ACTIVE' } : undefined };
    }
    transactions++;
    throw Object.assign(new Error('Concurrent activity'), {
      name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
    });
  });
  await assert.rejects(recordMemberActivity('member', 'member@example.test'), /Concurrent activity/);
  assert.equal(transactions, 4);
});
