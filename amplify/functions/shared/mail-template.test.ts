import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPurchaseConfirmationBodyHtml } from './mail-template';

test('greets the buyer using only the escaped first name', () => {
  const body = buildPurchaseConfirmationBodyHtml({
    memberFirstName: 'Jean & Marie',
    amount: '30,00',
    currency: 'EUR',
  });

  assert.match(body, /Bonjour Jean &amp; Marie,/);
  assert.doesNotMatch(body, /DUPONT/);
});

test('uses an inclusive greeting when the first name is unavailable', () => {
  const body = buildPurchaseConfirmationBodyHtml({
    amount: '30,00',
    currency: 'EUR',
  });

  assert.match(body, />\s*Bonjour,\s*</);
});

test('does not announce an attachment when only the receipt link is available', () => {
  const body = buildPurchaseConfirmationBodyHtml({
    amount: '30,00',
    currency: 'EUR',
    receiptUrl: 'https://example.test/receipt',
    hasAttachment: false,
  });

  assert.doesNotMatch(body, /pièce jointe/);
  assert.match(body, /https:\/\/example\.test\/receipt/);
});
