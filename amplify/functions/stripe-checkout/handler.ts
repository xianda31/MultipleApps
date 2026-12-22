/**
 * Lambda Stripe Checkout Handler
 * ⚠️ SÉCURITÉ CRITIQUE ⚠️
 * // force redeploy 2026-04-09c   
 * Cette Lambda est le cœur sécurisé du système.
 * TOUT est validé ici, jamais au client.
 */  

import Stripe from 'stripe';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);

// Variables d'environnement
const SALE_ITEM_TABLE = process.env['SALE_ITEM_TABLE_NAME'];
const BOOK_ENTRY_TABLE = process.env['BOOK_ENTRY_TABLE_NAME'];
const STRIPE_TRANSACTION_TABLE = process.env['STRIPE_TRANSACTION_TABLE_NAME'];
const STRIPE_SECRET_KEY = process.env['STRIPE_SECRET_KEY'];
const STRIPE_LIVE_SECRET_KEY = process.env['STRIPE_LIVE_SECRET_KEY'];
const STRIPE_PUBLISHABLE_KEY = process.env['STRIPE_PUBLISHABLE_KEY'];

export const stripe = new Stripe(STRIPE_SECRET_KEY || 'dummy', {
  apiVersion: '2024-04-10' as any,
});

// Only initialize live client if the key looks like a real Stripe key (sk_live_ or rk_live_)
const isValidLiveKey = !!STRIPE_LIVE_SECRET_KEY && /^[sr]k_live_/.test(STRIPE_LIVE_SECRET_KEY);
const stripeLive = isValidLiveKey
  ? new Stripe(STRIPE_LIVE_SECRET_KEY!, { apiVersion: '2024-04-10' as any })
  : null;
if (!isValidLiveKey) {
  console.warn('[stripe] STRIPE_LIVE_SECRET_KEY absent or invalid — live requests fall back to STRIPE_SECRET_KEY');
}

type StripeEnvironment = 'test' | 'live';

function getHeader(event: any, name: string): string {
  const headers = event?.headers || {};
  const target = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === target);
  return String(entry?.[1] || '');
}

function resolveStripeReadEnvironment(event: any): StripeEnvironment {
  const requested = getHeader(event, 'x-stripe-environment').toLowerCase();
  return requested === 'live' ? 'live' : 'test';
}

function getStripeForReadOnly(event: any): { client: Stripe; environment: StripeEnvironment } {
  const environment = resolveStripeReadEnvironment(event);
  if (environment === 'live') {
    if (!stripeLive) {
      return { client: stripe, environment };
    }
    return { client: stripeLive, environment };
  }
  return { client: stripe, environment };
}

interface CheckoutRequest {
  productIds: string[];
  quantities: number[];
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string;
  debtAmountCents?: number;  // Montant de dette optionnel (en centimes)
  assetAmountCents?: number;  // Montant d'avoir optionnel (en centimes)
  discountAmountCents?: number; // Ristourne staff uniquement (mode offline QR)
  memberName?: string;  // Nom du membre (pour traçabilité)
  memberFirstName?: string; // Prénom du membre (pour le mail de confirmation)
  buyerMemberId?: string; // DynamoDB Member ID (pour traçabilité)
  bookEntryId?: string;  // ID du BookEntry créé avant navigation (BookEntry-first)
  season?: string; // saison comptable
  date?: string; // date ISO YYYY-MM-DD
}

/**
 * Vérifie si l'appelant est un staff (Admin/Editor/System) via les claims Cognito
 */
function isStaffCaller(event: any): boolean {
  const ALLOWED = ['Administrateur', 'Editeur', 'Systeme'];

  // Strategy 1: read groups directly from the raw JWT payload in Authorization header.
  // API GW has already verified the signature — safe to just decode.
  const authHeader: string = event.headers?.authorization || event.headers?.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (token) {
    try {
      const payloadB64 = token.split('.')[1];
      const payloadJson = Buffer.from(payloadB64, 'base64url').toString('utf8');
      const payload = JSON.parse(payloadJson);
      const jwtGroups: string[] = Array.isArray(payload['cognito:groups']) ? payload['cognito:groups'] : [];
      if (jwtGroups.some((g: string) => ALLOWED.includes(g))) return true;
      // JWT decoded but group not found — log and fall through to claims strategy
      console.warn('[isStaffCaller] JWT groups not allowed:', jwtGroups, '| payload keys:', Object.keys(payload));
    } catch (e) {
      console.warn('[isStaffCaller] JWT decode failed:', e);
    }
  }

  // Strategy 2: API GW parsed claims (fallback)
  const claims =
    event.requestContext?.authorizer?.jwt?.claims ||
    event.requestContext?.authorizer?.claims ||
    {};
  const rawGroups = claims['cognito:groups'] ?? '';
  let groups: string[];
  if (Array.isArray(rawGroups)) {
    groups = rawGroups;
  } else if (typeof rawGroups === 'string' && rawGroups.startsWith('[')) {
    try { groups = JSON.parse(rawGroups); } catch { groups = []; }
  } else {
    groups = String(rawGroups).split(/[\s,]+/).map((g: string) => g.trim()).filter(Boolean);
  }

  const result = groups.some((g: string) => ALLOWED.includes(g));
  if (!result) {
    console.warn('[isStaffCaller] REFUSED — claims groups:', groups, '| raw:', JSON.stringify(rawGroups),
      '| all claims:', JSON.stringify(claims), '| auth header present:', !!token);
  }
  return result;
}

/**
 * Valide et récupère les produits depuis la DB
 * C'est LA fonction critique qui empêche la manipulation des prix
 */
async function getValidatedProducts(
  productIds: string[],
  quantities: number[]
): Promise<Array<{ product: any; quantity: number; price: number }>> {
  if (!SALE_ITEM_TABLE) {
    throw new Error('SALE_ITEM_TABLE_NAME not configured');
  }
  
  // Valider que les IDs et quantités matchent
  if (productIds.length !== quantities.length) {
    throw new Error('Mismatch between product IDs and quantities');
  }

  // Valider les quantités
  for (const qty of quantities) {
    if (qty <= 0 || qty > 100) {
      throw new Error(`Invalid quantity: ${qty}`);
    }
  }

  const validatedItems: Array<{ product: any; quantity: number; price: number }> = [];

  for (let i = 0; i < productIds.length; i++) {
    const productId = productIds[i];
    const result = await docClient.send(new GetCommand({
      TableName: SALE_ITEM_TABLE!,
      Key: { id: productId },
    }));
    
    const product = result.Item;
    if (!product) {
      throw new Error(`Produit non trouvé: ${productId}`);
    }
    if (!product.active) {
      throw new Error(`Produit inactif: ${productId}`);
    }
    if (!product.stripeEnabled) {
      throw new Error(`Produit non disponible en ligne: ${productId}`);
    }

    // Valider et convertir le prix
    const priceEur = parseFloat(product.price);
    if (isNaN(priceEur) || priceEur < 0) {
      throw new Error(`Invalid product price for ${productId}: ${product.price} (parsed as ${priceEur})`);
    }
    
    const priceCents = Math.round(priceEur * 100);
    if (!Number.isInteger(priceCents) || priceCents < 0) {
      throw new Error(`Invalid price conversion for ${productId}: ${priceEur}€ = ${priceCents}¢ (invalid)`);
    }
    
    // price est en euros dans DynamoDB (ex: 5.00 = 5,00€)
    validatedItems.push({
      product,
      quantity: quantities[i],
      price: priceCents, // convertir en centimes pour Stripe
    });
  }

  return validatedItems;
}

