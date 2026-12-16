import assert from 'node:assert/strict';
import test, { TestContext } from 'node:test';
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { client, handler, recordAnonymousActivity, recordMemberActivity, recordPageView } from './handler';

process.env['MEMBER_TABLE'] = 'Member';
process.env['STATE_TABLE'] = 'UsageState';
process.env['DAILY_TABLE'] = 'UsageDaily';
process.env['ANONYMOUS_DAILY_TABLE'] = 'AnonymousDaily';
process.env['PAGE_DAILY_TABLE'] = 'PageDaily';

test('page views increment a daily route counter atomically using the Paris date, without visitor data', async context => {
  const counts = new Map<string, number>();
  const writes: UpdateCommand[] = [];
  context.mock.method(client, 'send', async (command: unknown) => {
    assert.ok(command instanceof UpdateCommand);
    assert.equal(command.input.TableName, 'PageDaily');
    assert.equal(command.input.UpdateExpression?.includes('ADD #views :one'), true);
    assert.deepEqual(Object.keys(command.input.Key ?? {}).sort(), ['date', 'page']);
    const key = `${command.input.Key?.['date']}:${command.input.Key?.['page']}`;
    counts.set(key, (counts.get(key) ?? 0) + Number(command.input.ExpressionAttributeValues?.[':one']));
    writes.push(command);
    return {};
  });
  await Promise.all([
    recordPageView('/front/albums/:param', new Date('2026-12-31T23:05:00Z')),
    recordPageView('/front/albums/:param', new Date('2026-12-31T23:05:00Z')),
    recordPageView('/back/dashboard', new Date('2026-12-31T22:55:00Z')),
  ]);
  assert.deepEqual([...counts], [['2027-01-01:/front/albums/:param', 2], ['2026-12-31:/back/dashboard', 1]]);
  const ttl = Number(writes[0].input.ExpressionAttributeValues?.[':ttl']);
  assert.ok(ttl > Date.parse('2028-01-01T00:00:00Z') / 1000);
});

test('page recording rejects raw URLs, queries, fragments and unbounded paths before writing', async context => {
  const send = context.mock.method(client, 'send', async () => { throw new Error('Unexpected write'); });
  for (const page of ['https://example.test/front', '/front?email=private', '/front#private', '/front/a@example.test', '/front/' + 'a'.repeat(200)]) {
    await assert.rejects(recordPageView(page), /route de page normalisée/);
  }
  assert.equal(send.mock.calls.length, 0);
});

test('page recording accepts guest and connected identities and propagates database failures', async context => {
  const send = context.mock.method(client, 'send', async (command: unknown) => {
    assert.ok(command instanceof UpdateCommand);
    return {};
  });
  const guest = {
    accountId: 'test', cognitoIdentityPoolId: 'pool', cognitoIdentityId: 'browser',
    cognitoIdentityAuthType: 'unauthenticated', cognitoIdentityAuthProvider: '',
    sourceIp: [], username: 'test', userArn: 'test',
  };
  const connected = {
    sub: 'account', issuer: 'pool', username: 'member', sourceIp: [], defaultAuthStrategy: 'ALLOW',
    claims: {},
  };
  assert.equal(await handler({ arguments: { page: '/front/accueil' }, identity: guest }), true);
  assert.equal(await handler({ arguments: { page: '/back/dashboard' }, identity: connected }), true);
  assert.equal(send.mock.calls.length, 2);
  context.mock.method(console, 'error', () => undefined);
  await assert.rejects(handler({ arguments: { page: '/front' }, identity: null }), /identité de navigateur/);
  send.mock.mockImplementation(async () => { throw new Error('Page counter unavailable'); });
  await assert.rejects(handler({ arguments: { page: '/front' }, identity: guest }), /Page counter unavailable/);
});

