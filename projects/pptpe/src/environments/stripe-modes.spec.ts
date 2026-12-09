import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { stripeKeyMode } from '../../../../amplify/functions/stripe-connection-token/handler';
import { checkedConnectionToken, parseDeploymentMode } from './stripe-modes';

test('backend identifies test and live secret or restricted keys', () => {
  for (const prefix of ['sk', 'rk']) {
    assert.equal(stripeKeyMode(`${prefix}_test_example`), 'test');
    assert.equal(stripeKeyMode(`${prefix}_live_example`), 'live');
  }
  assert.equal(stripeKeyMode('unexpected'), 'unknown');
});

test('environment selection defaults to test and rejects invalid stored values', () => {
  assert.equal(parseDeploymentMode(null), 'test');
  assert.equal(parseDeploymentMode('test'), 'test');
  assert.equal(parseDeploymentMode('production'), 'production');
  assert.throws(() => parseDeploymentMode('live'), /invalide/);
});

test('connection tokens must match the selected environment', () => {
  assert.equal(checkedConnectionToken({ mode: 'test', secret: 'token' }, 'test'), 'token');
  assert.equal(checkedConnectionToken({ mode: 'live', secret: 'token' }, 'production'), 'token');
  assert.throws(() => checkedConnectionToken({ mode: 'live', secret: 'token' }, 'test'), /ne correspond pas/);
  assert.throws(() => checkedConnectionToken({ mode: 'test', secret: 'token' }, 'production'), /ne correspond pas/);
  assert.throws(() => checkedConnectionToken({ mode: 'unknown', secret: 'token' }, 'test'), /ne correspond pas/);
  assert.throws(() => checkedConnectionToken({ secret: 'token' }, 'test'), /mettez à jour le backend/);
  assert.throws(() => checkedConnectionToken(null, 'test'), /mettez à jour le backend/);
  assert.throws(() => checkedConnectionToken({ mode: 'test', secret: '' }, 'test'), /absent/);
});
