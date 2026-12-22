import * as path from "path";
import { execFileSync } from "child_process";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { defineBackend } from "@aws-amplify/backend";
import { ArnFormat, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { Rule, Schedule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
import { Architecture, CfnFunction, Code, LayerVersion, Runtime } from "aws-cdk-lib/aws-lambda";
import { Construct } from "constructs";
import {
  CorsHttpMethod,
  HttpApi,
  HttpMethod,
} from "aws-cdk-lib/aws-apigatewayv2";
import {  HttpUserPoolAuthorizer} from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { Policy, PolicyStatement, Effect } from "aws-cdk-lib/aws-iam";
import { AttributeType, BillingMode, CfnTable, Table } from "aws-cdk-lib/aws-dynamodb";
import { BlockPublicAccess, Bucket, BucketEncryption, CfnBucket, EventType } from "aws-cdk-lib/aws-s3";
import { LambdaDestination } from "aws-cdk-lib/aws-s3-notifications";
import { ffbProxy } from "./functions/ffb-proxy/resource";
import { sesMailing } from "./functions/ses-mailing/resource";
import { emailUnsubscribe } from "./functions/email-unsubscribe/resource";
import { stripeCheckout } from "./functions/stripe-checkout/resource";
import { stripeWebhooks } from "./functions/stripe-webhooks/resource";
import { stripeConnectionToken } from "./functions/stripe-connection-token/resource";
import { surveyRespond } from "./functions/survey-respond/resource";
import { processBookEntryActions } from "./functions/process-book-entry-actions/resource";
import { processCmsImage } from "./functions/process-cms-image/resource";
import { expireFeaturedSnippets } from "./functions/expire-featured-snippets/resource";
import { sendWebPush } from "./functions/send-web-push/resource";
import { nfcManagement } from "./functions/nfc-management/resource";
import { nfcLock } from "./functions/nfc-lock/resource";
import { gamePlayers } from "./functions/game-players/resource";
import { gameCardAdvance } from "./functions/game-card-advance/resource";
import { ticketingClose } from "./functions/ticketing-close/resource";
import { memberUsage } from "./functions/member-usage/resource";
import { accountInvitationAdmin, accountInvitationPublic, accountMailingPreference } from "./functions/account-invitation/resource";
import { accountInvitationBaseUrl } from "./functions/account-invitation/deployment-config";
import { postConfirmation } from "./auth/post-confirmation/resource";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { configureGamePlayersSubscription } from "./data/game-players-subscription";
import { storage } from "./storage/resource";


const backend = defineBackend({
  auth,
  data,
  storage,
  ffbProxy,
  sesMailing,
  emailUnsubscribe,
  stripeCheckout,
  stripeWebhooks,
  stripeConnectionToken,
  surveyRespond,
  processBookEntryActions,
  processCmsImage,
  expireFeaturedSnippets,
  sendWebPush,
  nfcManagement,
  nfcLock,
  gamePlayers,
  gameCardAdvance,
  ticketingClose,
  memberUsage,
  accountInvitationAdmin,
  accountInvitationPublic,
  accountMailingPreference,
  postConfirmation,
});

configureGamePlayersSubscription(backend.data, ['onNfcCollectorPublished', 'onNfcVerdictPublished']);

const usageLambda = backend.memberUsage.resources.lambda;
const usageStateTable = new Table(Stack.of(usageLambda), 'MemberUsageState', {
  partitionKey: { name: 'memberId', type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  timeToLiveAttribute: 'ttl',
  removalPolicy: RemovalPolicy.RETAIN,
});
usageStateTable.grantReadWriteData(usageLambda);
backend.memberUsage.addEnvironment('STATE_TABLE', usageStateTable.tableName);
backend.data.resources.tables['Member'].grantReadData(usageLambda);
backend.memberUsage.addEnvironment('MEMBER_TABLE', backend.data.resources.tables['Member'].tableName);
const usageDailyTable = backend.data.resources.tables['MemberUsageDaily'];
usageDailyTable.grantWriteData(usageLambda);
backend.memberUsage.addEnvironment('DAILY_TABLE', usageDailyTable.tableName);
backend.data.resources.cfnResources.amplifyDynamoDbTables['MemberUsageDaily'].timeToLiveAttribute = {
  enabled: true, attributeName: 'ttl',
};
const anonymousUsageTable = backend.data.resources.tables['AnonymousUsageDaily'];
anonymousUsageTable.grantWriteData(usageLambda);
backend.memberUsage.addEnvironment('ANONYMOUS_DAILY_TABLE', anonymousUsageTable.tableName);
backend.data.resources.cfnResources.amplifyDynamoDbTables['AnonymousUsageDaily'].timeToLiveAttribute = {
  enabled: true, attributeName: 'ttl',
};
const pageUsageTable = backend.data.resources.tables['PageUsageDaily'];
pageUsageTable.grantWriteData(usageLambda);
backend.memberUsage.addEnvironment('PAGE_DAILY_TABLE', pageUsageTable.tableName);
backend.data.resources.cfnResources.amplifyDynamoDbTables['PageUsageDaily'].timeToLiveAttribute = {
  enabled: true, attributeName: 'ttl',
};
backend.data.resources.cfnResources.amplifyDynamoDbTables['TournamentCashierPresence'].timeToLiveAttribute = {
  enabled: true, attributeName: 'ttl',
};

const nfcLockTable = new Table(Stack.of(backend.nfcLock.resources.lambda), 'NfcExclusiveLock', {
  partitionKey: { name: 'id', type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  removalPolicy: RemovalPolicy.RETAIN,
});
nfcLockTable.grantReadWriteData(backend.nfcLock.resources.lambda);
backend.nfcLock.addEnvironment('NFC_LOCK_TABLE', nfcLockTable.tableName);
for (const fn of [backend.nfcManagement, backend.gamePlayers]) {
  nfcLockTable.grant(fn.resources.lambda, 'dynamodb:ConditionCheckItem');
  fn.addEnvironment('NFC_LOCK_TABLE', nfcLockTable.tableName);
}
for (const model of ['NfcReaderSession', 'NfcScan'] as const) {
  const table = backend.data.resources.tables[model];
  table.grantReadWriteData(backend.nfcLock.resources.lambda);
  backend.nfcLock.addEnvironment(`${model}_TABLE`, table.tableName);
}

for (const name of ['MemberNfcCard', 'NfcCardRequest', 'NfcImportBatch', 'NfcHistory'] as const) {
  const table = backend.data.resources.tables[name];
  table.grantReadWriteData(backend.nfcManagement.resources.lambda);
  backend.nfcManagement.addEnvironment(`${name}_TABLE`, table.tableName);
}
backend.data.resources.tables['Member'].grantReadData(backend.nfcManagement.resources.lambda);
backend.nfcManagement.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['dynamodb:UpdateItem'],
  resources: [backend.data.resources.tables['Member'].tableArn],
}));
backend.nfcManagement.addEnvironment('Member_TABLE', backend.data.resources.tables['Member'].tableName);

for (const [model, variable] of [
  ['Game', 'GAME_TABLE_NAME'],
  ['GameCheckIn', 'GAME_CHECK_IN_TABLE_NAME'],
  ['GameSettlement', 'GAME_SETTLEMENT_TABLE_NAME'],
] as const) {
  const table = backend.data.resources.tables[model];
  if (model === 'GameSettlement') {
    table.grant(backend.gamePlayers.resources.lambda, 'dynamodb:GetItem', 'dynamodb:ConditionCheckItem');
  } else {
    table.grantReadWriteData(backend.gamePlayers.resources.lambda);
  }
  backend.gamePlayers.addEnvironment(variable, table.tableName);
}

const storageBucket = backend.storage.resources.bucket;
const cfnStorageBucket = storageBucket.node.defaultChild as CfnBucket;
cfnStorageBucket.corsConfiguration = {
  corsRules: [{
    allowedHeaders: ['*'],
    allowedMethods: ['GET', 'PUT', 'HEAD', 'POST', 'DELETE'],
    allowedOrigins: ['*'],
    exposedHeaders: [
      'Accept-Ranges',
      'Content-Range',
      'Content-Length',
      'ETag',
      'x-amz-server-side-encryption',
      'x-amz-request-id',
      'x-amz-id-2',
    ],
    maxAge: 3000,
  }],
};
const ticketingCloseLambda = backend.ticketingClose.resources.lambda;
for (const [model, variable] of [
  ['TicketingClosure', 'CLOSURES_TABLE'],
  ['BookEntry', 'BOOK_ENTRY_TABLE'],
  ['SaleItem', 'PRODUCT_TABLE'],
  ['TicketingReservation', 'RESERVATIONS_TABLE'],
  ['TicketingPayment', 'PAYMENTS_TABLE'],
] as const) {
  const table = backend.data.resources.tables[model];
  table.grantReadData(ticketingCloseLambda);
  if (model === 'TicketingClosure' || model === 'BookEntry') table.grantWriteData(ticketingCloseLambda);
  if (model === 'SaleItem') table.grant(ticketingCloseLambda, 'dynamodb:ConditionCheckItem');
  backend.ticketingClose.addEnvironment(variable, table.tableName);
}
storageBucket.grantRead(ticketingCloseLambda, 'system/system_configuration.txt');
backend.ticketingClose.addEnvironment('STORAGE_BUCKET_NAME', storageBucket.bucketName);
const advanceLambda = backend.gameCardAdvance.resources.lambda;
const advanceStack = Stack.of(advanceLambda);
for (const [name, variable] of [
  ['CardAdvance', 'ADVANCES_TABLE'],
  ['CardAdvanceParticipant', 'ADVANCE_PARTICIPANTS_TABLE'],
] as const) {
  const table = new Table(advanceStack, name, {
    partitionKey: { name: 'id', type: AttributeType.STRING },
    billingMode: BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.RETAIN,
  });
  table.grantReadWriteData(advanceLambda);
  backend.gameCardAdvance.addEnvironment(variable, table.tableName);
}
for (const [model, variable] of [
  ['Game', 'GAME_TABLE'],
  ['GameSettlement', 'GAME_SETTLEMENT_TABLE'],
  ['Member', 'MEMBER_TABLE'],
  ['SaleItem', 'PRODUCT_TABLE'],
  ['BookEntry', 'BOOK_ENTRY_TABLE'],
  ['PlayBook', 'PLAY_BOOK_TABLE'],
] as const) {
  const table = backend.data.resources.tables[model];
  table.grant(advanceLambda, 'dynamodb:GetItem', 'dynamodb:ConditionCheckItem');
  if (model === 'BookEntry' || model === 'PlayBook') table.grantWriteData(advanceLambda);
  backend.gameCardAdvance.addEnvironment(variable, table.tableName);
}
storageBucket.grantRead(advanceLambda, 'system/system_configuration.txt');
backend.gameCardAdvance.addEnvironment('STORAGE_BUCKET_NAME', storageBucket.bucketName);
storageBucket.grantRead(backend.ffbProxy.resources.lambda, 'system/system_configuration.txt');
backend.ffbProxy.addEnvironment('STORAGE_BUCKET_NAME', storageBucket.bucketName);
const processCmsImageLambda = backend.processCmsImage.resources.lambda;
const sharpLayer = new LayerVersion(Stack.of(processCmsImageLambda), "CmsSharpLayer", {
  code: Code.fromAsset(path.join(import.meta.dirname, "functions/process-cms-image"), {
    bundling: {
      image: Runtime.NODEJS_20_X.bundlingImage,
      local: {
        tryBundle(outputDir: string): boolean {
          const npmCli = process.env.npm_execpath;
          if (!npmCli) throw new Error("npm_execpath is required to bundle the Sharp layer");

          execFileSync(process.execPath, [
            npmCli,
            "install",
            "--prefix", path.join(outputDir, "nodejs"),
            "--include=optional",
            "--ignore-scripts",
            "--no-package-lock",
            "sharp@0.35.4",
          ], {
            env: {
              ...process.env,
              npm_config_os: "linux",
              npm_config_cpu: "arm64",
              npm_config_libc: "glibc",
            },
            stdio: "inherit",
          });
          return true;
        },
      },
    },
  }),
  compatibleArchitectures: [Architecture.ARM_64],
  compatibleRuntimes: [Runtime.NODEJS_20_X],
});
const processCmsImageCfnFunction = processCmsImageLambda.node.defaultChild as CfnFunction;
processCmsImageCfnFunction.addPropertyOverride("Layers", [sharpLayer.layerVersionArn]);
storageBucket.grantReadWrite(processCmsImageLambda);
storageBucket.addEventNotification(
  EventType.OBJECT_CREATED,
  new LambdaDestination(processCmsImageLambda),
  { prefix: "images/cms/sources/" },
);
storageBucket.addEventNotification(
  EventType.OBJECT_CREATED,
  new LambdaDestination(processCmsImageLambda),
  { prefix: "images/home/sources/" },
);

const expireFeaturedLambda = backend.expireFeaturedSnippets.resources.lambda;
const snippetTable = backend.data.resources.tables['Snippet'];
storageBucket.grantRead(expireFeaturedLambda, 'system/ui_settings.txt');
snippetTable.grantReadWriteData(expireFeaturedLambda);
backend.expireFeaturedSnippets.addEnvironment('STORAGE_BUCKET_NAME', storageBucket.bucketName);
backend.expireFeaturedSnippets.addEnvironment('SNIPPET_TABLE_NAME', snippetTable.tableName);
new Rule(Stack.of(expireFeaturedLambda), 'ExpireFeaturedSnippetsDaily', {
  schedule: Schedule.cron({ minute: '15', hour: '0' }),
  targets: [new LambdaFunction(expireFeaturedLambda)],
});

// Add SSM GetParameter permission to ffbProxy Lambda function
backend.ffbProxy.resources.lambda.role?.addToPrincipalPolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["ssm:GetParameter"],
    resources: ["arn:aws:ssm:eu-west-3:*:parameter/FFB_API_V2_TOKEN"],
  })
);

