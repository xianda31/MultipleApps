import assert from 'node:assert/strict';
import test from 'node:test';
import Stripe from 'stripe';
import { GetCommand, PutCommand, ScanCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

process.env['STRIPE_SECRET_KEY'] = 'dummy';
process.env['STRIPE_WEBHOOK_SECRET'] = 'whsec_terminal_test';
process.env['STRIPE_TRANSACTION_TABLE_NAME'] = 'StripeTransaction';
process.env['BOOK_ENTRY_TABLE_NAME'] = 'BookEntry';
process.env['SALE_ITEM_TABLE_NAME'] = 'SaleItem';
process.env['MEMBER_TABLE_NAME'] = 'Member';
process.env['PLAYBOOK_TABLE_NAME'] = 'PlayBook';
process.env['FULFILLMENT_EXECUTION_TABLE_NAME'] = 'FulfillmentExecution';
process.env['ASSISTANCE_REQUEST_TABLE_NAME'] = 'AssistanceRequest';
process.env['TICKETING_RESERVATION_TABLE_NAME'] = 'TicketingReservation';
process.env['SURVEY_RESPONSE_TABLE_NAME'] = 'SurveyResponse';

test('terminal webhook confirms and fulfills its BookEntry exactly once', async () => {
  const webhookModule = await import('./handler');
  const fulfillmentModule = await import('../process-book-entry-actions/handler');
  const executions = new Map<string, Record<string, any>>();
  const playBooks = new Map<string, Record<string, any>>();
  const transactions = new Map<string, Record<string, any>>();
  const bookEntry: Record<string, any> = {
    id: 'book-entry-terminal',
    status: 'pending',
    stripeSessionId: 'pi_terminal',
    stripeTag: 'stripe:terminal',
    purchasedItems: [{ productId: 'card-product', beneficiaryMemberIds: ['member-1'], quantity: 1 }],
  };

  const originalWebhookSend = webhookModule.documentClient.send.bind(webhookModule.documentClient);
  const originalFulfillmentSend = fulfillmentModule.documentClient.send.bind(fulfillmentModule.documentClient);

  webhookModule.documentClient.send = (async (command: unknown) => {
    if (command instanceof GetCommand) {
      const table = command.input.TableName;
      if (table === 'BookEntry') return { Item: bookEntry };
      if (table === 'StripeTransaction') return { Item: transactions.get(String(command.input.Key?.['id'])) };
    }
    if (command instanceof UpdateCommand) {
      if (command.input.TableName === 'BookEntry') {
        bookEntry.status = 'confirmed';
        return {};
      }
      if (command.input.TableName === 'StripeTransaction') return {};
    }
    if (command instanceof PutCommand && command.input.TableName === 'StripeTransaction') {
      const item = command.input.Item as Record<string, any>;
      transactions.set(String(item['id']), item);
      return {};
    }
    throw new Error(`Unexpected webhook command: ${String(command)}`);
  }) as typeof webhookModule.documentClient.send;

  fulfillmentModule.documentClient.send = (async (command: unknown) => {
    if (command instanceof GetCommand) {
      const table = command.input.TableName;
      const id = String(command.input.Key?.['id']);
      if (table === 'BookEntry') return { Item: bookEntry };
      if (table === 'SaleItem') return { Item: { id, fulfillmentAction: 'CREATE_PLAYBOOK', fulfillmentParameters: JSON.stringify({ initialCredits: 12 }) } };
      if (table === 'Member') return { Item: { id, license_number: '00000001' } };
      if (table === 'FulfillmentExecution') return { Item: executions.get(id) };
    }
    if (command instanceof TransactWriteCommand) {
      const playBook = command.input.TransactItems?.[0]?.Put?.Item as Record<string, any>;
      const execution = command.input.TransactItems?.[1]?.Put?.Item as Record<string, any>;
      playBooks.set(String(playBook['id']), playBook);
      executions.set(String(execution['id']), execution);
      return {};
    }
    throw new Error(`Unexpected fulfillment command: ${String(command)}`);
  }) as typeof fulfillmentModule.documentClient.send;

  const payload = JSON.stringify({
    id: 'evt_terminal',
    object: 'event',
    api_version: '2024-04-10',
    created: 1,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: 'pi_terminal',
        object: 'payment_intent',
        amount: 3000,
        currency: 'eur',
        metadata: {
          source: 'terminal',
          bookEntryId: bookEntry.id,
          stripeTag: 'stripe:terminal',
        },
      },
    },
  });
  const stripe = new Stripe('dummy', { apiVersion: '2024-04-10' as any });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_terminal_test' });
  const event = { body: payload, headers: { 'stripe-signature': signature } } as any;

  try {
    const first = await webhookModule.handler(event);
    const second = await webhookModule.handler(event);

    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(bookEntry.status, 'confirmed');
    assert.equal(playBooks.size, 1);
    assert.equal(executions.size, 1);
    assert.equal(transactions.get('pi_terminal')?.['bookEntryId'], bookEntry.id);
  } finally {
    webhookModule.documentClient.send = originalWebhookSend as typeof webhookModule.documentClient.send;
    fulfillmentModule.documentClient.send = originalFulfillmentSend as typeof fulfillmentModule.documentClient.send;
  }
});

