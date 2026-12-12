import assert from 'node:assert/strict';
import test from 'node:test';
import { ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { enableMailingForEmail } from './mailing-preference';
import { db } from './shared';

process.env['MEMBER_TABLE'] = 'members';

test('activates mailing for the unique matching member across scan pages', async context => {
  const updates: UpdateCommand[] = [];
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof ScanCommand) {
      return command.input.ExclusiveStartKey
        ? { Items: [{ id: 'm1', email: 'Member@Example.test' }] }
        : { Items: [{ id: 'm2', email: 'other@example.test' }], LastEvaluatedKey: { id: 'm2' } };
    }
    if (command instanceof UpdateCommand) { updates.push(command); return {}; }
    throw new Error('Unexpected database command');
  });
  await enableMailingForEmail('member@example.test');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].input.Key, { id: 'm1' });
  assert.equal(updates[0].input.ExpressionAttributeValues?.[':enabled'], true);
  assert.equal(updates[0].input.ExpressionAttributeValues?.[':email'], 'Member@Example.test');
  assert.equal(updates[0].input.ConditionExpression, 'email = :email');
});

test('does not modify an ambiguous or missing member', async context => {
  let items: object[] = [];
  context.mock.method(db, 'send', async (command: unknown) => {
    if (command instanceof ScanCommand) return { Items: items };
    throw new Error('No update should be attempted');
  });
  await enableMailingForEmail('member@example.test');
  items = [{ id: 'm1', email: 'member@example.test' }, { id: 'm2', email: 'MEMBER@example.test' }];
  await assert.rejects(enableMailingForEmail('member@example.test'), /found 2/);
});
