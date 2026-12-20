// @ts-nocheck - amplify backend file, compiled inadvertently by Angular due to Schema import chain
import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { addUserToGroup } from './add-user-to-group/resource';
import { confirmUser } from './confirm-user/resource';
import { deleteUser } from './delete-user/resource';
import { listUsers } from './list-users/resource';
import { listUsersInGroup } from './list-users-in-group/resource';
import { removeUserFromGroup } from './remove-user-from-group/resource';
import { processBookEntryActions } from '../functions/process-book-entry-actions/resource';
import { stripeWebhooks } from '../functions/stripe-webhooks/resource';
import { sendWebPush } from '../functions/send-web-push/resource';
import { nfcManagement } from '../functions/nfc-management/resource';
import { nfcLock } from '../functions/nfc-lock/resource';
import { gamePlayers } from '../functions/game-players/resource';
import { gameCardAdvance } from '../functions/game-card-advance/resource';
import { ticketingClose } from '../functions/ticketing-close/resource';
import { memberUsage } from '../functions/member-usage/resource';


// import { Group_names } from '../../projects/admin/src/app/common/authentification/group.interface';
enum Group_names {
  System = 'Systeme',
  Admin = 'Administrateur',
  Editor = 'Editeur',
  Support = 'Contributeur',
  Member = 'Membre'
}