// create a new API stack
const apiStack = backend.createStack("api-stack");

// create Lambda integrations
const httpLambdaIntegration = new HttpLambdaIntegration(
  "LambdaIntegration",
  backend.ffbProxy.resources.lambda
);

const sesMailingIntegration = new HttpLambdaIntegration(
  "SesMailingIntegration",
  backend.sesMailing.resources.lambda
);

const emailUnsubscribeIntegration = new HttpLambdaIntegration(
  "EmailUnsubscribeIntegration",
  backend.emailUnsubscribe.resources.lambda
);

const stripeCheckoutIntegration = new HttpLambdaIntegration(
  "StripeCheckoutIntegration",
  backend.stripeCheckout.resources.lambda
);

const stripeWebhooksIntegration = new HttpLambdaIntegration(
  "StripeWebhooksIntegration",
  backend.stripeWebhooks.resources.lambda
);

const stripeConnectionTokenIntegration = new HttpLambdaIntegration(
  "StripeConnectionTokenIntegration",
  backend.stripeConnectionToken.resources.lambda
);

const surveyRespondIntegration = new HttpLambdaIntegration(
  "SurveyRespondIntegration",
  backend.surveyRespond.resources.lambda
);

const accountInvitationAdminIntegration = new HttpLambdaIntegration(
  "AccountInvitationAdminIntegration", backend.accountInvitationAdmin.resources.lambda,
);
const accountInvitationPublicIntegration = new HttpLambdaIntegration(
  "AccountInvitationPublicIntegration", backend.accountInvitationPublic.resources.lambda,
);