/**
/**
 * Handler principal: Route vers checkout, receipt ou payout-lookup selon le path
 */
export async function handler(event: any): Promise<any> {
  const path = event.rawPath || event.path || '';
  if (path.endsWith('/associate-book-entry')) {
    return handleAssociateBookEntry(event);
  }
  if (path.endsWith('/mark-processed')) {
    return handleMarkProcessed(event);
  }
  if (path.endsWith('/cancel')) {
    return handleCancelCheckout(event);
  }
  if (path.endsWith('/force-abandon')) {
    return handleForceAbandonCheckout(event);
  }
  if (path.endsWith('/receipt')) {
    return handleReceipt(event);
  }
  if (path.endsWith('/webhook-health')) {
    return handleWebhookHealth(event);
  }
  if (path.endsWith('/payout-lookup')) {
    return handlePayoutLookup(event);
  }
  if (path.endsWith('/payment-disposition')) {
    return handlePaymentDisposition(event);
  }
  if (path.endsWith('/payout-list')) {
    return handlePayoutList(event);
  }
  if (path.endsWith('/terminal-payment-intent')) {
    return handleTerminalPaymentIntent(event);
  }
  if (path.endsWith('/refundable-charges')) {
    return handleRefundableCharges(event);
  }
  if (path.endsWith('/refund')) {
    return handleCreateRefund(event);
  }
  return handleCheckout(event);
}

async function handleAssociateBookEntry(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
  if (!BOOK_ENTRY_TABLE || !STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Checkout association is not configured' }) };
  }

  let body: any;
  try {
    body = typeof event.body === 'string' ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON body' }) };
  }

  const { sessionId, bookEntryId } = body;
  if (!sessionId || typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Valid sessionId is required' }) };
  }
  if (!bookEntryId || typeof bookEntryId !== 'string') {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'bookEntryId is required' }) };
  }

  try {
    const [session, bookEntryResult] = await Promise.all([
      stripe.checkout.sessions.retrieve(sessionId),
      docClient.send(new GetCommand({ TableName: BOOK_ENTRY_TABLE, Key: { id: bookEntryId } })),
    ]);
    const bookEntry = bookEntryResult.Item;
    if (!bookEntry || bookEntry.status !== 'pending') {
      return { statusCode: 409, headers: CORS, body: JSON.stringify({ error: 'Pending BookEntry not found' }) };
    }

    const expectedStripeTag = `stripe:${sessionId.slice(-12)}`;
    if (bookEntry.stripeTag !== expectedStripeTag) {
      return { statusCode: 409, headers: CORS, body: JSON.stringify({ error: 'BookEntry does not match checkout session' }) };
    }

    const claims = event.requestContext?.authorizer?.jwt?.claims || event.requestContext?.authorizer?.claims || {};
    const callerEmail = String(claims.email || '').trim().toLowerCase();
    const stripeEmail = String(session.customer_email || session.customer_details?.email || '').trim().toLowerCase();
    if (callerEmail && stripeEmail && callerEmail !== stripeEmail) {
      return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Forbidden: checkout does not belong to current user' }) };
    }

    await docClient.send(new UpdateCommand({
      TableName: BOOK_ENTRY_TABLE,
      Key: { id: bookEntryId },
      UpdateExpression: 'SET stripeSessionId = :sessionId, updatedAt = :now',
      ConditionExpression: '#status = :pending',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':sessionId': sessionId,
        ':pending': 'pending',
        ':now': new Date().toISOString(),
      },
    }));

    return { statusCode: 200, headers: CORS, body: JSON.stringify({ ok: true, sessionId, bookEntryId }) };
  } catch (error: any) {
    console.error('[stripe-associate-book-entry] ERROR:', error?.message || error);
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Failed to associate BookEntry' }) };
  }
}

/**
 * Marque une StripeTransaction comme traitée côté backend.
 * Route protégée UserPool (utilisateur connecté requis).
 */
async function handleMarkProcessed(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!STRIPE_TRANSACTION_TABLE) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_TRANSACTION_TABLE_NAME not configured' }) };
  }

  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  let bodyObj: any;
  try {
    bodyObj = typeof event.body === 'string' ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON body' }) };
  }

  const sessionId = bodyObj.sessionId;
  if (!sessionId || typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Valid sessionId is required' }) };
  }

  const claims = event.requestContext?.authorizer?.jwt?.claims || event.requestContext?.authorizer?.claims || {};
  const callerEmail = String(claims.email || '').trim().toLowerCase();

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.payment_status !== 'paid') {
      return {
        statusCode: 409,
        headers: CORS,
        body: JSON.stringify({ error: 'Session not paid yet' }),
      };
    }

    const stripeEmail = String(session.customer_email || session.customer_details?.email || '').trim().toLowerCase();
    if (callerEmail && stripeEmail && callerEmail !== stripeEmail) {
      return {
        statusCode: 403,
        headers: CORS,
        body: JSON.stringify({ error: 'Forbidden: checkout does not belong to current user' }),
      };
    }

    // SessionId is the PK of StripeTransaction (id=session.id) in webhook persistence.
    const existing = await docClient.send(new GetCommand({
      TableName: STRIPE_TRANSACTION_TABLE,
      Key: { id: sessionId },
    }));

    if (!existing.Item) {
      // Non-bloquant: le webhook peut arriver juste après le retour frontend.
      return {
        statusCode: 200,
        headers: CORS,
        body: JSON.stringify({ ok: true, pendingWebhook: true }),
      };
    }

    await docClient.send(new UpdateCommand({
      TableName: STRIPE_TRANSACTION_TABLE,
      Key: { id: sessionId },
      UpdateExpression: 'SET #processed = :processed, updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#processed': 'processed',
      },
      ExpressionAttributeValues: {
        ':processed': true,
        ':updatedAt': new Date().toISOString(),
      },
    }));

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({ ok: true, sessionId }),
    };
  } catch (error: any) {
    console.error('[stripe-mark-processed] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to mark transaction processed' }),
    };
  }
}