test('online webhook finds a pending BookEntry by stripeTag and records the paid transaction', async () => {
  const webhookModule = await import('./handler');
  const fulfillmentModule = await import('../process-book-entry-actions/handler');
  const transactions = new Map<string, Record<string, any>>();
  const executions = new Map<string, Record<string, any>>();
  const bookEntry: Record<string, any> = {
    id: 'book-entry-online',
    status: 'pending',
    stripeTag: 'stripe:123456789012',
    purchasedItems: [],
  };

  const originalWebhookSend = webhookModule.documentClient.send.bind(webhookModule.documentClient);
  const originalFulfillmentSend = fulfillmentModule.documentClient.send.bind(fulfillmentModule.documentClient);

  webhookModule.documentClient.send = (async (command: unknown) => {
    if (command instanceof ScanCommand && command.input.TableName === 'BookEntry') {
      assert.equal(command.input.FilterExpression, 'stripeSessionId = :sessionId OR stripeTag = :stripeTag');
      assert.equal(command.input.ExpressionAttributeValues?.[':stripeTag'], bookEntry.stripeTag);
      return { Items: [bookEntry] };
    }
    if (command instanceof GetCommand) {
      if (command.input.TableName === 'BookEntry') return { Item: bookEntry };
      if (command.input.TableName === 'StripeTransaction') {
        return { Item: transactions.get(String(command.input.Key?.['id'])) };
      }
    }
    if (command instanceof UpdateCommand) {
      if (command.input.TableName === 'BookEntry') {
        bookEntry.status = 'confirmed';
        bookEntry.stripeSessionId = 'cs_test_123456789012';
        return {};
      }
      if (command.input.TableName === 'StripeTransaction') {
        const transaction = transactions.get(String(command.input.Key?.['id']));
        if (transaction) transaction['bookEntryId'] = bookEntry.id;
        return {};
      }
    }
    if (command instanceof PutCommand && command.input.TableName === 'StripeTransaction') {
      const item = command.input.Item as Record<string, any>;
      transactions.set(String(item['id']), item);
      return {};
    }
    throw new Error(`Unexpected webhook command: ${String(command)}`);
  }) as typeof webhookModule.documentClient.send;

  fulfillmentModule.documentClient.send = (async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.TableName === 'BookEntry') return { Item: bookEntry };
      if (command.input.TableName === 'FulfillmentExecution') {
        return { Item: executions.get(String(command.input.Key?.['id'])) };
      }
    }
    throw new Error(`Unexpected fulfillment command: ${String(command)}`);
  }) as typeof fulfillmentModule.documentClient.send;

  const payload = JSON.stringify({
    id: 'evt_checkout_completed',
    object: 'event',
    api_version: '2024-04-10',
    created: 1,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_123456789012',
        object: 'checkout.session',
        amount_total: 3000,
        currency: 'eur',
        payment_status: 'paid',
        metadata: {},
      },
    },
  });
  const stripe = new Stripe('dummy', { apiVersion: '2024-04-10' as any });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_terminal_test' });

  try {
    const response = await webhookModule.handler({
      body: payload,
      headers: { 'stripe-signature': signature },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(bookEntry.status, 'confirmed');
    assert.equal(bookEntry.stripeSessionId, 'cs_test_123456789012');
    assert.equal(transactions.get('cs_test_123456789012')?.['bookEntryId'], bookEntry.id);
  } finally {
    webhookModule.documentClient.send = originalWebhookSend as typeof webhookModule.documentClient.send;
    fulfillmentModule.documentClient.send = originalFulfillmentSend as typeof fulfillmentModule.documentClient.send;
  }
});