// create a User Pool authorizer
const userPoolAuthorizer = new HttpUserPoolAuthorizer(
  "userPoolAuth",
  backend.auth.resources.userPool,
  { userPoolClients: [backend.auth.resources.userPoolClient] }
);

// create a new HTTP API with IAM as default authorizer
const httpApi = new HttpApi(apiStack, "HttpApi", {
  apiName: "ffbProxyApi",
  corsPreflight: {
    allowMethods: [
      CorsHttpMethod.GET,
      CorsHttpMethod.POST,
      CorsHttpMethod.PUT,
      CorsHttpMethod.DELETE,
    ],
    allowOrigins: ["*"],
    allowHeaders: ["*"],
  },
  createDefaultStage: true,
});

// add routes to the API

httpApi.addRoutes({
  path: "/api/send-email",
  methods: [HttpMethod.POST],
  integration: sesMailingIntegration,
  authorizer: userPoolAuthorizer,
});

httpApi.addRoutes({
  path: "/api/send-email/status/{jobId}",
  methods: [HttpMethod.GET],
  integration: sesMailingIntegration,
  authorizer: userPoolAuthorizer,
});

// Public route for email unsubscribe (no auth required)
httpApi.addRoutes({
  path: "/api/unsubscribe",
  methods: [HttpMethod.GET],
  integration: emailUnsubscribeIntegration,
});