function database(context: TestContext) {
  const states = new Map<string, Record<string, unknown>>();
  let writes = 0;
  let conflicts = 0;
  let member = { email: 'member@example.test', lifecycleStatus: 'ACTIVE' };
  const days = new Map<string, number>();
  const anonymousDays = new Map<string, number>();
  const memberDays = new Map<string, number>();
  const transactions: TransactWriteCommand[] = [];
  context.mock.method(client, 'send', async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      const state = states.get(String(command.input.Key?.['memberId']));
      return { Item: command.input.TableName === 'Member' ? { ...member } : state && { ...state } };
    }
    if (command instanceof TransactWriteCommand) {
      const items = command.input.TransactItems;
      assert.ok(items);
      const conflict = items.some(({ Put: put, Update: update }) => {
        if (put) {
          assert.ok(put.Item);
          const state = states.get(String(put.Item['memberId']));
          if (put.ExpressionAttributeValues?.[':actor']) {
            return !!state && state['anonymousActorId'] !== put.ExpressionAttributeValues[':actor'];
          }
          const expected = put.ExpressionAttributeValues?.[':previous'];
          return state ? expected !== state['version'] : expected !== undefined;
        }
        assert.ok(update?.Key && update.ExpressionAttributeValues);
        return !!update.ConditionExpression
          && (anonymousDays.get(String(update.Key['date'])) ?? 0) < Number(update.ExpressionAttributeValues[':one']);
      });
      if (conflict) {
        conflicts++;
        throw Object.assign(new Error('Concurrent activity'), {
          name: 'TransactionCanceledException',
          CancellationReasons: items.map(() => ({ Code: 'ConditionalCheckFailed' })),
        });
      }
      for (const { Put: put, Update: update } of items) {
        if (put) {
          assert.ok(put.Item);
          states.set(String(put.Item['memberId']), { ...put.Item });
        } else {
          assert.ok(update?.Key && update.ExpressionAttributeValues);
          const day = String(update.Key['date']);
          const increment = Number(update.ExpressionAttributeValues[':increment']);
          const target = update.TableName === 'AnonymousDaily' ? anonymousDays : memberDays;
          const key = update.TableName === 'AnonymousDaily' ? day : `${update.Key['memberId']}:${day}`;
          target.set(key, (target.get(key) ?? 0) + increment);
          days.set(day, (days.get(day) ?? 0) + increment);
        }
      }
      transactions.push(command);
      writes++;
      return {};
    }
    throw new Error('Unexpected database command');
  });
  return {
    days, anonymousDays, memberDays, transactions,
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

test('a completed anonymous consultation is reclassified on login exactly once, even on replay', async context => {
  const db = database(context);
  const token = 'a'.repeat(64);
  await recordAnonymousActivity({
    cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated',
  }, new Date('2026-12-04T10:00:00Z'), token);
  assert.equal(db.anonymousDays.get('2026-12-04'), 1);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:01:00Z'), token);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:02:00Z'), token);
  assert.equal(db.anonymousDays.get('2026-12-04'), 0);
  assert.equal(db.memberDays.get('member:2026-12-04'), 1);
  assert.equal(JSON.stringify(db.transactions).includes(token), false);
});

test('concurrent logins from tabs reclassify their shared anonymous consultation only once', async context => {
  const db = database(context);
  const identity = { cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated' };
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:00:00Z'), 'a'.repeat(64));
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:00:30Z'), 'b'.repeat(64));
  await Promise.all(['a', 'b'].map(letter =>
    recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:01:00Z'), letter.repeat(64))));
  assert.equal(db.anonymousDays.get('2026-12-04'), 0);
  assert.equal(db.memberDays.get('member:2026-12-04'), 1);
  assert.ok(db.conflicts > 0);
});

test('reclassification merges with an active member consultation and preserves unrelated anonymous visits', async context => {
  const db = database(context);
  const token = 'a'.repeat(64);
  const identity = { cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated' };
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:00:00Z'));
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:01:00Z'), token);
  await recordAnonymousActivity({ ...identity, cognitoIdentityId: 'browser-two' }, new Date('2026-12-04T10:01:00Z'));
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:02:00Z'), token);
  assert.equal(db.anonymousDays.get('2026-12-04'), 1);
  assert.equal(db.memberDays.get('member:2026-12-04'), 1);
});

test('login across Paris midnight reclassifies the original month and records presence on the new day', async context => {
  const db = database(context);
  const token = 'a'.repeat(64);
  await recordAnonymousActivity({
    cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated',
  }, new Date('2026-01-31T22:50:00Z'), token);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-01-31T23:05:00Z'), token);
  assert.equal(db.anonymousDays.get('2026-01-31'), 0);
  assert.equal(db.memberDays.get('member:2026-01-31'), 1);
  assert.equal(db.memberDays.get('member:2026-02-01'), 0);
});

test('expired consultations and unknown tokens do not remove anonymous consultations', async context => {
  const db = database(context);
  const token = 'a'.repeat(64);
  await recordAnonymousActivity({
    cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated',
  }, new Date('2026-12-04T10:00:00Z'), token);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:30:00Z'), token);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:31:00Z'), 'b'.repeat(64));
  assert.equal(db.anonymousDays.get('2026-12-04'), 1);
  assert.equal(db.memberDays.get('member:2026-12-04'), 1);
});

test('an anonymous phase already claimed stays connected until inactivity starts another consultation', async context => {
  const db = database(context);
  const identity = { cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated' };
  const token = 'a'.repeat(64);
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:00:00Z'), token);
  await recordMemberActivity('member', 'member@example.test', new Date('2026-12-04T10:01:00Z'), token);
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:02:00Z'), 'b'.repeat(64));
  assert.equal(db.anonymousDays.get('2026-12-04'), 0);
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:32:00Z'), 'b'.repeat(64));
  assert.equal(db.anonymousDays.get('2026-12-04'), 1);
});

test('a token cannot be reassigned to another browser and malformed tokens are rejected', async context => {
  const db = database(context);
  const identity = { cognitoIdentityId: 'browser-one', cognitoIdentityAuthType: 'unauthenticated' };
  const token = 'a'.repeat(64);
  await recordAnonymousActivity(identity, new Date('2026-12-04T10:00:00Z'), token);
  await assert.rejects(recordAnonymousActivity({
    ...identity, cognitoIdentityId: 'browser-two',
  }, new Date('2026-12-04T10:01:00Z'), token), /Concurrent activity/);
  await assert.rejects(recordMemberActivity('member', 'member@example.test', new Date(), 'invalid'), /Jeton/);
  assert.equal(db.anonymousDays.get('2026-12-04'), 1);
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
  await assert.rejects(handler({ arguments: { memberId: '' }, identity: connected }), /référence de membre valide/);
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
