import assert from 'node:assert/strict';
import test from 'node:test';
import { InvokeCommand } from '@aws-sdk/client-lambda';
import { enableConfirmedAccountMailing, lambda } from './mailing-preference';

test('requests activation for the confirmed account in the same user pool', async context => {
  context.mock.method(lambda, 'send', async (command: unknown) => {
    assert.ok(command instanceof InvokeCommand);
    assert.equal(command.input.FunctionName, 'account-mailing-eu-west-3_pool');
    assert.ok(Buffer.isBuffer(command.input.Payload));
    assert.deepEqual(JSON.parse(command.input.Payload.toString()), { email: 'member@example.test' });
    return {};
  });
  await enableConfirmedAccountMailing('PostConfirmation_ConfirmSignUp', 'eu-west-3_pool', 'member@example.test');
});

test('surfaces a mailing activation failure', async context => {
  context.mock.method(lambda, 'send', async () => ({ FunctionError: 'Unhandled' }));
  await assert.rejects(enableConfirmedAccountMailing('PostConfirmation_ConfirmSignUp', 'pool', 'member@example.test'), /Could not activate/);
});

test('a password reset does not reactivate mailing', async context => {
  context.mock.method(lambda, 'send', async () => { throw new Error('Lambda must not be invoked'); });
  await enableConfirmedAccountMailing('PostConfirmation_ConfirmForgotPassword', 'pool', 'member@example.test');
});