// Public routes for survey response (token = auth mechanism)
httpApi.addRoutes({
  path: "/api/survey/respond",
  methods: [HttpMethod.GET, HttpMethod.POST, HttpMethod.PATCH],
  integration: surveyRespondIntegration,
});

for (const action of ["send", "status", "delete", "change-email"]) {
  httpApi.addRoutes({
    path: `/api/account-invitation/${action}`, methods: [HttpMethod.POST],
    integration: accountInvitationAdminIntegration, authorizer: userPoolAuthorizer,
  });
}
for (const action of ["inspect", "complete"]) {
  httpApi.addRoutes({
    path: `/api/account-invitation/${action}`, methods: [HttpMethod.POST],
    integration: accountInvitationPublicIntegration,
  });
}

// 🔒 Stripe Checkout - Autorisation optionnelle (visiteur peut acheter sans compte)
httpApi.addRoutes({
  path: "/api/stripe/checkout",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  // PAS de authorization -> permet achat anonyme ET connecté
});

// Stripe Receipt - Récupération du reçu de paiement
httpApi.addRoutes({
  path: "/api/stripe/receipt",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
});

// Stripe Cancel Checkout - utilisateur connecté (suppression BookEntry côté backend)
httpApi.addRoutes({
  path: "/api/stripe/cancel",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

httpApi.addRoutes({
  path: "/api/stripe/associate-book-entry",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// Stripe Mark Processed - utilisateur connecté (maj StripeTransaction côté backend)
httpApi.addRoutes({
  path: "/api/stripe/mark-processed",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Payout Lookup - Admin uniquement (réconciliation payout)
httpApi.addRoutes({
  path: "/api/stripe/payout-lookup",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Payment Disposition - vérification finale avant nettoyage comptable
httpApi.addRoutes({
  path: "/api/stripe/payment-disposition",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Payout List - liste les virements récents (Admin)
httpApi.addRoutes({
  path: "/api/stripe/payout-list",
  methods: [HttpMethod.GET],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Webhook Health - santé des webhooks Stripe (Admin)
httpApi.addRoutes({
  path: "/api/stripe/webhook-health",
  methods: [HttpMethod.GET],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Webhooks - Pas d'autorisation (Stripe appel en webhook)
httpApi.addRoutes({
  path: "/api/stripe/webhooks",
  methods: [HttpMethod.POST],
  integration: stripeWebhooksIntegration,
  // PAS de authorization -> Stripe doit pouvoir appeler
});

// 🔒 Stripe Refundable Charges - Admin uniquement (liste charges remboursables)
httpApi.addRoutes({
  path: "/api/stripe/refundable-charges",
  methods: [HttpMethod.GET],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Create Refund - Admin uniquement (crée refund)
httpApi.addRoutes({
  path: "/api/stripe/refund",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Terminal - Connection Token (staff uniquement)
httpApi.addRoutes({
  path: "/api/stripe/connection-token",
  methods: [HttpMethod.POST],
  integration: stripeConnectionTokenIntegration,
  authorizer: userPoolAuthorizer,
});

// 🔒 Stripe Terminal - PaymentIntent card_present (staff uniquement)
httpApi.addRoutes({
  path: "/api/stripe/terminal-payment-intent",
  methods: [HttpMethod.POST],
  integration: stripeCheckoutIntegration,
  authorizer: userPoolAuthorizer,
});

// FFB V2 routes (canonical namespace)
httpApi.addRoutes({
  path: "/api/ffb/v2/{proxy+}",
  methods: [ HttpMethod.PUT, HttpMethod.POST, HttpMethod.DELETE],
  integration: httpLambdaIntegration,
  authorizer: userPoolAuthorizer,
});
httpApi.addRoutes({
  path: "/api/ffb/v2/{proxy+}",
  methods: [HttpMethod.GET],
  integration: httpLambdaIntegration,
});

// create a new IAM policy to allow Invoke access to the API
const apiPolicy = new Policy(apiStack, "ApiPolicy", {
  statements: [
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ["execute-api:Invoke"],
      resources: [
        `${httpApi.arnForExecuteApi("*", "/v1/*")}`,        // `${httpApi.arnForExecuteApi("*", "/items")}`,
      ],
    }),
  ],
});

// attach the policy to the authenticated and unauthenticated IAM roles
backend.auth.resources.authenticatedUserIamRole.attachInlinePolicy(apiPolicy);
backend.auth.resources.unauthenticatedUserIamRole.attachInlinePolicy(apiPolicy);

// Grant stripeCheckout access to SaleItem table
const saleItemTable = backend.data.resources.tables['SaleItem'];
saleItemTable.grantReadData(backend.stripeCheckout.resources.lambda);
backend.stripeCheckout.addEnvironment('SALE_ITEM_TABLE_NAME', saleItemTable.tableName);

// Grant stripeCheckout delete access to BookEntry table for authenticated checkout cancel flow
const bookEntryTable = backend.data.resources.tables['BookEntry'];
bookEntryTable.grantReadWriteData(backend.stripeCheckout.resources.lambda);
backend.stripeCheckout.addEnvironment('BOOK_ENTRY_TABLE_NAME', bookEntryTable.tableName);

// Grant stripeCheckout read/write access to StripeTransaction table for processed flag updates
const stripeTransactionTable = backend.data.resources.tables['StripeTransaction'];
stripeTransactionTable.grantReadWriteData(backend.stripeCheckout.resources.lambda);
backend.stripeCheckout.addEnvironment('STRIPE_TRANSACTION_TABLE_NAME', stripeTransactionTable.tableName);

// Product fulfillment is executed server-side from a confirmed BookEntry.
const fulfillmentMemberTable = backend.data.resources.tables['Member'];
const playBookTable = backend.data.resources.tables['PlayBook'];
const fulfillmentExecutionTable = backend.data.resources.tables['FulfillmentExecution'];
const assistanceRequestTable = backend.data.resources.tables['AssistanceRequest'];
const ticketingReservationTable = backend.data.resources.tables['TicketingReservation'];
const surveyResponseTable = backend.data.resources.tables['SurveyResponse'];
bookEntryTable.grantReadData(backend.processBookEntryActions.resources.lambda);
saleItemTable.grantReadData(backend.processBookEntryActions.resources.lambda);
fulfillmentMemberTable.grantReadData(backend.processBookEntryActions.resources.lambda);
playBookTable.grantWriteData(backend.processBookEntryActions.resources.lambda);
fulfillmentExecutionTable.grantReadWriteData(backend.processBookEntryActions.resources.lambda);
assistanceRequestTable.grantWriteData(backend.processBookEntryActions.resources.lambda);
ticketingReservationTable.grantReadWriteData(backend.processBookEntryActions.resources.lambda);
surveyResponseTable.grantReadData(backend.processBookEntryActions.resources.lambda);
backend.processBookEntryActions.addEnvironment('TICKETING_RESERVATION_TABLE_NAME', ticketingReservationTable.tableName);
backend.processBookEntryActions.addEnvironment('SURVEY_RESPONSE_TABLE_NAME', surveyResponseTable.tableName);
backend.processBookEntryActions.addEnvironment('BOOK_ENTRY_TABLE_NAME', bookEntryTable.tableName);
backend.processBookEntryActions.addEnvironment('SALE_ITEM_TABLE_NAME', saleItemTable.tableName);
backend.processBookEntryActions.addEnvironment('MEMBER_TABLE_NAME', fulfillmentMemberTable.tableName);
backend.processBookEntryActions.addEnvironment('PLAYBOOK_TABLE_NAME', playBookTable.tableName);
backend.processBookEntryActions.addEnvironment('FULFILLMENT_EXECUTION_TABLE_NAME', fulfillmentExecutionTable.tableName);
backend.processBookEntryActions.addEnvironment('ASSISTANCE_REQUEST_TABLE_NAME', assistanceRequestTable.tableName);
backend.processBookEntryActions.addEnvironment(
  'APPSYNC_GRAPHQL_URL',
  backend.data.resources.cfnResources.cfnGraphqlApi.attrGraphQlUrl,
);

const pushSubscriptionTable = backend.data.resources.tables['PushSubscription'];
const sendWebPushLambda = backend.sendWebPush.resources.lambda;
pushSubscriptionTable.grantReadWriteData(sendWebPushLambda);
backend.sendWebPush.addEnvironment('PUSH_SUBSCRIPTION_TABLE_NAME', pushSubscriptionTable.tableName);
backend.sendWebPush.addEnvironment(
  'WEB_PUSH_VAPID_SUBJECT_PARAMETER',
  '/multiple-apps/web-push/vapid-subject',
);
backend.sendWebPush.addEnvironment(
  'WEB_PUSH_VAPID_PUBLIC_KEY_PARAMETER',
  '/multiple-apps/web-push/vapid-public-key',
);
backend.sendWebPush.addEnvironment(
  'WEB_PUSH_VAPID_PRIVATE_KEY_PARAMETER',
  '/multiple-apps/web-push/vapid-private-key',
);
sendWebPushLambda.role?.addToPrincipalPolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ['ssm:GetParameters'],
    resources: [
      Stack.of(sendWebPushLambda).formatArn({
        service: 'ssm',
        resource: 'parameter',
        resourceName: 'multiple-apps/web-push/*',
        arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
      }),
    ],
  }),
);

bookEntryTable.grantReadWriteData(backend.stripeWebhooks.resources.lambda);
saleItemTable.grantReadData(backend.stripeWebhooks.resources.lambda);
fulfillmentMemberTable.grantReadData(backend.stripeWebhooks.resources.lambda);
playBookTable.grantWriteData(backend.stripeWebhooks.resources.lambda);
fulfillmentExecutionTable.grantReadWriteData(backend.stripeWebhooks.resources.lambda);
assistanceRequestTable.grantWriteData(backend.stripeWebhooks.resources.lambda);
ticketingReservationTable.grantReadWriteData(backend.stripeWebhooks.resources.lambda);
surveyResponseTable.grantReadData(backend.stripeWebhooks.resources.lambda);
backend.stripeWebhooks.addEnvironment('TICKETING_RESERVATION_TABLE_NAME', ticketingReservationTable.tableName);
backend.stripeWebhooks.addEnvironment('SURVEY_RESPONSE_TABLE_NAME', surveyResponseTable.tableName);
backend.stripeWebhooks.addEnvironment('BOOK_ENTRY_TABLE_NAME', bookEntryTable.tableName);
backend.stripeWebhooks.addEnvironment('SALE_ITEM_TABLE_NAME', saleItemTable.tableName);
backend.stripeWebhooks.addEnvironment('MEMBER_TABLE_NAME', fulfillmentMemberTable.tableName);
backend.stripeWebhooks.addEnvironment('PLAYBOOK_TABLE_NAME', playBookTable.tableName);
backend.stripeWebhooks.addEnvironment('FULFILLMENT_EXECUTION_TABLE_NAME', fulfillmentExecutionTable.tableName);
backend.stripeWebhooks.addEnvironment('ASSISTANCE_REQUEST_TABLE_NAME', assistanceRequestTable.tableName);
backend.stripeWebhooks.addEnvironment(
  'APPSYNC_GRAPHQL_URL',
  backend.data.resources.cfnResources.cfnGraphqlApi.attrGraphQlUrl,
);

// Grant stripeWebhooks write access to StripeTransaction table (data recording only)
stripeTransactionTable.grantReadWriteData(backend.stripeWebhooks.resources.lambda);
backend.stripeWebhooks.addEnvironment('STRIPE_TRANSACTION_TABLE_NAME', stripeTransactionTable.tableName);
backend.stripeWebhooks.resources.lambda.role?.addToPrincipalPolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ['ses:SendEmail', 'ses:SendRawEmail'],
    resources: ['*'],
  })
);

// Activer TTL DynamoDB sur le champ 'ttl' (purge auto 3 ans)
// Amplify Gen 2 imbrique la table dans un construct enfant — on cherche le CfnTable en profondeur
const cfnStripeTransactionTable = stripeTransactionTable.node.tryFindChild('Resource') as CfnTable
  ?? stripeTransactionTable.node.children.find((c: Construct): c is CfnTable => c instanceof CfnTable);
if (cfnStripeTransactionTable) {
  cfnStripeTransactionTable.timeToLiveSpecification = { enabled: true, attributeName: 'ttl' };
}

// Activer TTL DynamoDB sur les demandes d'assistance résolues
const cfnAssistanceRequestTable = assistanceRequestTable.node.tryFindChild('Resource') as CfnTable
  ?? assistanceRequestTable.node.children.find((c: Construct): c is CfnTable => c instanceof CfnTable);
if (cfnAssistanceRequestTable) {
  cfnAssistanceRequestTable.timeToLiveSpecification = { enabled: true, attributeName: 'ttl' };
}

// Conserver les sessions de visite pendant 13 mois
const visitSessionTable = backend.data.resources.tables['VisitSession'];
const cfnVisitSessionTable = visitSessionTable.node.tryFindChild('Resource') as CfnTable
  ?? visitSessionTable.node.children.find((c: Construct): c is CfnTable => c instanceof CfnTable);
if (cfnVisitSessionTable) {
  cfnVisitSessionTable.timeToLiveSpecification = { enabled: true, attributeName: 'ttl' };
}

// Purger les états et lectures de la badgeuse NFC Bluetooth (ppTPE) après ~1 h
for (const model of ['NfcReaderSession', 'NfcScan'] as const) {
  const table = backend.data.resources.tables[model];
  const cfnTable = table.node.tryFindChild('Resource') as CfnTable
    ?? table.node.children.find((c: Construct): c is CfnTable => c instanceof CfnTable);
  if (cfnTable) {
    cfnTable.timeToLiveSpecification = { enabled: true, attributeName: 'ttl' };
  }
}

// Grant both email Lambdas access to Member table
const memberTable = backend.data.resources.tables['Member'];
memberTable.grantReadWriteData(backend.emailUnsubscribe.resources.lambda);
memberTable.grantReadData(backend.sesMailing.resources.lambda);

const accountInvitationTable = new Table(Stack.of(backend.accountInvitationAdmin.resources.lambda), 'AccountInvitation', {
  partitionKey: { name: 'pk', type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  timeToLiveAttribute: 'ttl',
  removalPolicy: RemovalPolicy.RETAIN,
});
for (const fn of [backend.accountInvitationAdmin, backend.accountInvitationPublic]) {
  accountInvitationTable.grantReadWriteData(fn.resources.lambda);
  memberTable.grantReadData(fn.resources.lambda);
  fn.addEnvironment('INVITATION_TABLE', accountInvitationTable.tableName);
  fn.addEnvironment('MEMBER_TABLE', memberTable.tableName);
  fn.addEnvironment('USER_POOL_ID', backend.auth.resources.userPool.userPoolId);
}
memberTable.grantWriteData(backend.accountInvitationPublic.resources.lambda);
memberTable.grantWriteData(backend.accountInvitationAdmin.resources.lambda);
memberTable.grantReadWriteData(backend.accountMailingPreference.resources.lambda);
backend.accountMailingPreference.addEnvironment('MEMBER_TABLE', memberTable.tableName);
const mailingFunctionName = `account-mailing-${backend.auth.resources.userPool.userPoolId}`;
const mailingFunction = backend.accountMailingPreference.resources.lambda.node.defaultChild as CfnFunction;
mailingFunction.functionName = mailingFunctionName;
backend.postConfirmation.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['lambda:InvokeFunction'],
  resources: [Stack.of(backend.postConfirmation.resources.lambda).formatArn({
    service: 'lambda', resource: 'function', resourceName: 'account-mailing-*',
    arnFormat: ArnFormat.COLON_RESOURCE_NAME,
  })],
}));
backend.accountInvitationAdmin.addEnvironment(
  'PUBLIC_BASE_URL',
  accountInvitationBaseUrl(
    backend.stack.node.tryGetContext('amplify-backend-type'),
    process.env.ACCOUNT_INVITATION_PUBLIC_BASE_URL,
  ),
);
backend.accountInvitationAdmin.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['cognito-idp:ListUsers', 'cognito-idp:AdminListGroupsForUser', 'cognito-idp:AdminDeleteUser', 'cognito-idp:AdminGetUser', 'cognito-idp:AdminUpdateUserAttributes'],
  resources: [backend.auth.resources.userPool.userPoolArn],
}));
backend.accountInvitationPublic.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['cognito-idp:ListUsers', 'cognito-idp:AdminCreateUser', 'cognito-idp:AdminSetUserPassword', 'cognito-idp:AdminAddUserToGroup'],
  resources: [backend.auth.resources.userPool.userPoolArn],
}));
backend.accountInvitationPublic.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['dynamodb:ConditionCheckItem'], resources: [memberTable.tableArn],
}));
backend.accountInvitationAdmin.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['ses:SendEmail'], resources: ['*'],
}));