/**
 * Santé des webhooks Stripe sur les 7 derniers jours.
 * Source: Stripe Events API + pending_webhooks.
 */
async function handleWebhookHealth(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!isStaffCaller(event)) {
    return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Admin required' }) };
  }
  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  try {
    const { client, environment } = getStripeForReadOnly(event);
    const sinceWebhook = Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60;
    const sincePayments = Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60;
    const trackedTypes: Stripe.Event.Type[] = [
      'checkout.session.completed',
      'payment_intent.succeeded',
      'payment_intent.payment_failed',
      'payment_intent.canceled',
      'payment_intent.requires_action',
      'checkout.session.expired',
    ];

    const events = await client.events.list({
      types: trackedTypes,
      created: { gte: sinceWebhook },
      limit: 100,
    });

    const items = events.data
      .sort((a, b) => b.created - a.created)
      .map((e) => ({
        id: e.id,
        type: e.type,
        created: new Date(e.created * 1000).toISOString(),
        pendingWebhooks: e.pending_webhooks,
        status: e.pending_webhooks > 0 ? 'pending' : 'delivered',
      }));

    const pendingCount = items.filter((i) => i.pendingWebhooks > 0).length;

    // Événements PI pour récupérer la dernière mise à jour métier de chaque tentative
    const paymentIntentEvents = await client.events.list({
      types: [
        'payment_intent.succeeded',
        'payment_intent.payment_failed',
        'payment_intent.canceled',
        'payment_intent.requires_action',
        'charge.refunded',
      ],
      created: { gte: sincePayments },
      limit: 100,
    });

    const lastEventByPaymentIntent = new Map<string, number>();
    for (const ev of paymentIntentEvents.data) {
      const obj = ev.data.object as any;
      const piIdFromPaymentIntentObject = typeof obj?.id === 'string' && obj.id.startsWith('pi_') ? obj.id : null;
      const piIdFromChargeObject = typeof obj?.payment_intent === 'string' && obj.payment_intent.startsWith('pi_')
        ? obj.payment_intent
        : null;
      const piId = piIdFromPaymentIntentObject || piIdFromChargeObject;
      if (!piId) continue;
      const current = lastEventByPaymentIntent.get(piId) || 0;
      if (ev.created > current) {
        lastEventByPaymentIntent.set(piId, ev.created);
      }
    }

    // Snapshot des PaymentIntents (vision proche du Dashboard Payments Stripe)
    const paymentIntents = await client.paymentIntents.list({
      created: { gte: sincePayments },
      limit: 100,
      expand: ['data.latest_charge'],
    });

    const paymentAttempts = await Promise.all(paymentIntents.data.map(async (pi) => {
      const latestCharge = pi.latest_charge as Stripe.Charge | null;
      const refunded = !!(latestCharge?.refunded || (latestCharge?.amount_refunded || 0) > 0);

      let buyerName: string | null = pi.metadata?.['memberName'] || null;
      let customerEmail: string | null = pi.receipt_email || pi.metadata?.['customerEmail'] || null;

      try {
        const sessions = await client.checkout.sessions.list({ payment_intent: pi.id, limit: 1 });
        const session = sessions.data?.[0] || null;
        if (session) {
          buyerName =
            session.metadata?.['memberName'] ||
            session.customer_details?.name ||
            buyerName;
          customerEmail =
            session.customer_details?.email ||
            session.customer_email ||
            customerEmail;
        }
      } catch {
        // Certaines tentatives ne viennent pas de Checkout (ex: Terminal), fallback metadata/charge.
      }

      if (!buyerName) {
        buyerName = latestCharge?.billing_details?.name || null;
      }

      const lastStatusEpoch = lastEventByPaymentIntent.get(pi.id) || pi.created;

      return {
        id: pi.id,
        amountCents: pi.amount || 0,
        currency: (pi.currency || 'eur').toUpperCase(),
        status: pi.status,
        refunded,
        created: new Date(pi.created * 1000).toISOString(),
        updatedAt: new Date(lastStatusEpoch * 1000).toISOString(),
        buyerName,
        customerEmail,
      };
    }));

    paymentAttempts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const paymentSummary = {
      succeeded: paymentAttempts.filter((p) => p.status === 'succeeded').length,
      canceled: paymentAttempts.filter((p) => p.status === 'canceled').length,
      incomplete: paymentAttempts.filter((p) =>
        ['requires_payment_method', 'requires_confirmation', 'requires_action', 'processing', 'requires_capture'].includes(p.status)
      ).length,
      refunded: paymentAttempts.filter((p) => p.refunded).length,
    };

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        windowDays: 7,
        totalEvents: items.length,
        pendingEvents: pendingCount,
        deliveredEvents: items.length - pendingCount,
        stripeEnvironment: environment,
        status: pendingCount > 0 ? 'warning' : 'ok',
        events: items.slice(0, 20),
        paymentSummary,
        paymentAttempts: paymentAttempts.slice(0, 20),
      }),
    };
  } catch (error: any) {
    console.error('[webhook-health] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to load webhook health: ' + (error?.message || 'unknown') }),
    };
  }
}

/**
 * Récupère le receipt_url Stripe à partir d'un sessionId
 */
async function handleReceipt(event: any): Promise<any> {
  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  try {
    let bodyObj: any;
    if (typeof event.body === 'string') {
      bodyObj = JSON.parse(event.body);
    } else if (typeof event.body === 'object' && event.body !== null) {
      bodyObj = event.body;
    } else {
      bodyObj = {};
    }

    const sessionId = bodyObj.sessionId;
    if (!sessionId || typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Invalid sessionId' }) };
    }

    // Retrieve session → payment_intent → latest_charge → receipt_url
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent.latest_charge'],
    });

    const pi = session.payment_intent as Stripe.PaymentIntent | null;
    const charge = pi?.latest_charge as Stripe.Charge | null;
    const receiptUrl = charge?.receipt_url || null;

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ data: { receiptUrl } }),
    };
  } catch (error: any) {
    console.error('[stripe-receipt] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ error: 'Failed to retrieve receipt' }),
    };
  }
}

/**
 * Force l'abandon d'une session de paiement en attente de finalisation 3D Secure.
 * Annule le PaymentIntent et marque la StripeTransaction comme 'abandoned'.
 * Route non protégée (l'utilisateur peut forcer l'abandon après timeout).
 */
