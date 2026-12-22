import assert from 'node:assert/strict';
import test from 'node:test';
import type Stripe from 'stripe';

process.env['STRIPE_SECRET_KEY'] = 'dummy';

const event = (paymentReferenceId: string) => ({
  rawPath: '/api/stripe/payment-disposition',
  body: JSON.stringify({ paymentReferenceId }),
  requestContext: { authorizer: { claims: { 'cognito:groups': ['Administrateur'] } } },
});

test('denies deletion of a paid Checkout session', async () => {
  const { handler, stripe } = await import('./handler');
  const originalRetrieve = stripe.checkout.sessions.retrieve;
  stripe.checkout.sessions.retrieve = (async () => ({
    status: 'complete',
    payment_status: 'paid',
  }) as Stripe.Response<Stripe.Checkout.Session>) as typeof originalRetrieve;
  try {
    const response = await handler(event('cs_paid'));
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.safeToDelete, false);
    assert.equal(body.stripeStatus, 'complete');
    assert.equal(body.paymentStatus, 'paid');
  } finally {
    stripe.checkout.sessions.retrieve = originalRetrieve;
  }
});

test('allows deletion only for an expired unpaid Checkout session', async () => {
  const { handler, stripe } = await import('./handler');
  const originalRetrieve = stripe.checkout.sessions.retrieve;
  stripe.checkout.sessions.retrieve = (async () => ({
    status: 'expired',
    payment_status: 'unpaid',
  }) as Stripe.Response<Stripe.Checkout.Session>) as typeof originalRetrieve;
  try {
    const response = await handler(event('cs_expired'));
    const body = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(body.safeToDelete, true);
  } finally {
    stripe.checkout.sessions.retrieve = originalRetrieve;
  }
});

test('allows deletion only for a canceled PaymentIntent', async () => {
  const { handler, stripe } = await import('./handler');
  const originalRetrieve = stripe.paymentIntents.retrieve;
  let status: Stripe.PaymentIntent.Status = 'succeeded';
  stripe.paymentIntents.retrieve = (async () => ({
    status,
  }) as Stripe.Response<Stripe.PaymentIntent>) as typeof originalRetrieve;
  try {
    let body = JSON.parse((await handler(event('pi_test'))).body);
    assert.equal(body.safeToDelete, false);
    status = 'canceled';
    body = JSON.parse((await handler(event('pi_test'))).body);
    assert.equal(body.safeToDelete, true);
  } finally {
    stripe.paymentIntents.retrieve = originalRetrieve;
  }
});