// Grant sesMailing access to SurveyToken table (mode survey)
const surveyTokenTable = backend.data.resources.tables['SurveyToken'];
surveyTokenTable.grantReadWriteData(backend.sesMailing.resources.lambda);
backend.sesMailing.addEnvironment('SURVEY_TOKEN_TABLE_NAME', surveyTokenTable.tableName);

// Grant surveyRespond access to all survey tables (public Lambda — token-based auth)
const surveyTable = backend.data.resources.tables['Survey'];
const surveyQuestionTable = backend.data.resources.tables['SurveyQuestion'];

surveyTokenTable.grantReadWriteData(backend.surveyRespond.resources.lambda);
surveyResponseTable.grantReadWriteData(backend.surveyRespond.resources.lambda);
surveyTable.grantReadData(backend.surveyRespond.resources.lambda);
surveyQuestionTable.grantReadData(backend.surveyRespond.resources.lambda);

backend.surveyRespond.addEnvironment('SURVEY_TOKEN_TABLE_NAME', surveyTokenTable.tableName);
backend.surveyRespond.addEnvironment('SURVEY_RESPONSE_TABLE_NAME', surveyResponseTable.tableName);
backend.surveyRespond.addEnvironment('SURVEY_TABLE_NAME', surveyTable.tableName);
backend.surveyRespond.addEnvironment('SURVEY_QUESTION_TABLE_NAME', surveyQuestionTable.tableName);