async function handleForceAbandonCheckout(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  if (!STRIPE_TRANSACTION_TABLE) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_TRANSACTION_TABLE_NAME not configured' }) };
  }

  let bodyObj: any;
  try {
    bodyObj = typeof event.body === 'string' ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON body' }) };
  }

  const sessionId = bodyObj.sessionId;
  if (!sessionId || typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Valid sessionId is required' }) };
  }

  try {
    // Récupérer la session Stripe avec son PaymentIntent associé
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const paymentIntentId = session.payment_intent as string | null;

    // Ne pas forcer l'abandon si le paiement est déjà confirmé
    if (session.payment_status === 'paid') {
      return {
        statusCode: 409,
        headers: CORS,
        body: JSON.stringify({ error: 'Session already paid; cannot be abandoned' }),
      };
    }

    // Annuler le PaymentIntent si présent
    if (paymentIntentId) {
      try {
        await stripe.paymentIntents.cancel(paymentIntentId);
        console.log(`[force-abandon] PaymentIntent ${paymentIntentId} cancelled`);
      } catch (err: any) {
        // Si déjà annulé ou traité, continuer quand même
        if (err?.code !== 'payment_intent_unexpected_state') {
          console.error(`[force-abandon] Failed to cancel PaymentIntent ${paymentIntentId}:`, err?.message);
        }
      }
    }

    // Marquer la StripeTransaction comme 'abandoned' en DynamoDB
    const now = new Date().toISOString();
    try {
      await docClient.send(new UpdateCommand({
        TableName: STRIPE_TRANSACTION_TABLE,
        Key: { id: sessionId },
        UpdateExpression: 'SET #status = :status, abandonedAt = :abandonedAt, updatedAt = :updatedAt',
        ExpressionAttributeNames: {
          '#status': 'status',
        },
        ExpressionAttributeValues: {
          ':status': 'abandoned',
          ':abandonedAt': now,
          ':updatedAt': now,
        },
      }));
      console.log(`[force-abandon] StripeTransaction ${sessionId} marked as abandoned`);
    } catch (dbErr: any) {
      console.warn(`[force-abandon] Could not update StripeTransaction (non-blocking):`, dbErr?.message);
    }

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        ok: true,
        sessionId,
        message: 'Session abandoned successfully'
      }),
    };
  } catch (error: any) {
    console.error('[force-abandon] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to abandon session' }),
    };
  }
}

/**
 * Annule un checkout en cours et supprime le BookEntry précréé.
 * Route protégée UserPool (utilisateur connecté requis).
 */
async function handleCancelCheckout(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!BOOK_ENTRY_TABLE) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'BOOK_ENTRY_TABLE_NAME not configured' }) };
  }

  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  let bodyObj: any;
  try {
    bodyObj = typeof event.body === 'string' ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON body' }) };
  }

  const bookEntryId = bodyObj.bookEntryId;
  const sessionId = bodyObj.sessionId;

  if (!bookEntryId || typeof bookEntryId !== 'string') {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'bookEntryId is required' }) };
  }
  if (!sessionId || typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Valid sessionId is required' }) };
  }

  const claims = event.requestContext?.authorizer?.jwt?.claims || event.requestContext?.authorizer?.claims || {};
  const callerEmail = String(claims.email || '').trim().toLowerCase();

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);

    // Si Stripe indique paiement confirmé, on refuse la suppression comptable.
    if (session.payment_status === 'paid') {
      return {
        statusCode: 409,
        headers: CORS,
        body: JSON.stringify({ error: 'Session already paid; BookEntry cannot be cancelled' }),
      };
    }

    // Garde-fou: si email présent côté Stripe et côté token, il doit correspondre.
    const stripeEmail = String(session.customer_email || session.customer_details?.email || '').trim().toLowerCase();
    if (callerEmail && stripeEmail && callerEmail !== stripeEmail) {
      return {
        statusCode: 403,
        headers: CORS,
        body: JSON.stringify({ error: 'Forbidden: checkout does not belong to current user' }),
      };
    }

    await docClient.send(new DeleteCommand({
      TableName: BOOK_ENTRY_TABLE,
      Key: { id: bookEntryId },
    }));

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({ ok: true, deletedBookEntryId: bookEntryId }),
    };
  } catch (error: any) {
    console.error('[stripe-cancel] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to cancel checkout' }),
    };
  }
}

/**
 * Crée une session Stripe Checkout sécurisée
 */