export const schema = a.schema({
  recordPageView: a.mutation()
    .arguments({ page: a.string().required() })
    .returns(a.boolean())
    .authorization(allow => [allow.guest(), allow.authenticated()])
    .handler(a.handler.function(memberUsage)),

  PageUsageDaily: a.model({
    page: a.string().required(),
    date: a.date().required(),
    views: a.integer().required(),
    ttl: a.integer().required(),
  })
    .identifier(['page', 'date'])
    .authorization(allow => [
      allow.group(Group_names.System).to(['read']),
      allow.group(Group_names.Admin).to(['read']),
    ]),

  recordMemberActivity: a.mutation()
    .arguments({ memberId: a.id().required(), anonymousSessionToken: a.string() })
    .returns(a.boolean())
    .authorization(allow => [allow.authenticated()])
    .handler(a.handler.function(memberUsage)),

  recordAnonymousActivity: a.mutation()
    .arguments({ anonymousSessionToken: a.string() })
    .returns(a.boolean())
    .authorization(allow => [allow.guest()])
    .handler(a.handler.function(memberUsage)),

  AnonymousUsageDaily: a.model({
    date: a.date().required(),
    consultations: a.integer().required(),
    ttl: a.integer().required(),
  })
    .identifier(['date'])
    .authorization(allow => [
      allow.group(Group_names.System).to(['read']),
      allow.group(Group_names.Admin).to(['read']),
    ]),

  MemberUsageDaily: a.model({
    memberId: a.id().required(),
    date: a.date().required(),
    consultations: a.integer().required(),
    ttl: a.integer().required(),
  })
    .identifier(['memberId', 'date'])
    .authorization(allow => [
      allow.group(Group_names.System).to(['read']),
      allow.group(Group_names.Admin).to(['read']),
    ]),

  ticketingClose: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.json())
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(ticketingClose)),

  gameCardAdvance: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.json())
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(gameCardAdvance)),

  mutateGamePlayers: a.mutation()
    .arguments({ gameId: a.id().required(), expectedRoster: a.string(), action: a.json().required() })
    .returns(a.ref('Game'))
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(gamePlayers)),

  onGamePlayersChanged: a.subscription()
    .arguments({ gameId: a.id().required() })
    .for(a.ref('mutateGamePlayers'))
    .handler(a.handler.custom({ entry: './on-game-players-changed.js' }))
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ]),

  manageNfc: a.mutation()
    .arguments({ input: a.json().required() })
    .authorization((allow) => [allow.group(Group_names.System), allow.group(Group_names.Admin)])
    .handler(a.handler.function(nfcManagement))
    .returns(a.json()),

  controlNfcLock: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.json())
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(nfcLock)),

  publishNfcCollector: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.ref('NfcReaderSession'))
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(nfcLock)),

  onNfcCollectorPublished: a.subscription()
    .arguments({ id: a.id().required() })
    .for(a.ref('publishNfcCollector'))
    .handler(a.handler.custom({ entry: './on-nfc-relay.js' }))
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ]),

  publishNfcVerdict: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.ref('NfcScan'))
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(nfcLock)),

  onNfcVerdictPublished: a.subscription()
    .arguments({ sessionId: a.id().required() })
    .for(a.ref('publishNfcVerdict'))
    .handler(a.handler.custom({ entry: './on-nfc-relay.js' }))
    .authorization(allow => [
      allow.group(Group_names.System), allow.group(Group_names.Admin),
      allow.group(Group_names.Editor), allow.group(Group_names.Support),
    ]),

  // custom mutation

  addUserToGroup: a
    .mutation()
    .arguments({
      userId: a.string().required(),
      groupName: a.string().required(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
    ])
    .handler(a.handler.function(addUserToGroup))
    .returns(a.json()),

  removeUserFromGroup: a
    .mutation()
    .arguments({
      userId: a.string().required(),
      groupName: a.string().required(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
    ])
    .handler(a.handler.function(removeUserFromGroup))
    .returns(a.json()),

  confirmUser: a
    .mutation()
    .arguments({
      userId: a.string().required(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
    ])
    .handler(a.handler.function(confirmUser))
    .returns(a.boolean()),

  deleteUser: a
    .mutation()
    .arguments({
      userId: a.string().required(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
    ])
    .handler(a.handler.function(deleteUser))
    .returns(a.boolean()),

  listUsers: a
    .query()
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
    ])
    .handler(a.handler.function(listUsers))
    .returns(a.json()),

  listUsersInGroup: a
    .mutation()
    .arguments({
      groupName: a.string().required(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
      allow.group(Group_names.Editor),
      allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(listUsersInGroup))
    .returns(a.json()),

  processBookEntryActions: a
    .mutation()
    .arguments({
      bookEntryId: a.id().required(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
      allow.group(Group_names.Admin),
      allow.group(Group_names.Editor),
      allow.group(Group_names.Support),
    ])
    .handler(a.handler.function(processBookEntryActions))
    .returns(a.json()),

  sendWebPush: a
    .mutation()
    .arguments({
      topic: a.string().required(),
      title: a.string().required(),
      body: a.string().required(),
      url: a.string().required(),
      subscriptionId: a.string(),
    })
    .authorization((allow) => [
      allow.group(Group_names.System),
    ])
    .handler(a.handler.function(sendWebPush))
    .returns(a.json()),





  // comptabilité

  Operation: a.customType({
    label: a.string().required(),
    member: a.string(),
    values: a.json().required(),
    productCodes:a.string()
  }),

  PurchasedItem: a.customType({
    productId: a.id().required(),
    beneficiaryMemberIds: a.id().array().required(),
    quantity: a.integer().required(),
  }),

  BookEntry: a.model({
    season: a.string().required(),
    date: a.date().required(),
    tag: a.string(),
    stripeTag: a.string(),      // Tag court Stripe (stripe:XXXXX) — lien de réconciliation avec StripeTransaction
    stripeSessionId: a.string(), // Stripe session ID complet (cs_xxx) — pour annulation BookEntry-first
    status: a.enum(['pending', 'confirmed', 'cancelled']),
    purchasedItems: a.ref('PurchasedItem').array(),
    amounts: a.json().required(),
    operations: a.ref('Operation').array().required(),

    transaction_id: a.string().required(),
    cheque_ref: a.string(),
    deposit_ref: a.string(),
    bank_report: a.string(),
    invoice_ref: a.string(),
    ticketingClosureId: a.id(),
    // product_tag: a.string(), // pour faciliter le filtrage des ventes en compta (ex: "PAF Tournoi XYZ")

  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update']),
      allow.group(Group_names.Editor).to(['read', 'create']),
      allow.group(Group_names.Support).to(['read', 'create']),
      // Online checkout (BookEntry-first) needs member-side create before Stripe redirect.
      allow.group(Group_names.Member).to(['read', 'create']),

    ]),

  // carnet de parties 

  PlayBook: a.model({
    id: a.id().required(),
    initial_qty: a.integer().required(),
    licenses: a.string().array().required(),
    stamps: a.string().array().required(),
    comment: a.string(),
    manual_creation: a.boolean(),
    bookEntry_id: a.string(),
  })
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read','create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read','create', 'update']),
      allow.group(Group_names.Support).to(['read','create', 'update']),
      // Temporary workaround: online checkout creates the PlayBook from the member frontend.
      allow.group(Group_names.Member).to(['read', 'create']),

    ]),



  // tournois joués


  Game: a.model({
    gameId: a.id().required(),
    season: a.string().required(),
    fee_rate: a.string().required(),
    member_trn_price: a.float().required(),
    non_member_trn_price: a.float().required(),
    fees_doubled: a.boolean().required(),
    alphabetic_sort: a.boolean().required(),
    tournament: a.customType({
      id: a.integer().required(),
      name: a.string().required(),
      date: a.string().required(),
      time: a.string().required()
    }),
    gamers: a.json().required(),
    playersVersion: a.integer(),
    rosterSource: a.string(),
  })
    .identifier(['gameId'])
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read']),


    ]),

  GameCheckIn: a.model({
    gameId: a.id().required(),
    license: a.string().required(),
    mode: a.string().required(),
    source: a.string().required(),
    updatedBy: a.string().required(),
  })
    .identifier(['gameId', 'license'])
    .secondaryIndexes((index) => [
      index('gameId').queryField('gameCheckInsByGame'),
    ])
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
    ]),

  TournamentCashierRole: a.enum(['pointage', 'boutique']),
  TournamentCashierPresence: a.model({
    id: a.id().required(),
    gameId: a.id().required(),
    role: a.ref('TournamentCashierRole').required(),
    ttl: a.integer().required(),
  })
    .identifier(['id'])
    .secondaryIndexes(index => [index('gameId').queryField('cashierPresenceByGame')])
    .authorization(allow => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
    ]),

  GameFeeConfiguration: a.model({
    gameId: a.id().required(),
    feeRate: a.string().required(),
    memberPrice: a.float().required(),
    nonMemberPrice: a.float().required(),
    feesDoubled: a.boolean().required(),
    paymentPreference: a.enum(['card', 'euro']),
    updatedBy: a.string().required(),
  })
    .identifier(['gameId'])
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
    ]),

  GameSettlement: a.model({
    gameId: a.id().required(),
    status: a.string().required(),
    lockedBy: a.string().required(),
    error: a.string(),
    phase: a.string(),
    resumeToken: a.string(),
    tabId: a.string(),
    clientBuild: a.string(),
    startedAt: a.datetime(),
    heartbeatAt: a.datetime(),
    totalCardPayers: a.integer(),
    processedCardPayers: a.integer(),
    processedLicenses: a.string().array(),
    activeLicense: a.string(),
    activeStampCountBefore: a.integer(),
    activeStampsRequired: a.integer(),
    errorPhase: a.string(),
    errorAt: a.datetime(),
    errorDetails: a.string(),
  })
    .identifier(['gameId'])
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
    ]),

  // Adhérents et personal data

  MemberGender: a.enum(['M', 'F', 'U']),
  MemberLifecycleStatus: a.enum(['ACTIVE', 'ARCHIVED', 'BANNED']),
  MemberNfcCardStatus: a.enum(['ACTIVE', 'DISABLED']),
  NfcCardKind: a.enum(['WHITE', 'PERSONAL']),
  NfcStockState: a.enum(['AVAILABLE', 'ASSIGNED', 'LOST', 'RETIRED']),
  NfcRequestStage: a.enum(['REQUESTED', 'ORDERED', 'RECEIVED', 'DELIVERED', 'CANCELLED']),
  NfcCollectorStatus: a.enum(['active', 'paused', 'stopped']),
  NfcScanResult: a.enum(['pending', 'accepted', 'refused', 'read']),


  Member: a.model({
    license_number: a.string().required(),
    email: a.string().required(),
    gender: a.ref('MemberGender'),
    firstname: a.string(),
    lastname: a.string(),
    birthdate: a.string(),
    city: a.string(),
    phone_one: a.string(),
    orga_license_name: a.string(),
    is_sympathisant: a.boolean(),
    license_status: a.string(),
    license_taken_at: a.string(),
    register_date: a.string(),
    accept_mailing: a.boolean(),
    membership_date: a.string(),
    person_id: a.integer(),
    memberStatus: a.string(),
    lifecycleStatus: a.ref('MemberLifecycleStatus').required(),
    lifecycleChangedAt: a.string(),
    lifecycleChangedBy: a.string(),
    lifecycleReason: a.string(),
    iv: a.integer(),
    iv_code: a.string(),

  })
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
      allow.group(Group_names.Member).to(['read', 'update']),

    ]),

  MemberNfcCard: a.model({
    uid: a.string().required(),
    licenseNumber: a.string(),
    status: a.ref('MemberNfcCardStatus').required(),
    assignedAt: a.datetime(),
    assignedBy: a.string(),
    kind: a.ref('NfcCardKind'),
    stockState: a.ref('NfcStockState'),
  })
    .identifier(['uid'])
    .secondaryIndexes((index) => [
      index('licenseNumber').queryField('memberNfcCardsByLicense'),
    ])
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read']),
      allow.group(Group_names.Admin).to(['read']),
    ]),

  NfcCardRequest: a.model({
    licenseNumber: a.string().required(),
    stage: a.ref('NfcRequestStage').required(),
    orderReference: a.string(),
    orderQuantity: a.integer(),
    uid: a.string(),
  }).identifier(['licenseNumber']).authorization((allow) => [
    allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
  ]),

  NfcImportBatch: a.model({
    id: a.id().required(),
    filename: a.string().required(),
    actor: a.string().required(),
    rows: a.json().required(),
    results: a.json().required(),
    cursor: a.integer().required(),
  }).authorization((allow) => [
    allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
  ]),

  NfcHistory: a.model({
    id: a.id().required(),
    subject: a.string().required(),
    action: a.string().required(),
    actor: a.string().required(),
    before: a.json(),
    after: a.json(),
  }).secondaryIndexes((index) => [index('subject').queryField('nfcHistoryBySubject')])
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
    ]),

  // Produits à la vente (unifié back-office + Stripe)

  SaleItem: a.model({
    id: a.id().required(),
    name: a.string().required(),          // label court (Stripe + back)
    productCode: a.string(),              // code produit interne (optionnel)
    description: a.string().required(),   // label long
    glyph: a.string().required(),         // icône UI back-office
    price: a.float().required(),          // en euros (source of truth — prix total de l'achat)
    nonMemberPrice: a.float(),            // tarif facultatif pour les non-adhérents en billetterie
    account: a.string().required(),       // compte compta (ex: "CAR")
    paired: a.boolean().required(),       // produit couplé (paire de membres)
    currency: a.string().required(),      // "EUR" par défaut
    stripeEnabled: a.boolean().required(), // vendable en ligne
    active: a.boolean().required(),
    shopEnabled: a.boolean(),          // visible dans Shop (vente nominative adhérent)
    batchEnabled: a.boolean(),         // visible dans CollecteVente (vente en batch/événement)
    fulfillmentAction: a.enum(['CREATE_PLAYBOOK', 'SETTLE_TICKETING_RESERVATION']),
    fulfillmentParameters: a.json(),
  })
    .identifier(['id'])
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create']),
      allow.group(Group_names.Support).to(['read', 'create']),
      allow.group(Group_names.Member).to(['read']),
    ]),

  FulfillmentExecution: a.model({
    id: a.id().required(),
    bookEntryId: a.id().required(),
    purchasedItemIndex: a.integer().required(),
    actionType: a.string().required(),
    status: a.enum(['completed', 'failed']),
    resultId: a.id(),
    error: a.string(),
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read']),
    ]),

  TicketingReservationStatus: a.enum(['reserved', 'sold', 'cancelled']),
  TicketingPaymentMode: a.enum(['cash', 'cheque', 'card', 'other']),
  TicketingPaymentStatus: a.enum(['active', 'cancelled']),

  TicketingReservation: a.model({
    season: a.string().required(),
    date: a.date().required(),
    eventTitle: a.string().required(),
    reservationKey: a.string().required(),
    memberId: a.string(),
    memberName: a.string().required(),
    isMember: a.boolean().required(),
    expectedProductId: a.string(),
    reservationStatus: a.ref('TicketingReservationStatus').required(),
    paidAmount: a.float(),
    paidAccount: a.string(),
    paidProductId: a.string(),
    paymentMode: a.ref('TicketingPaymentMode'),
    paymentId: a.string(),
    paidAt: a.datetime(),
    accountedAt: a.datetime(),
    source: a.string(),
    paidChannel: a.string(),                 // 'billetterie' | 'caisse' | 'en_ligne'
    bookEntryId: a.string(),                 // écriture de la vente en caisse ou en ligne (déjà comptabilisée)
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read']),
    ]),

  TicketingPayment: a.model({
    season: a.string().required(),
    date: a.date().required(),
    eventTitle: a.string().required(),
    status: a.ref('TicketingPaymentStatus').required(),
    paymentMode: a.ref('TicketingPaymentMode').required(),
    totalAmount: a.float().required(),
    reservationCount: a.integer().required(),
    accountedAt: a.datetime(),
    productId: a.string(),                   // produit (événement) encaissé
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read']),
    ]),

  TicketingClosure: a.model({
    eventId: a.string().required(),
    eventTitle: a.string().required(),
    season: a.string().required(),
    date: a.date().required(),
    productUpdatedAt: a.string().required(),
    depositConfirmed: a.boolean(),
    reconciliation: a.json().required(),
    unpaidReservations: a.json(),
    entryIds: a.string().array().required(),
    fingerprint: a.string().required(),
    sequence: a.integer(),
    latestSequence: a.integer(),
    reopened: a.boolean(),
  }).authorization((allow) => [
    allow.group(Group_names.System).to(['read']),
    allow.group(Group_names.Admin).to(['read']),
    allow.group(Group_names.Editor).to(['read']),
    allow.group(Group_names.Support).to(['read']),
  ]),


  // Stripe Transactions (paiements par carte)
  StripeTransaction: a.model({
    id: a.id().required(),
    stripeSessionId: a.string().required(),  // Stripe Checkout session ID (cs_xxx)
    stripeTag: a.string(),                   // Tag court (stripe:XXXXX) — même valeur que BookEntry.stripeTag
    bookEntryId: a.string(),                 // ID du BookEntry associé (BookEntry-first)
    buyerMemberId: a.string(),               // DynamoDB Member ID de l'acheteur
    // Statuts internes + états Stripe d'abandon/expiration utilisés par la réconciliation.
    status: a.enum(['pending', 'completed', 'failed', 'abandoned', 'canceled', 'incomplete', 'expired']),
    amountCents: a.integer().required(),
    currency: a.string().required(),
    customerEmail: a.string(),
    confirmationEmailSentAt: a.string(),
    confirmationEmailProcessingAt: a.string(),
    confirmationEmailError: a.string(),
    stripeMeta: a.json(),                    // season, date, memberName, amounts...
    processed: a.boolean(),                  // true après confirmation frontend
    source: a.string(),                      // 'terminal' pour paiement TPE, absent pour Checkout
    amountFeesCents: a.integer(),            // frais Stripe prélevés (pour Phase 2 reconciliation)
    amountNetCents: a.integer(),             // montant net reçu = amountCents - amountFeesCents
    reconciledAt: a.string(),                // date/heure de la réconciliation avec payout Stripe
    payoutId: a.string(),                    // Stripe payout ID (pour tracer le virement bancaire)
    ttl: a.integer(),                        // TTL DynamoDB (epoch seconds) — purge auto après 3 ans
  })
    .identifier(['id'])
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read']),
    ]),

  MailingList: a.model({
    title: a.string().required(),
    owner: a.string().required(),
    members: a.string().array().required(),
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
    ]),

  // Site web


  Snippet: a.model({
    title: a.string().required(),
    subtitle: a.string().required(),
    content: a.string().required(),
    public: a.boolean().required(),
    featured: a.boolean(),
    image: a.string(),
    file: a.string(),
    folder: a.string(),
    documentPath: a.string(),
    ownerPageId: a.id().required(),
    publishedAt: a.string(),
  })
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read']),
      allow.group(Group_names.Member).to(['read']),

    ]),


  Page: a.model({
    id: a.id().required(),
    title: a.string().required(),
    template: a.string().required(),
    snippet_ids: a.string().array().required(),
  })
    .identifier(['id'])
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read']),
      allow.group(Group_names.Member).to(['read']),

    ]),



  NavItem: a.model({
    sandbox: a.boolean().required(),
    type: a.string().required(),
    label:a.string().required(),
    slug: a.string().required(),
    path: a.string().required(),
    rank: a.integer().required(),
    logging_criteria: a.string().required(),
    group_level: a.integer().required(),
    position: a.enum(['Navbar', 'Footer', 'Brand']),
    // optional params
    pre_label: a.string(),
    parent_id: a.string(),
    page_id: a.string(),
    page_title: a.string(),
    extra_parameter: a.string(), // generic parameter value for plugins (url, filename, etc.)
    extra_parameter_label: a.string(), // key name for route.data (e.g. 'external_url', 'pdf_src')
    plugin_name: a.string(),
  })
    .authorization((allow) => [
      allow.guest().to(['read']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read']),
      allow.group(Group_names.Member).to(['read']),

    ]),

    
  // Suivi des visites (analytics interne) - niveau session

  VisitSession: a.model({
    sessionId: a.string().required(),
    date: a.string().required(),
    yearMonth: a.string().required(),
    firstSeenAt: a.string().required(),
    lastSeenAt: a.string().required(),
    pageViewCount: a.integer().required(),
    observedPageViews: a.integer(),
    entryPage: a.string(),
    authenticated: a.boolean().required(),
    groupName: a.string(),
    section: a.string().required(),
    ttl: a.integer().required(),
  })
    .identifier(['sessionId'])
    .authorization((allow) => [
      allow.guest().to(['read', 'create', 'update']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
      allow.group(Group_names.Member).to(['read', 'create', 'update']),
    ]),

  // Suivi des visites (analytics interne) - agrégat journalier

  VisitDailyStat: a.model({
    date: a.string().required(),
    section: a.string().required(),
    yearMonth: a.string().required(),
    totalSessions: a.integer().required(),
    authenticatedSessions: a.integer().required(),
    anonymousSessions: a.integer().required(),
    pageViews: a.integer().required(),
  })
    .identifier(['date', 'section'])
    .authorization((allow) => [
      allow.guest().to(['read', 'create', 'update']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
      allow.group(Group_names.Member).to(['read', 'create', 'update']),
    ]),


  // ── Sondages ─────────────────────────────────────────────────────────────

  Survey: a.model({
    title: a.string().required(),
    description: a.string(),
    footerNote: a.string(),
    status: a.enum(['draft', 'active', 'closed']),
    closingDate: a.string().required(),
    productTag: a.string(),
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read', 'create', 'update', 'delete']),
    ]),

  SurveyDetailOption: a.customType({
    value: a.string().required(),
    label: a.string().required(),
  }),

  SurveyQuestionOption: a.customType({
    value: a.string().required(),
    label: a.string().required(),
    keyword: a.string(),
    nextAction: a.enum(['NEXT', 'END']),
    payTag: a.boolean(),
    detailPrompt: a.string(),
    detailOptions: a.ref('SurveyDetailOption').array(),
    detailOptionsOrigin: a.enum(['manual', 'memberImport']),
    commentEnabled: a.boolean(),
    commentPrompt: a.string(),
  }),

  SurveyQuestion: a.model({
    surveyId: a.string().required(),
    order: a.integer().required(),
    text: a.string().required(),
    resultLabel: a.string(),
    detailResultLabel: a.string(),
    commentResultLabel: a.string(),
    options: a.ref('SurveyQuestionOption').array().required(),
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read', 'create', 'update', 'delete']),
    ]),

  SurveyResponse: a.model({
    surveyId: a.string().required(),
    surveyTokenId: a.string(),           // token UUID associé (accès sans login)
    memberId: a.string().required(),     // license_number ou cognitoId
    memberEmail: a.string().required(),
    memberName: a.string(),              // prénom + nom pour le tableau admin
    answers: a.json().required(),        // { [questionId]: { optionValue, detailValue?, comment? } }
    paymentStatus: a.enum(['notApplicable', 'payable']),
    paymentProductId: a.string(),
    requiresReconfirmation: a.boolean(),
    // poll: 'submitted' | rsvp: 'confirmed' | 'declined' | 'cancelled'
    status: a.string(),
    submittedAt: a.string(),             // ISO date de la dernière modification
  })
    .authorization((allow) => [
      allow.guest().to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read', 'create', 'update', 'delete']),
    ]),

  PushSubscription: a.model({
    id: a.string().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    owner: a.string().authorization((allow) => [
      allow.owner().to(['read', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    endpoint: a.string().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    p256dh: a.string().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    auth: a.string().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    expirationTime: a.float(),
    news: a.boolean().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    partner: a.boolean().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    alerts: a.boolean().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    userAgent: a.string(),
    firstSubscribedAt: a.string().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
    lastSeenAt: a.string().required().authorization((allow) => [
      allow.owner().to(['create', 'read', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),
  })
    .identifier(['id'])
    .authorization((allow) => [
      allow.owner().to(['create', 'update', 'delete']),
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    ]),

  // Tokens pour accès mail sans login (UUID v4, validés côté Lambda)
  SurveyToken: a.model({
    token: a.string().required(),        // UUID v4 — clé primaire
    surveyId: a.string().required(),
    memberId: a.string().required(),
    memberEmail: a.string().required(),
    memberName: a.string(),
    expiresAt: a.string().required(),    // = closingDate du sondage
    lastActivityAt: a.string(),          // dernière action (vote, annulation, rétablissement)
  })
    .identifier(['token'])
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Member).to(['read', 'create', 'update', 'delete']),
    ]),

    // Assistance requests

AssistanceRequest: a.model({
  nom: a.string().required(),
  prenom: a.string().required(),
  email: a.string().required(),
  type: a.string().required(),
  texte: a.string().required(),
  status: a.string().required(),
  ttl: a.integer(),                        // TTL DynamoDB (epoch seconds) — purge auto après résolution
})
.authorization((allow) => [
  allow.guest().to(['create']),
  allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
    allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
    allow.group(Group_names.Editor).to(['read', 'create', 'update', 'delete']),
    allow.group(Group_names.Support).to(['read', 'create', 'update', 'delete']),
    allow.group(Group_names.Member).to(['read', 'create', 'update', 'delete']),
  ]),

  // ─── Paiement CB via ppTPE (conf A : PC → AppSync → ppTPE → WisePad 3) ───
  // PC crée le PaymentRequest (status: pending), ppTPE le reçoit via subscription,
  // exécute le paiement Terminal, puis met à jour le status.

  PaymentRequest: a.model({
    clientSecret: a.string().required(),     // Stripe PaymentIntent client_secret
    paymentIntentId: a.string().required(),  // Stripe pi_xxx
    amountCents: a.integer().required(),
    memberName: a.string().required(),
    season: a.string().required(),
    date: a.string().required(),
    bookEntryId: a.string(),                 // BookEntry à mettre à jour après paiement
    buyerMemberId: a.id(),
    stripeTag: a.string(),                   // pour réconciliation
    status: a.enum(['available', 'reserved', 'pending', 'processing', 'success', 'failed', 'cancelled']),
    reservationId: a.string(),
    origin: a.enum(['shop', 'pointage', 'ticketing']),
    errorMessage: a.string(),                // message d'erreur si status=failed
    ttl: a.integer(),                        // purge auto DynamoDB (epoch seconds, ~24h)
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
    ]),
  TPEPaymentResult: a.model({
    reservationId: a.string().required(),
    origin: a.enum(['shop', 'pointage', 'ticketing']),
    status: a.enum(['success', 'failed', 'cancelled']),
    paymentIntentId: a.string().required(),
    bookEntryId: a.string(),
    buyerMemberId: a.id(),
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create']),
      allow.group(Group_names.Admin).to(['read', 'create']),
      allow.group(Group_names.Editor).to(['read', 'create']),
      allow.group(Group_names.Support).to(['read', 'create']),
    ]),
  // ─── État de connexion ppTPE (Android publie, PC souscrit) ───
  // ppTPE Android crée/met à jour cette entrée quand il connecte un reader.
  // Le PC souscrit via observeQuery pour afficher l'état réel en temps réel.
  TPESession: a.model({
    readerLabel: a.string(),         // ex: 'WisePad 3', 'Stripe Reader S700 Simulator'
    readerSerial: a.string(),        // serial du reader (identifiant unique)
    status: a.enum(['scanning', 'connected', 'disconnected']),
    ttl: a.integer(),                // purge auto DynamoDB (epoch seconds, ~24h)
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
    ]),
  // ─── Badgeuse NFC Bluetooth via ppTPE (tablette ↔ fees-collector) ───
  // ppTPE publie l'état de son ACR1555U (heartbeat 15 s) ; fees-collector y publie
  // l'état de sa session de pointage (champs collector*, heartbeat 15 s).
  NfcReaderSession: a.model({
    id: a.id().required().authorization(allow => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
    ]),
    readerName: a.string(),            // ex: 'ACR1555U-A1-001714 PICC'
    status: a.enum(['scanning', 'ready', 'not_found', 'error', 'stopped']),
    message: a.string(),
    readerUpdatedAt: a.integer(),      // epoch seconds, heartbeat ppTPE
    readerBattery: a.integer(),        // niveau de batterie ACR en %, null si inconnu
    collectorStatus: a.ref('NfcCollectorStatus').authorization(allow => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
      allow.group(Group_names.Editor).to(['read']), allow.group(Group_names.Support).to(['read']),
    ]),
    collectorTournament: a.string().authorization(allow => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
      allow.group(Group_names.Editor).to(['read']), allow.group(Group_names.Support).to(['read']),
    ]),
    collectorMessage: a.string().authorization(allow => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
      allow.group(Group_names.Editor).to(['read']), allow.group(Group_names.Support).to(['read']),
    ]),
    collectorUpdatedAt: a.integer().authorization(allow => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
      allow.group(Group_names.Editor).to(['read']), allow.group(Group_names.Support).to(['read']),
    ]),
    collectorSequence: a.integer().authorization(allow => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
      allow.group(Group_names.Editor).to(['read']), allow.group(Group_names.Support).to(['read']),
    ]),
    ttl: a.integer(),                  // purge auto DynamoDB (epoch seconds, ~1h)
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
    ]),
  // Une lecture de carte publiée par ppTPE ; fees-collector y inscrit le résultat.
  NfcScan: a.model({
    uid: a.string().required(),        // UID normalisé, hexadécimal majuscule
    readerName: a.string(),
    sessionId: a.string().required(),  // NfcReaderSession émettrice
    result: a.ref('NfcScanResult').authorization(allow => [
      allow.group(Group_names.System).to(['read', 'create']), allow.group(Group_names.Admin).to(['read', 'create']),
      allow.group(Group_names.Editor).to(['read', 'create']), allow.group(Group_names.Support).to(['read', 'create']),
    ]),
    message: a.string().authorization(allow => [
      allow.group(Group_names.System).to(['read']), allow.group(Group_names.Admin).to(['read']),
      allow.group(Group_names.Editor).to(['read']), allow.group(Group_names.Support).to(['read']),
    ]),
    ttl: a.integer(),                  // purge auto DynamoDB (epoch seconds, ~1h)
  })
    .authorization((allow) => [
      allow.group(Group_names.System).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Admin).to(['read', 'create', 'update', 'delete']),
      allow.group(Group_names.Editor).to(['read', 'create', 'update']),
      allow.group(Group_names.Support).to(['read', 'create', 'update']),
    ]),
}).authorization((allow) => [
  allow.resource(processBookEntryActions).to(['mutate']),
  allow.resource(stripeWebhooks).to(['mutate']),
]);
export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
    // apiKeyAuthorizationMode: { expiresInDays: 30 }
  },
  // apiKeyAuthorizationMode: { expiresInDays: 2}
});