// FFB proxy migration flags (gradual V2 rollout)
backend.ffbProxy.addEnvironment('FFB_MIGRATION_ENABLED', 'true');
backend.ffbProxy.addEnvironment('FFB_API_VERSION', 'v1');
backend.ffbProxy.addEnvironment('FFB_API_V2_ENDPOINTS', 'organizations/1438/club_tournament');
backend.ffbProxy.addEnvironment('FFB_API_V2_BASE_URL', 'https://api-lancelot.ffbridge.fr/');
backend.ffbProxy.addEnvironment('FFB_V2_GROUP_ID', '21334');
backend.ffbProxy.addEnvironment('FFB_API_V1_TOKEN', '');
backend.ffbProxy.addEnvironment('FFB_PROXY_DEBUG', 'true');

// Grant SES permissions to sesMailing Lambda
const sesPolicy = new Policy(apiStack, "SesMailingPolicy", {
  statements: [
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ["ses:SendEmail", "ses:SendRawEmail"],
      resources: ["*"], // Ou spécifier votre domaine vérifié
    }),
  ],
});
backend.sesMailing.resources.lambda.role?.attachInlinePolicy(sesPolicy);


// Set environment variable for table name
backend.emailUnsubscribe.addEnvironment('MEMBER_TABLE_NAME', memberTable.tableName);
backend.sesMailing.addEnvironment('MEMBER_TABLE_NAME', memberTable.tableName);
const mailingJobBucket = new Bucket(Stack.of(backend.sesMailing.resources.lambda), 'MailingJobBucket', {
  blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
  encryption: BucketEncryption.S3_MANAGED,
  lifecycleRules: [{ expiration: Duration.days(2) }],
});
backend.sesMailing.addEnvironment('MAILING_JOB_BUCKET_NAME', mailingJobBucket.bucketName);
mailingJobBucket.grantReadWrite(backend.sesMailing.resources.lambda, 'mailing-jobs/*');
backend.sesMailing.resources.lambda.role?.addToPrincipalPolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ['lambda:InvokeFunction'],
    resources: [
      Stack.of(backend.sesMailing.resources.lambda).formatArn({
        service: 'lambda',
        resource: 'function',
        resourceName: '*sesMailing*',
        arnFormat: ArnFormat.COLON_RESOURCE_NAME,
      }),
    ],
  }),
);
backend.sesMailing.resources.lambda.configureAsyncInvoke({
  retryAttempts: 0,
  maxEventAge: Duration.hours(1),
});