async function handleCheckout(event: any): Promise<any> {
  if (!SALE_ITEM_TABLE) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'SALE_ITEM_TABLE_NAME env var not configured' }),
    };
  }
  
  if (!STRIPE_SECRET_KEY) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'STRIPE_SECRET_KEY env var not configured' }),
    };
  }
  
  try {
    // Parser le body - gérer plusieurs formats possibles
    let request: CheckoutRequest;
    try {
      let bodyObj: any;
      
      // Format 1: event.body est une string JSON
      if (typeof event.body === 'string') {
        bodyObj = JSON.parse(event.body);
      }
      // Format 2: event.body est déjà un objet
      else if (typeof event.body === 'object' && event.body !== null) {
        bodyObj = event.body;
      }
      // Format 3: Les paramètres sont directement sur event (certaines setups Amplify)
      else if (event.productIds) {
        bodyObj = {
          productIds: event.productIds,
          quantities: event.quantities,
          successUrl: event.successUrl,
          cancelUrl: event.cancelUrl,
          customerEmail: event.customerEmail,
          debtAmountCents: event.debtAmountCents,
          assetAmountCents: event.assetAmountCents,
          memberName: event.memberName,
          memberFirstName: event.memberFirstName,
          buyerMemberId: event.buyerMemberId,
          bookEntryId: event.bookEntryId,
          season: event.season,
          date: event.date,
        };
      }
      // Format 4: JSON string fallback
      else {
        bodyObj = JSON.parse(JSON.stringify(event));
      }
      
      request = bodyObj || {};
    } catch (parseError: any) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: 'Invalid JSON body: ' + parseError.message }),
      };
    }

    // Valider les URLs de redirection
    if (!isValidUrl(request.successUrl) || !isValidUrl(request.cancelUrl)) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: 'Invalid redirect URLs' }),
      };
    }

    // Valider email si fourni
    if (request.customerEmail && !isValidEmail(request.customerEmail)) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: 'Invalid email' }),
      };
    }

    // 🔒 VALIDATION CRITIQUE: Récupérer les vrais produits et prix depuis la DB
    const validatedItems = await getValidatedProducts(
      request.productIds,
      request.quantities
    );

    if (validatedItems.length === 0) {
      return {
        statusCode: 400,
        body: JSON.stringify({ error: 'No valid items in cart' }),
      };
    }

    // 🔒 Construire les line items pour Stripe (avec prix vérifiés)
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = validatedItems.map(item => {
      const unitAmount = item.price;
      
      // Valider que le prix est positif
      if (unitAmount <= 0) {
        throw new Error(`Invalid product price: ${unitAmount}¢ (must be > 0)`);
      }
      
      return {
        price_data: {
          currency: 'eur',
          product_data: {
            name: item.product.name || item.product.description || item.product.id,
            metadata: {
              productId: item.product.id,
              account: item.product.account,
            },
          },
          unit_amount: unitAmount,
        },
        quantity: item.quantity,
      };
    });

    // Valider et normaliser debt/asset/discount amounts
    const debtValue = request.debtAmountCents;
    const assetValue = request.assetAmountCents;
    const discountValue = request.discountAmountCents;

    const debtAmountCents = (debtValue && typeof debtValue === 'number' && debtValue > 0)
      ? Math.floor(debtValue)
      : 0;
    const assetAmountCents = (assetValue && typeof assetValue === 'number' && assetValue > 0)
      ? Math.floor(assetValue)
      : 0;
    // 🔒 Ristourne acceptée uniquement pour les staff authentifiés
    let discountAmountCents = 0;
    if (discountValue && typeof discountValue === 'number' && discountValue > 0) {
      if (!isStaffCaller(event)) {
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Discount not allowed for non-staff purchases' }),
        };
      }
      discountAmountCents = Math.floor(discountValue);
    }

    if (debtAmountCents < 0 || !Number.isInteger(debtAmountCents)) {
      throw new Error(`Invalid debtAmountCents: ${debtAmountCents}`);
    }
    if (assetAmountCents < 0 || !Number.isInteger(assetAmountCents)) {
      throw new Error(`Invalid assetAmountCents: ${assetAmountCents}`);
    }
    if (discountAmountCents < 0 || !Number.isInteger(discountAmountCents)) {
      throw new Error(`Invalid discountAmountCents: ${discountAmountCents}`);
    }

    // Ajouter la dette en tant que line item séparé si présent
    if (debtAmountCents > 0) {
      lineItems.push({
        price_data: {
          currency: 'eur',
          product_data: {
            name: `Règlement de dette - ${request.memberName || 'Membre'}`,
            metadata: {
              type: 'debt_payment',
              memberName: request.memberName || '',
            },
          },
          unit_amount: debtAmountCents,
        },
        quantity: 1,
      });
    }

    // ⚠️ Stripe n'accepte PAS les montants négatifs dans unit_amount!
    // Pour déduire avoir + ristourne, on crée UN SEUL coupon Stripe combiné
    let combinedCouponId: string | undefined;
    const totalBonusCents = assetAmountCents + discountAmountCents;
    if (totalBonusCents > 0) {
      const couponName = discountAmountCents > 0 && assetAmountCents > 0
        ? `Avoir + Ristourne - ${request.memberName || 'Membre'}`
        : discountAmountCents > 0
          ? `Ristourne - ${request.memberName || 'Membre'}`
          : `Avoir retenu - ${request.memberName || 'Membre'}`;
      const coupon = await stripe.coupons.create({
        amount_off: totalBonusCents,
        currency: 'eur',
        duration: 'once',
        name: couponName,
      });
      combinedCouponId = coupon.id;
    }

    // Calculer le montant total validé
    const totalAmountCents = validatedItems.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0
    ) + debtAmountCents - assetAmountCents - discountAmountCents;

    // Valider le montant total
    if (totalAmountCents < 0) {
      throw new Error(`Invalid total amount (negative): ${totalAmountCents}¢`);
    }
    if (!Number.isInteger(totalAmountCents)) {
      throw new Error(`Invalid total amount (not integer): ${totalAmountCents}¢`);
    }

    // 🔒 Créer la session Stripe
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      payment_method_types: ['card'],
      line_items: lineItems,
      mode: 'payment',
      success_url: `${request.successUrl}${request.successUrl.includes('?') ? '&' : '?'}session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: request.cancelUrl,
      customer_email: request.customerEmail,
      metadata: {
        userId: event.requestContext?.authorizer?.claims?.sub || 'guest',
        totalAmount: totalAmountCents.toString(),
        productCount: validatedItems.length.toString(),
        memberName: request.memberName || '',
        memberFirstName: request.memberFirstName || '',
        debtAmountCents: debtAmountCents.toString(),
        assetAmountCents: assetAmountCents.toString(),
        discountAmountCents: discountAmountCents.toString(),
        buyerMemberId: request.buyerMemberId || '',
        bookEntryId: request.bookEntryId || '',
        season: request.season || '',
        date: request.date || '',
        // stripeTag sera ajouté après création de la session (lié au sessionId)
      },
      automatic_tax: {
        enabled: false,
      },
    };
    
    // Appliquer le coupon combiné (avoir + ristourne) si présent
    if (combinedCouponId) {
      sessionParams.discounts = [{ coupon: combinedCouponId }];
    }

    const session = await stripe.checkout.sessions.create(sessionParams);

    // stripeTag dérivé du sessionId — calculé côté webhook via session.id.slice(-12)
    // (les sessions Stripe sont immutables après création, pas de sessions.update)

    // Retourner en réponse
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      body: JSON.stringify({
        data: {
          sessionId: session.id,
          sessionUrl: session.url,
          publishableKey: process.env['STRIPE_PUBLISHABLE_KEY'],
        },
      }),
    };
  } catch (error: any) {
    console.error('[stripe-checkout] ERROR:', error?.message || error);

    return {
      statusCode: 500,
      body: JSON.stringify({
        error: 'Checkout failed',
      }),
    };
  }
}

/**
 * Utilitaires de validation
 */
function isValidUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

/**
 * Liste les payouts Stripe récents (30 derniers jours, max 30)
 */
async function handlePayoutList(_event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }
  try {
    const event = _event;
    if (!isStaffCaller(event)) {
      return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Admin required' }) };
    }
    const { client, environment } = getStripeForReadOnly(event);
    const since = Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60; // 30 jours
    const payouts = await client.payouts.list({
      limit: 30,
      created: { gte: since },
    });
    const result = payouts.data.map(p => ({
      id: p.id,
      amountCents: p.amount,
      status: p.status,
      arrivalDate: new Date(p.arrival_date * 1000).toISOString().slice(0, 10),
      description: p.description || null,
      automatic: p.automatic,
    }));
    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({ payouts: result, stripeEnvironment: environment }),
    };
  } catch (error: any) {
    console.error('[payout-list] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to list payouts: ' + (error?.message || 'unknown') }),
    };
  }
}

/**
 * Contrôle Stripe final avant suppression d'une écriture locale.
 * L'absence d'une StripeTransaction locale n'est volontairement jamais assimilée
 * à un abandon : Stripe reste l'autorité sur le statut du paiement.
 */
async function handlePaymentDisposition(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
  if (!isStaffCaller(event)) {
    return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Admin required' }) };
  }

  let body: any;
  try {
    body = typeof event.body === 'string' ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON body' }) };
  }

  const paymentReferenceId = body.paymentReferenceId;
  if (
    typeof paymentReferenceId !== 'string' ||
    (!paymentReferenceId.startsWith('cs_') && !paymentReferenceId.startsWith('pi_'))
  ) {
    return {
      statusCode: 400,
      headers: CORS,
      body: JSON.stringify({ error: 'Valid paymentReferenceId is required' }),
    };
  }

  try {
    const { client } = getStripeForReadOnly(event);
    if (paymentReferenceId.startsWith('cs_')) {
      const session = await client.checkout.sessions.retrieve(paymentReferenceId);
      const safeToDelete = session.status === 'expired' && session.payment_status !== 'paid';
      return {
        statusCode: 200,
        headers: CORS,
        body: JSON.stringify({
          paymentReferenceId,
          stripeStatus: session.status || 'unknown',
          paymentStatus: session.payment_status || null,
          safeToDelete,
        }),
      };
    }

    const paymentIntent = await client.paymentIntents.retrieve(paymentReferenceId);
    const safeToDelete = paymentIntent.status === 'canceled';
    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        paymentReferenceId,
        stripeStatus: paymentIntent.status,
        paymentStatus: null,
        safeToDelete,
      }),
    };
  } catch (error: any) {
    console.error('[payment-disposition] Stripe verification failed:', error?.message || error);
    return {
      statusCode: 502,
      headers: CORS,
      body: JSON.stringify({ error: 'Stripe status could not be verified; deletion denied' }),
    };
  }
}

/**
 * Lookup payout Stripe : retourne les charges associées à un payout
 * ⚠️ Admin-only — vérifié par la route API Gateway (userPoolAuthorizer)
 */
async function handlePayoutLookup(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!isStaffCaller(event)) {
    return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Admin required' }) };
  }
  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  try {
    const { client, environment } = getStripeForReadOnly(event);
    let bodyObj: any = {};
    if (typeof event.body === 'string') bodyObj = JSON.parse(event.body);
    else if (event.body) bodyObj = event.body;

    const payoutId = bodyObj.payoutId;
    if (!payoutId || typeof payoutId !== 'string' || !payoutId.startsWith('po_')) {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid payoutId (expected po_...)' }) };
    }

    // Expand omis volontairement : l’expand nested sur le filtre payout déclenche un StripeAPIError
    let btList: Stripe.ApiList<Stripe.BalanceTransaction>;
    try {
      btList = await client.balanceTransactions.list({
        payout: payoutId,
        limit: 100,
      });
    } catch (_stripeErr: any) {
      console.warn(`[payout-lookup] balanceTransactions.list({payout}) failed for ${payoutId} — falling back to manual mode. HTTP ${_stripeErr?.statusCode} (requestId: ${_stripeErr?.raw?.requestId ?? _stripeErr?.requestId}, type: ${_stripeErr?.raw?.type ?? _stripeErr?.type})`);
      return {
        statusCode: 200,
        headers: CORS,
        body: JSON.stringify({
          payoutId,
          isManual: true,
          totalGrossCents: 0,
          totalFeesCents: 0,
          totalNetCents: 0,
          charges: [],
        }),
      };
    }

    const chargeItems = btList.data.filter((bt: any) => bt.type === 'charge');
    const refundItems = btList.data.filter((bt: any) => bt.type === 'refund');

    // Pour chaque charge, résoudre le stripeTag via la checkout session (session.id.slice(-12))
    // car les metadata PaymentIntent sont vides (stripeTag calculé après création session)
    const charges = await Promise.all(chargeItems.map(async (bt: any) => {
      // bt.source est un ID string (pas expandé) — récupérer la charge avec payment_intent
      const chargeId: string | null = typeof bt.source === 'string' ? bt.source : (bt.source as any)?.id || null;
      let stripeTag: string | null = null;
      let bookEntryId: string | null = null;

      if (chargeId) {
        try {
          const chargeObj = await client.charges.retrieve(chargeId, { expand: ['payment_intent'] });
          const pi = chargeObj?.payment_intent as Stripe.PaymentIntent | null;
          const meta = pi?.metadata || {};
          stripeTag = meta['stripeTag'] || null;
          bookEntryId = meta['bookEntryId'] || null;
          if (!stripeTag && pi?.id) {
            const sessions = await client.checkout.sessions.list({ payment_intent: pi.id, limit: 1 });
            if (sessions.data.length > 0) {
              const sessionId = sessions.data[0].id;
              stripeTag = `stripe:${sessionId.slice(-12)}`;
              bookEntryId = bookEntryId || sessions.data[0].metadata?.['bookEntryId'] || null;
            }
          }
        } catch (e) {
          console.warn(`[payout-lookup] Could not resolve charge ${chargeId}:`, e);
        }
      }

      return {
        chargeId,
        stripeTag,
        bookEntryId,
        grossCents: bt.amount,
        feesCents: bt.fee,
        netCents: bt.net,
      };
    }));

    // Pour chaque refund, résoudre le stripeTag de la charge originale
    const refunds = await Promise.all(refundItems.map(async (bt: any) => {
      const refund = bt.source as Stripe.Refund;
      const chargeId: string | null = typeof refund?.charge === 'string' ? refund.charge : (refund?.charge as any)?.id || null;
      let stripeTag: string | null = null;
      let bookEntryId: string | null = null;

      if (chargeId) {
        try {
          const chargeObj = await client.charges.retrieve(chargeId, { expand: ['payment_intent'] });
          const pi = chargeObj?.payment_intent as Stripe.PaymentIntent | null;
          const meta = pi?.metadata || {};
          stripeTag = meta['stripeTag'] || null;
          bookEntryId = meta['bookEntryId'] || null;
          if (!stripeTag && pi?.id) {
            const sessions = await client.checkout.sessions.list({ payment_intent: pi.id, limit: 1 });
            if (sessions.data.length > 0) {
              stripeTag = `stripe:${sessions.data[0].id.slice(-12)}`;
              bookEntryId = bookEntryId || sessions.data[0].metadata?.['bookEntryId'] || null;
            }
          }
        } catch (e) {
          console.warn(`[payout-lookup] Could not resolve charge for refund ${refund?.id}:`, e);
        }
      }

      return {
        refundId: refund?.id || null,
        chargeId,
        stripeTag,
        bookEntryId,
        amountCents: bt.amount,  // négatif côté balance Stripe, on garde le signe
        feesCents: bt.fee,
        netCents: bt.net,
        reason: refund?.reason || null,
      };
    }));

    const charges_final = charges;

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        payoutId,
        stripeEnvironment: environment,
        totalGrossCents: charges_final.reduce((s: number, c: any) => s + c.grossCents, 0),
        totalFeesCents: charges_final.reduce((s: number, c: any) => s + c.feesCents, 0),
        totalNetCents: charges_final.reduce((s: number, c: any) => s + c.netCents, 0)
                     + refunds.reduce((s: number, r: any) => s + r.netCents, 0),
        charges: charges_final,
        refunds,
      }),
    };
  } catch (error: any) {
    console.error('[payout-lookup] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to lookup payout: ' + (error?.message || 'unknown') }),
    };
  }
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * Crée un PaymentIntent Stripe pour le mode Terminal (TPE physique / card_present)
 * ⚠️ Réservé au staff — autentification Cognito obligatoire
 */
async function handleTerminalPaymentIntent(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!isStaffCaller(event)) {
    return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Staff authorization required' }) };
  }

  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  let body: any = {};
  try {
    body = typeof event.body === 'string' ? JSON.parse(event.body) : (event.body || {});
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON body' }) };
  }

  const { action, paymentIntentId: cancelId, amountCents, memberName, memberFirstName, buyerMemberId, buyerEmail, season, date, bookEntryId } = body;

  if (action === 'cleanup') {
    if (!BOOK_ENTRY_TABLE || !bookEntryId || typeof bookEntryId !== 'string'
        || !cancelId || typeof cancelId !== 'string') {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'bookEntryId and paymentIntentId required' }) };
    }
    try {
      const pi = await stripe.paymentIntents.retrieve(cancelId);
      if (pi.status !== 'canceled' || pi.metadata?.bookEntryId !== bookEntryId) {
        throw new Error('PaymentIntent is not canceled or does not match the entry');
      }
      const current = await docClient.send(new GetCommand({
        TableName: BOOK_ENTRY_TABLE, Key: { id: bookEntryId }, ConsistentRead: true,
      }));
      if (!current.Item) return { statusCode: 200, headers: CORS, body: JSON.stringify({ status: 'removed' }) };
      await docClient.send(new DeleteCommand({
        TableName: BOOK_ENTRY_TABLE,
        Key: { id: bookEntryId },
        ConditionExpression: '#status = :pending AND stripeSessionId = :intent',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':pending': 'pending', ':intent': cancelId },
      }));
      return { statusCode: 200, headers: CORS, body: JSON.stringify({ status: 'removed' }) };
    } catch (error: any) {
      if (error?.name === 'ConditionalCheckFailedException') {
        const current = await docClient.send(new GetCommand({
          TableName: BOOK_ENTRY_TABLE, Key: { id: bookEntryId }, ConsistentRead: true,
        }));
        if (!current.Item) return { statusCode: 200, headers: CORS, body: JSON.stringify({ status: 'removed' }) };
      }
      console.error('[terminal-payment-intent] Pending entry cleanup failed:', error);
      return { statusCode: 409, headers: CORS, body: JSON.stringify({ error: 'Pending entry cleanup not confirmed' }) };
    }
  }

  // ── Action : annulation d'un PaymentIntent en attente ──
  if (action === 'cancel') {
    if (!cancelId || typeof cancelId !== 'string') {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'paymentIntentId required for cancel' }) };
    }
    try {
      const pi = await stripe.paymentIntents.cancel(cancelId);
      return { statusCode: 200, headers: CORS, body: JSON.stringify({ status: pi.status }) };
    } catch (err: any) {
      // Déjà capturé ou annulé : ne pas traiter comme une erreur côté client
      if (err?.code === 'payment_intent_unexpected_state') {
        if (body.verifyExisting !== true) {
          return { statusCode: 200, headers: CORS, body: JSON.stringify({ status: 'already_processed' }) };
        }
        try {
          const current = await stripe.paymentIntents.retrieve(cancelId);
          return { statusCode: 200, headers: CORS, body: JSON.stringify({ status: current.status }) };
        } catch (retrieveError: any) {
          return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: retrieveError.message }) };
        }
      }
      return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: err.message }) };
    }
  }

  if (!amountCents || !Number.isInteger(amountCents) || amountCents <= 0) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'amountCents must be a positive integer' }) };
  }
  if (!memberName || typeof memberName !== 'string' || memberName.trim().length === 0) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'memberName is required' }) };
  }

  try {
    // Tag court pour réconciliation avec BookEntry (même pattern que online checkout)
    const stripeTag = `stripe:${Date.now().toString(36).toUpperCase().slice(-8)}`;

    const paymentIntent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: 'eur',
      payment_method_types: ['card_present'],
      capture_method: 'automatic',
      metadata: {
        memberName: memberName.trim(),
        memberFirstName: typeof memberFirstName === 'string' ? memberFirstName.trim() : '',
        buyerMemberId: buyerMemberId || '',
        buyerEmail: buyerEmail || '',
        season: season || '',
        date: date || '',
        stripeTag,
        bookEntryId: bookEntryId || '',
        source: 'terminal',
      },
    });

    if (bookEntryId) {
      if (!BOOK_ENTRY_TABLE) {
        await stripe.paymentIntents.cancel(paymentIntent.id).catch(() => undefined);
        throw new Error('BOOK_ENTRY_TABLE_NAME not configured');
      }
      try {
        await docClient.send(new UpdateCommand({
          TableName: BOOK_ENTRY_TABLE,
          Key: { id: bookEntryId },
          UpdateExpression: 'SET stripeSessionId = :paymentIntentId, stripeTag = :stripeTag, updatedAt = :now',
          ConditionExpression: '#status = :pending',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':paymentIntentId': paymentIntent.id,
            ':stripeTag': stripeTag,
            ':pending': 'pending',
            ':now': new Date().toISOString(),
          },
        }));
      } catch (error) {
        await stripe.paymentIntents.cancel(paymentIntent.id).catch(() => undefined);
        throw error;
      }
    }

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        stripeTag,
      }),
    };
  } catch (err: any) {
    console.error('[terminal-payment-intent] Stripe error:', err);
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: err.message }) };
  }
}

/**
 * Récupère les charges Stripe avec filtres paramétrables
 * Query params:
 *   - charge_status: 'succeeded' | 'failed' | 'pending' (default: 'succeeded')
 *   - payout_status: 'pending' | 'in_transit' | 'paid' | 'failed' | 'unknown' (default: 'pending')
 *   - refund_status: 'not_refunded' | 'partial' | 'full' (default: 'not_refunded,partial')
 * Admin-only
 */
async function handleRefundableCharges(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  console.log('[refundable-charges] START - checking admin access');
  if (!isStaffCaller(event)) {
    console.log('[refundable-charges] DENIED - not staff');
    return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Admin required' }) };
  }
  if (!STRIPE_SECRET_KEY) {
    console.log('[refundable-charges] ERROR - STRIPE_SECRET_KEY not configured');
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  try {
    // Récupérer les query parameters
    const queryParams = event.queryStringParameters || {};
    const chargeStatusFilter = (queryParams.charge_status || 'succeeded').split(',').map((s: string) => s.trim());
    const payoutStatusFilter = (queryParams.payout_status || 'pending').split(',').map((s: string) => s.trim());
    const refundStatusFilter = (queryParams.refund_status || 'not_refunded,partial').split(',').map((s: string) => s.trim());

    console.log('[refundable-charges] Filters:', {
      chargeStatusFilter,
      payoutStatusFilter,
      refundStatusFilter,
    });

    console.log('[refundable-charges] Getting stripe client');
    const { client, environment } = getStripeForReadOnly(event);
    const since = Math.floor(Date.now() / 1000) - 90 * 24 * 60 * 60; // 90 jours

    // Récupérer les balance transactions (uniquement celles qui ne sont pas encore payées = pending payout)
    console.log('[refundable-charges] Fetching balance transactions');
    const btList = await client.balanceTransactions.list({
      limit: 100,
      created: { gte: since },
      expand: ['data.source', 'data.source.payment_intent'],
      // Note: Stripe API n'a pas de filtre direct "payout_status pending"
      // On va filtrer manuellement après récupération
    });

    console.log(`[refundable-charges] Found ${btList.data.length} balance transactions`);
    const chargeItems = btList.data.filter((bt: any) => bt.type === 'charge');
    console.log(`[refundable-charges] Found ${chargeItems.length} charges`);

    // Pour chaque charge, récupérer ses détails de refund
    const charges = await Promise.all(chargeItems.map(async (bt: any) => {
      const charge = bt.source as Stripe.Charge;
      const pi = charge?.payment_intent as Stripe.PaymentIntent | null;
      const meta = pi?.metadata || {};

      // Récupérer le stripeTag
      let stripeTag: string | null = meta['stripeTag'] || null;
      if (!stripeTag && pi?.id) {
        try {
          const sessions = await client.checkout.sessions.list({ payment_intent: pi.id, limit: 1 });
          if (sessions.data.length > 0) {
            const sessionId = sessions.data[0].id;
            stripeTag = `stripe:${sessionId.slice(-12)}`;
          }
        } catch (e) {
          console.warn(`[refundable-charges] Could not resolve session for PI ${pi.id}`);
        }
      }

      // Récupérer la charge complète
      let fullCharge: Stripe.Charge;
      try {
        fullCharge = await client.charges.retrieve(charge?.id || '');
      } catch (e) {
        console.warn(`[refundable-charges] Could not retrieve charge ${charge?.id}`);
        return null;
      }

      // Filtrer par charge_status
      if (!chargeStatusFilter.includes(fullCharge.status)) {
        return null;
      }

      // Déterminer le refund_status
      const refundStatus = fullCharge.refunded === false
        ? 'not_refunded'
        : fullCharge.amount_refunded === fullCharge.amount
          ? 'full'
          : 'partial';

      // Filtrer par refund_status
      if (!refundStatusFilter.includes(refundStatus)) {
        return null;
      }

      // Déterminer le payout_status (si la balance transaction a un payout associé)
      // Si bt.payout est null/undefined, c'est pending.
      // Si bt.payout existe mais sa récupération échoue, on marque unknown pour éviter
      // les faux positifs "pending" dans la liste des transactions remboursables.
      let payoutStatus = bt.payout ? 'unknown' : 'pending';
      if (bt.payout) {
        try {
          const payout = await client.payouts.retrieve(bt.payout as string);
          payoutStatus = payout.status; // 'paid', 'pending', 'failed', etc.
        } catch (e) {
          console.warn(`[refundable-charges] Could not retrieve payout ${bt.payout}`);
        }
      }

      // Filtrer par payout_status
      if (!payoutStatusFilter.includes(payoutStatus)) {
        return null;
      }

      return {
        chargeId: charge?.id || '',
        stripeTag,
        customerName: fullCharge.billing_details?.name || meta['memberName'] || null,
        amountCents: fullCharge.amount,
        feeCents: bt.fee || 0,
        netCents: bt.net || (fullCharge.amount - (bt.fee || 0)),
        createdAt: fullCharge.created * 1000, // Convert to milliseconds
        refundedAmountCents: fullCharge.amount_refunded || 0,
        chargeStatus: fullCharge.status,
        payoutStatus,
        refundStatus,
      };
    }));

    const refundableCharges = charges.filter((c) => c !== null);

    console.log(`[refundable-charges] SUCCESS - returning ${refundableCharges.length} charges`);
    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        charges: refundableCharges,
        filters: {
          chargeStatus: chargeStatusFilter,
          payoutStatus: payoutStatusFilter,
          refundStatus: refundStatusFilter,
        },
        stripeEnvironment: environment,
      }),
    };
  } catch (error: any) {
    console.error('[refundable-charges] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to list refundable charges: ' + (error?.message || 'unknown') }),
    };
  }
}

/**
 * Crée un refund Stripe pour une charge donnée
 * Admin-only
 */
async function handleCreateRefund(event: any): Promise<any> {
  const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

  if (!isStaffCaller(event)) {
    return { statusCode: 403, headers: CORS, body: JSON.stringify({ error: 'Admin required' }) };
  }
  if (!STRIPE_SECRET_KEY) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'STRIPE_SECRET_KEY not configured' }) };
  }

  try {
    const { client } = getStripeForReadOnly(event);
    let bodyObj: any = {};
    if (typeof event.body === 'string') bodyObj = JSON.parse(event.body);
    else if (event.body) bodyObj = event.body;

    const { chargeId, amountCents, reason, stripeTag } = bodyObj;

    if (!chargeId || typeof chargeId !== 'string') {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'chargeId required' }) };
    }
    if (!amountCents || typeof amountCents !== 'number' || amountCents <= 0) {
      return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'amountCents must be > 0' }) };
    }

    // Vérifier que la charge existe et qu'on peut la refunder
    const charge = await client.charges.retrieve(chargeId);
    if (!charge) {
      return { statusCode: 404, headers: CORS, body: JSON.stringify({ error: 'Charge not found' }) };
    }

    const maxRefundable = charge.amount - (charge.amount_refunded || 0);
    if (amountCents > maxRefundable) {
      return {
        statusCode: 400,
        headers: CORS,
        body: JSON.stringify({
          error: `Cannot refund ${amountCents} cents, max refundable is ${maxRefundable}`,
        }),
      };
    }

    // Créer le refund
    // Note: Stripe n'accepte que 'duplicate' | 'fraudulent' | 'requested_by_customer' comme reason
    // Le motif libre est mis en metadata
    const refund = await client.refunds.create({
      charge: chargeId,
      amount: amountCents,
      reason: 'requested_by_customer',
      metadata: {
        ...(stripeTag ? { stripeTag } : {}),
        ...(reason ? { motif: reason } : {}),
        refundedAt: new Date().toISOString(),
      },
    });

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        refundId: refund.id,
        chargeId: refund.charge,
        amountCents: refund.amount,
        status: refund.status,
        stripeTag,
      }),
    };
  } catch (error: any) {
    console.error('[create-refund] ERROR:', error?.message || error);
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ error: 'Failed to create refund: ' + (error?.message || 'unknown') }),
    };
  }
}

export { handler as checkoutHandler };
