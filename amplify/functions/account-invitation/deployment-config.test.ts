import assert from 'node:assert/strict';
import test from 'node:test';
import { accountInvitationBaseUrl } from './deployment-config';

test('sandbox links default to localhost, while deployed branches retain the production origin', () => {
  assert.equal(accountInvitationBaseUrl('sandbox'), 'http://localhost:4200');
  assert.equal(accountInvitationBaseUrl('branch'), 'https://admin.bridgeclubsaintorens.fr');
  assert.equal(accountInvitationBaseUrl('sandbox', 'https://test.example.test'), 'https://test.example.test');
});