// Grant Systeme group DynamoDB access for book-backup tool
// ARN en wildcard pour éviter toute référence cross-stack (pas de grantReadWriteData)
const bookBackupStack = backend.createStack('book-backup-stack');
const systemeGroupRole = backend.auth.resources.groups['Systeme'].role;
const bookBackupPolicy = new Policy(bookBackupStack, 'BookBackupPolicy', {
  statements: [
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['dynamodb:ListTables'],
      resources: ['*'],
    }),
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['dynamodb:DescribeTable', 'dynamodb:Scan', 'dynamodb:BatchWriteItem', 'dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem'],
      resources: ['arn:aws:dynamodb:*:*:table/BookEntry-*'],
    }),
  ],
});
systemeGroupRole.attachInlinePolicy(bookBackupPolicy);

// Grant Systeme group DynamoDB access for cloneDB tool (all app tables)
const cloneDbPolicy = new Policy(bookBackupStack, 'CloneDbPolicy', {
  statements: [
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['dynamodb:DescribeTable', 'dynamodb:Scan', 'dynamodb:BatchWriteItem', 'dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem'],
      resources: ['arn:aws:dynamodb:*:*:table/*'],
    }),
  ],
});
systemeGroupRole.attachInlinePolicy(cloneDbPolicy);

// Grant Systeme group S3 access for clone-S3 maintenance tool (cross-bucket list/copy/delete)
const cloneS3BucketArns = [
  'arn:aws:s3:::amplify-d129hzsf6g08ma-*-bcstodrivebucket*',
  'arn:aws:s3:::amplify-multipleapps-toto-bcstodrivebucket*',
];

const cloneS3Policy = new Policy(bookBackupStack, 'CloneS3Policy', {
  statements: [
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['s3:ListBucket'],
      resources: cloneS3BucketArns,
    }),
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
      resources: cloneS3BucketArns.map((arn) => `${arn}/*`),
    }),
  ],
});
systemeGroupRole.attachInlinePolicy(cloneS3Policy);

// add outputs to the configuration file
backend.addOutput({
  custom: {
    API: {
      [httpApi.httpApiName as string]: {
        endpoint: httpApi.url,
        region: Stack.of(httpApi).region,
        apiName: httpApi.httpApiName,
      },
    },
  },
});