test('terminal confirmation follows fulfillment and handles mail failures safely', async (t) => {
  const webhook = await import('./handler');
  const fulfillment = await import('../process-book-entry-actions/handler');
  const originalWebhookSend = webhook.documentClient.send;
  const originalFulfillmentSend = fulfillment.documentClient.send;
  const originalSesSend = webhook.ses.send;
  const originalChargesList = webhook.stripe.charges.list;
  const originalFetch = globalThis.fetch;
  const signer = new Stripe('dummy', { apiVersion: '2024-04-10' as any });

  const setup = (email: string, linkedEntry = true) => {
    const entry: Record<string, any> = {
      id: 'entry-mail', status: 'pending', stripeSessionId: 'pi_mail', purchasedItems: [],
    };
    const transaction: Record<string, any> = {};
    const state = {
      sends: 0,
      receiptCalls: 0,
      mailError: null as Error | null,
      receiptError: null as Error | null,
      fulfillmentError: null as Error | null,
      body: '',
    };
    webhook.documentClient.send = (async (command: unknown) => {
      if (command instanceof GetCommand) {
        return { Item: command.input.TableName === 'BookEntry' ? entry : transaction.id ? transaction : undefined };
      }
      if (command instanceof PutCommand) {
        Object.assign(transaction, command.input.Item);
        return {};
      }
      if (command instanceof UpdateCommand) {
        if (command.input.TableName === 'BookEntry') {
          entry.status = 'confirmed';
          return {};
        }
        const expression = command.input.UpdateExpression || '';
        const values = command.input.ExpressionAttributeValues || {};
        if (expression.includes('SET confirmationEmailProcessingAt')) {
          if (transaction.confirmationEmailProcessingAt || transaction.confirmationEmailSentAt) {
            throw Object.assign(new Error('Already claimed'), { name: 'ConditionalCheckFailedException' });
          }
          transaction.confirmationEmailProcessingAt = values[':now'];
        } else if (expression.includes('SET confirmationEmailSentAt')) {
          transaction.confirmationEmailSentAt = values[':now'];
          delete transaction.confirmationEmailProcessingAt;
          delete transaction.confirmationEmailError;
        } else if (expression.includes('SET confirmationEmailError')) {
          transaction.confirmationEmailError = values[':error'];
          if (expression.includes('REMOVE confirmationEmailProcessingAt')) {
            delete transaction.confirmationEmailProcessingAt;
          }
        }
        return {};
      }
      throw new Error('Unexpected webhook command');
    }) as typeof webhook.documentClient.send;
    fulfillment.documentClient.send = (async () => {
      if (state.fulfillmentError) throw state.fulfillmentError;
      return { Item: entry };
    }) as typeof fulfillment.documentClient.send;
    webhook.stripe.charges.list = (async () => {
      state.receiptCalls++;
      if (state.receiptError) throw state.receiptError;
      return { data: [{ receipt_url: 'https://example.test/receipt' }] };
    }) as typeof webhook.stripe.charges.list;
    globalThis.fetch = (async () => new Response('', { status: 503 })) as typeof fetch;
    webhook.ses.send = (async (command: any) => {
      state.sends++;
      assert.equal(entry.status, 'confirmed');
      state.body = Buffer.from(command.input.RawMessage.Data).toString();
      if (state.mailError) throw state.mailError;
      return {};
    }) as typeof webhook.ses.send;

    const payload = JSON.stringify({
      id: 'evt_mail', object: 'event', type: 'payment_intent.succeeded',
      data: { object: {
        id: 'pi_mail', object: 'payment_intent', amount: 3000, currency: 'eur',
        metadata: { source: 'terminal', bookEntryId: linkedEntry ? entry.id : '', buyerMemberId: 'member-1', buyerEmail: email },
      } },
    });
    const event = {
      body: payload,
      headers: { 'stripe-signature': signer.webhooks.generateTestHeaderString({ payload, secret: 'whsec_terminal_test' }) },
    };
    return { entry, transaction, state, event };
  };

  try {
    await t.test('sends once after fulfillment, with a link when the attachment is unavailable', async () => {
      const { state, transaction, event } = setup('buyer@example.test');
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(state.sends, 1);
      assert.ok(transaction.confirmationEmailSentAt);
      assert.match(state.body, /https:\/\/example\.test\/receipt/);
      assert.doesNotMatch(state.body, /pièce jointe/);
    });

    await t.test('records an invalid address without affecting the confirmed sale', async () => {
      const { state, entry, transaction, event } = setup('invalid-address');
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(entry.status, 'confirmed');
      assert.equal(transaction.confirmationEmailError, 'Invalid buyer email');
      assert.equal(state.sends, 0);
      assert.equal(state.receiptCalls, 0);
    });

    await t.test('records a missing member email without affecting the confirmed sale', async () => {
      const { state, entry, transaction, event } = setup('');
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(entry.status, 'confirmed');
      assert.equal(transaction.confirmationEmailError, 'Missing buyer email');
      assert.equal(state.sends, 0);
    });

    await t.test('does not send if fulfillment fails', async () => {
      const { state, event } = setup('buyer@example.test');
      state.fulfillmentError = new Error('Fulfillment unavailable');
      assert.equal((await webhook.handler(event)).statusCode, 500);
      assert.equal(state.sends, 0);
    });

    await t.test('does not confirm a terminal payment without a linked sale', async () => {
      const { state, event } = setup('buyer@example.test', false);
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(state.sends, 0);
    });

    await t.test('allows a Stripe webhook retry if receipt lookup fails before sending', async () => {
      const { state, transaction, event } = setup('buyer@example.test');
      state.receiptError = new Error('Stripe unavailable');
      assert.equal((await webhook.handler(event)).statusCode, 500);
      assert.equal(transaction.confirmationEmailProcessingAt, undefined);
      state.receiptError = null;
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(state.sends, 1);
    });

    await t.test('keeps the claim when SES delivery is uncertain', async () => {
      const { state, transaction, event } = setup('buyer@example.test');
      state.mailError = new Error('Network timeout');
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.ok(transaction.confirmationEmailProcessingAt);
      assert.equal(transaction.confirmationEmailError, 'Network timeout');
      state.mailError = null;
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(state.sends, 1);
    });

    await t.test('retries a rejected throttled SES request without rolling back the sale', async () => {
      const { state, entry, transaction, event } = setup('buyer@example.test');
      state.mailError = Object.assign(new Error('Throttled'), { $metadata: { httpStatusCode: 429 } });
      assert.equal((await webhook.handler(event)).statusCode, 500);
      assert.equal(entry.status, 'confirmed');
      assert.equal(transaction.confirmationEmailProcessingAt, undefined);
      state.mailError = null;
      assert.equal((await webhook.handler(event)).statusCode, 200);
      assert.equal(state.sends, 2);
      assert.ok(transaction.confirmationEmailSentAt);
    });
  } finally {
    webhook.documentClient.send = originalWebhookSend;
    fulfillment.documentClient.send = originalFulfillmentSend;
    webhook.ses.send = originalSesSend;
    webhook.stripe.charges.list = originalChargesList;
    globalThis.fetch = originalFetch;
  }
});