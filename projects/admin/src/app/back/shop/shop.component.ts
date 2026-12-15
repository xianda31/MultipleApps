import { AfterViewInit, Component, Input, OnDestroy, OnInit, TemplateRef, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { NgbOffcanvas, NgbOffcanvasRef, NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { FormGroup, FormControl, Validators, ReactiveFormsModule, FormsModule } from '@angular/forms';
import { LicenseStatus, Member } from '../../common/interfaces/member.interface';
import { CartService } from './cart/cart.service';
import { CommonModule } from '@angular/common';
import { InputMemberComponent } from '../input-member/input-member.component';
import { BookEntry, Expense, Revenue, Session } from '../../common/interfaces/accounting.interface';
import { AuthentificationService } from '../../common/authentification/authentification.service';
import { Product } from '../products/product.interface';
import { CartComponent } from './cart/cart.component';
import { MembersService } from '../../common/services/members.service';
import { ToastService } from '../../common/services/toast.service';
import { resolveGlyph } from '../../common/utilities/account-glyph.mapper';
import { StripeCheckoutOrchestrator } from './stripe-checkout/stripe-checkout.orchestrator';
import { ShopInitializationService } from './services/shop-initialization.service';
import { BuyerContextService } from './services/buyer-context.service';
import { ShopProductService } from './services/shop-product.service';
import { StripeTerminalService } from './services/stripe-terminal.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { CartItem, PaymentMode } from './cart/cart.interface';
import { CardPaymentOrchestratorService } from '../services/card-payment-orchestrator.service';
import { CardSaleService } from '../services/card-sale.service';
import { SharedTpeStatusComponent } from './shared-tpe-status.component';
import { TpeReaderIndicatorComponent } from './tpe-reader-indicator.component';
import { BookService, FulfillmentError } from '../services/book.service';
import { EventTicketGuardService, SETTLE_TICKETING_RESERVATION } from '../collecte/event-ticket-guard.service';
import { Subscription } from 'rxjs';
import { FeesCollectorComponent } from '../fees/fees-collector/fees-collector.component';
import { ShopProductCardComponent } from './shop-product-card.component';

interface ProductType {
  code: string;
  products: Product[];
  glyph: string;
}

/**
 * ShopComponent — Interface de gestion des ventes (cartes, adhésions, produits)
 *
 * MODES D'OPÉRATION:
 * • onlineMode=true (route: StripeOnlineShop)
 *   - Mode encaisse magasin via Stripe Checkout
 *   - Buyer auto-défini = logged_member (client final)
 *   - Panier temps réel, paiement en ligne
 *   - Webhooks Stripe auto-complètent la transaction
 *
 * • onlineMode=false (route: Shop + query param ?buyerId=xxx)
 *   - Mode vente offline (vendeur présent)
 *   - Buyer sélectionnable via InputMemberComponent
 *   - Buyer peut être pré-sélectionné via buyerId query param
 *   - Paiement: chèque, espèces, tampons, crédit
 *   - Panier manuel, sauvegarde immédiate
 *
 * FONCTIONNALITÉS PRINCIPALES:
 * • Sélection de produits par catégorie (cartes, adhésions, perfectionnement, etc.)
 * • Gestion des payees (paiement effectué par autre membre que buyer)
 * • Support produits paired (2 membres, ex: adhésion couple)
 * • Affichage dette/avoirs du buyer
 * • Panier éditable: quantité, payee, prix si admin/editor
 * • Validation Stripe côté serveur (montants, produits, payees)
 * • Bootstrapping session (date, saison, droits, opérations compta)
 *
 * INTEGRATION:
 * • Acheteur éventuellement présélectionné via ?buyerId=xxx en offline
 * • Réconciliation Stripe via observables isSuccess$/receiptUrl$
 */

@Component({
  selector: 'app-shop',
  standalone: true,
  imports: [ReactiveFormsModule, CommonModule, FormsModule, NgbTooltipModule, InputMemberComponent, CartComponent, SharedTpeStatusComponent, TpeReaderIndicatorComponent, FeesCollectorComponent, ShopProductCardComponent],
  templateUrl: './shop.component.html',
  styleUrl: './shop.component.scss'
})
export class ShopComponent implements OnInit, OnDestroy, AfterViewInit {
  @ViewChild('buyerInput') buyerInput?: InputMemberComponent;
  @ViewChild(FeesCollectorComponent) tournamentCollector?: FeesCollectorComponent;

  @Input() member_id: string | null = null;
  @Input() onlineMode !: boolean;
  @Input() embedded = false;
  tournamentPanelVisible = false;
  members: Member[] = [];
  membersLoading = true;

  cart_is_valid = true;
  license_paied = false;
  membership_paied = false;
  message: string = '';

  session: Session = { date: '', season: '', };
  debt_amount = 0;
  asset_amount = 0;

  operations: (Revenue | Expense)[] = [];

  products_array: Map<string, Product[]> = new Map();
  productTypes: ProductType[] = [];
  selectedProductType = '';
  mobileView: 'products' | 'cart' | 'tournament' = 'products';
  catalogueOpen = false;
  private catalogueRef?: NgbOffcanvasRef;
  private productTypeDescriptions = new Map<string, string>();

  logged_member: Member | null = null;
  canEditPrice = false;  // Autorisé pour Admin, Editor, System seulement
  private allProducts: Product[] = [];
  isSaving: boolean = false;  // For non-Stripe cart confirmation
  private stripeCheckoutPrepared = false;  // Éviter les doublons
  onlinePaymentActive: boolean = true;
  minimumCbAmount: number | null = null;
  private checkoutStateSubscription?: Subscription;
  private bookEntriesSubscription?: Subscription;
  private bookEntriesLoadingSubscription?: Subscription;
  private cartSubscription?: Subscription;
  private membersSubscription?: Subscription;
  private buyerFormSubscription?: Subscription;
  private loggedMemberSubscription?: Subscription;
  private buyerRevision = 0;
  buyerBalanceLoading = false;
  buyerBalanceReady = false;
  buyerBalanceMessage = '';
  private buyerBalance = { debtAmount: 0, assetAmount: 0 };
  private successBannerTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSuccessSessionId: string | null = null;
  private bookEntriesReady = false;
  private shouldNotifyBuyerFlagsAfterSync = false;
  private cartItemsSnapshot: CartItem[] = [];
  addedToCart = false;
  private addedToCartTimer?: ReturnType<typeof setTimeout>;
  get cartItemCount(): number {
    return this.cartItemsSnapshot.length;
  }

  get mobileTournamentSelected(): boolean {
    return !this.onlineMode && !this.embedded && this.tournamentPanelVisible && this.mobileView === 'tournament';
  }

  get mobileProductsSelected(): boolean {
    return this.mobileView === 'products' || (this.mobileView === 'tournament' && !this.mobileTournamentSelected);
  }

  get hasPendingSale(): boolean {
    return this.isSaving || this.tpePaymentInProgress || this.showPairedModal || this.cartItemsSnapshot.length > 0;
  }

  canLeave(): boolean | Promise<boolean> {
    return this.tournamentCollector?.canLeave() ?? true;
  }

  openTournamentPanel(): void {
    this.tournamentPanelVisible = true;
    this.mobileView = 'tournament';
  }

  closeTournamentPanel(): void {
    this.tournamentPanelVisible = false;
    if (this.mobileView === 'tournament') this.mobileView = 'products';
  }
  private traceModeEnabled = false;
  membershipCheckoutBlocked = false;
  membershipCheckoutWarning = '';
  accountingCheckoutBlocked = false;
  accountingCheckoutWarning = '';
  eventTicketCheckoutBlocked = false;
  eventTicketCheckoutWarning = '';
  private eventTicketRevision = 0;

  get checkoutBlocked(): boolean {
    return !this.buyerBalanceReady || this.buyerBalanceLoading
      || this.accountingCheckoutBlocked || this.membershipCheckoutBlocked || this.eventTicketCheckoutBlocked;
  }

  get checkoutWarning(): string {
    return this.buyerBalanceMessage || this.accountingCheckoutWarning || this.membershipCheckoutWarning
      || this.eventTicketCheckoutWarning;
  }

  // ── TPE (Stripe Terminal) ──────────────────────────────────
  tpePaymentActive: boolean = false;
  tpePaymentInProgress: boolean = false;
  // État réactif : alimenté par shopInit (AppSync TPESession en remote, BLE en local)
  tpeReaderConnected: boolean = false;
  tpeReaderLabel: string = '';
  tpeReaderScanning: boolean = false;

  // Sur PC (Electron/web) : toujours mode distant — WisePad 3 est côté Android.
  get tpeRemoteMode(): boolean {
    return this.cardPaymentOrchestrator.isRemoteMode;
  }

  get tpeSharedAvailable(): boolean {
    if (!this.stripeTerminal.sharedTpeEnabled) return true;
    const request = this.stripeTerminal.sharedRequest$.value;
    return request === null || request?.status === 'available';
  }

  /** Montant en attente du paiement distant (pour affichage dans le bandeau). */
  get remotePendingAmount(): number {
    return this.stripeTerminal.remotePendingAmount$.value;
  }

  // STRIPE OBSERVABLES (from orchestrator) - as getters to avoid initialization order issues
  get isProcessing$() { return this.stripeCheckout.isProcessing$; }
  get isSuccess$() { return this.stripeCheckout.isSuccess$; }
  get receiptUrl$() { return this.stripeCheckout.receiptUrl$; }
  get shouldShowSpinner$() { return this.stripeCheckout.shouldShowSpinner$; }
  get shouldShowSuccess$() { return this.stripeCheckout.shouldShowSuccess$; }
  // Utilise l'URL courante → fonctionne quelle que soit la route (back test, front menu dynamique, etc.)
  onlineSuccesUrl = `${window.location.origin}${window.location.pathname}?checkout=success`;
  onlineCancelUrl = `${window.location.origin}${window.location.pathname}?checkout=cancel`;

  // Paired product modal state
  showPairedModal = false;
  pendingPairedProduct: Product | null = null;
  pairedSecondMember: Member | null = null;

  buyerForm: FormGroup = new FormGroup({
    buyer: new FormControl(null, Validators.required),
  });


  get buyer() { return this.buyerForm.get('buyer')?.value as Member | null }


  constructor(
    private cartService: CartService,
    private membersService: MembersService,
    private toastService: ToastService,
    private auth: AuthentificationService,
    private route: ActivatedRoute,
    private router: Router,
    readonly stripeCheckout: StripeCheckoutOrchestrator,
    private shopInit: ShopInitializationService,
    private buyerContext: BuyerContextService,
    private shopProducts: ShopProductService,
    private systemDataService: SystemDataService,
    private stripeTerminal: StripeTerminalService,
    private cardPaymentOrchestrator: CardPaymentOrchestratorService,
    private bookService: BookService,
    private eventTicketGuard: EventTicketGuardService,
    private cardSale: CardSaleService,
    private offcanvas: NgbOffcanvas,
  ) {}

  ngAfterViewInit(): void {
    if (!this.onlineMode && !this.buyer) {
      setTimeout(() => this.focusBuyerInput());
    }
  }

  ngOnInit(): void {
    // Apply default for @Input (not auto-applied by Angular)
    this.onlineMode ??= true;

    this.checkoutStateSubscription = this.stripeCheckout.checkoutState$.subscribe((state) => {
      if (state.checkoutPhase.phase === 'success') {
        const sessionId = state.checkoutPhase.sessionId;
        if (this.lastSuccessSessionId !== sessionId) {
          this.lastSuccessSessionId = sessionId;
          this.toastService.showSuccess('Paiement confirmé', 'Reçu Stripe disponible.');
        }
        this.scheduleSuccessBannerDismiss();
      } else {
        this.clearSuccessBannerTimer();
        if (state.checkoutPhase.phase === 'idle') {
          this.lastSuccessSessionId = null;
        }
      }
    });

    this.systemDataService.get_configuration().subscribe(conf => {
      this.productTypeDescriptions = new Map(
        conf.revenue_and_expense_tree.revenues.map((revenue) => [revenue.key, revenue.description]),
      );
      const accountingState = this.systemDataService.get_accounting_season_state();
      this.accountingCheckoutBlocked = !accountingState.writesAllowed;
      this.accountingCheckoutWarning = this.accountingCheckoutBlocked
        ? `Saison ${accountingState.calendarSeason} non initialisée : ventes temporairement bloquées`
        : '';
      this.traceModeEnabled = !!conf.trace_mode;
      this.onlinePaymentActive = conf.online_payment_active && !this.accountingCheckoutBlocked;
      this.tpePaymentActive = conf.tpe_payment_active && !this.accountingCheckoutBlocked;
      this.minimumCbAmount = conf.minimum_cb_amount;
      // Lancer l'auto-connexion TPE dès que la config est connue
      if (!this.onlineMode) {
        this.shopInit.initTPE(this.tpePaymentActive).catch(console.error);
      }
    });
    // Brancher les observables TPE du service sur les champs locaux
    this.shopInit.tpeReaderConnected$.subscribe(v => this.tpeReaderConnected = v);
    this.shopInit.tpeReaderLabel$.subscribe(v => this.tpeReaderLabel = v);
    this.shopInit.tpeScanning$.subscribe(v => this.tpeReaderScanning = v);

    const routeOnlineMode = this.route.snapshot.data['onlineMode'];
    if (!this.embedded && routeOnlineMode !== undefined) {
      this.onlineMode = routeOnlineMode;
    }

    // Initialize shop session (date, season, operations, permissions)
    this.shopInit.initializeShop().then((state) => {
      this.session = state.session;
      this.operations = state.operations;
      this.canEditPrice = state.canEditPrice;
      this.validateMembershipGuardrailBeforeCheckout();

      this.bookEntriesReady = this.bookService.is_book_entries_loaded();

      this.bookEntriesLoadingSubscription = this.bookService.loading$.subscribe((loading) => {
        this.bookEntriesReady = !loading && this.bookService.is_book_entries_loaded();
      });

      // Keep operations in sync after initial load (important in dev refresh flows).
      this.bookEntriesSubscription = this.bookService.list_book_entries().subscribe(() => {
        this.operations = this.bookService.get_operations();
        this.validateMembershipGuardrailBeforeCheckout();
        if (this.buyer && this.bookEntriesReady) {
          this.updateBuyerPaymentFlags(this.buyer, this.shouldNotifyBuyerFlagsAfterSync);
          this.shouldNotifyBuyerFlagsAfterSync = false;
        }
      });

      // initializeShop() a déjà chargé les book_entries via loadOperations()
      // -> pas besoin d'un deuxième appel list_book_entries()

      // Handle Stripe redirect from Stripe checkout
      const checkoutResult = this.embedded ? null : this.route.snapshot.queryParamMap.get('checkout');
      if (checkoutResult === 'success') {
        // session_id est injecté par Stripe directement dans l'URL de retour
        const sessionId = this.route.snapshot.queryParamMap.get('session_id');
        if (sessionId) {
          this.stripeCheckout.notifyRedirectFromStripe(sessionId);
        }
      } else if (checkoutResult === 'cancel') {
        // BookEntry-first : annulation explicite → supprimer le BookEntry créé
        this.stripeCheckout.cancelPendingCheckout().then(() => {
          this.toastService.showWarning('Paiement', 'Paiement annulé');
        });
      }

      this.buyerFormSubscription = this.buyerForm.valueChanges.subscribe((value) => {
        void this.onBuyerChange(value['buyer']);
      });

      this.membersSubscription = this.membersService.listMembers().subscribe({
        next: (members) => {
          const firstLoad = this.membersLoading;
          this.members = members.filter((member) => this.membersService.canPurchase(member));
          this.membersLoading = false;
          if (firstLoad) this.setupBuyerFromRoute();
        },
        error: (error: unknown) => {
          this.membersLoading = false;
          console.error('ShopComponent: failed to load buyer list', error);
          this.toastService.showError('Acheteurs', 'Impossible de charger la liste des membres.');
        },
      });

      // Watch logged member changes (auth)
      this.loggedMemberSubscription = this.auth.logged_member$.subscribe((member) => {
        this.logged_member = member;
        this.handleLoggedMemberChange(member);
      });

      // Snapshot du panier pour détecter les doublons avant enregistrement.
      this.cartSubscription = this.cartService.cart$.subscribe((cart) => {
        this.cartItemsSnapshot = cart.items || [];
        this.validateMembershipGuardrailBeforeCheckout();
        void this.refreshEventTicketGuard();
      });

      // Load and organize products
      this.shopProducts.loadAndOrganizeProducts().subscribe((data) => {
        this.allProducts = data.allProducts;
        this.products_array = data.productsArray;
        this.buildProductTypes();
        void this.refreshEventTicketGuard();
        // Try to complete Stripe checkout if pending
        this.tryCompleteStripeCheckout();
      });
    });
  }

  ngOnDestroy(): void {
    this.catalogueRef?.dismiss();
    clearTimeout(this.addedToCartTimer);
    this.checkoutStateSubscription?.unsubscribe();
    this.bookEntriesSubscription?.unsubscribe();
    this.bookEntriesLoadingSubscription?.unsubscribe();
    this.cartSubscription?.unsubscribe();
    this.membersSubscription?.unsubscribe();
    this.buyerFormSubscription?.unsubscribe();
    this.loggedMemberSubscription?.unsubscribe();
    ++this.buyerRevision;
    this.clearSuccessBannerTimer();
    if (this.tpePaymentInProgress && this.tpeRemoteMode) {
      void this.cardPaymentOrchestrator.cancelRemotePayment().catch(error => {
        console.error('[Shop] TPE cancellation could not be confirmed', error);
        this.toastService.showWarning('TPE', 'Paiement non confirmé : vérifiez son résultat avant un nouvel essai.');
      });
    }
    // shopInit (singleton root) gère sa propre subscription TPESession
  }

  /**
   * Configure l'acheteur à partir de la route (member_id @Input ou paramètre, ou buyerId query param)
   */
  private setupBuyerFromRoute(): void {
    if (this.embedded) return;
    if (this.onlineMode) {
      // En mode en ligne : si l'auth a été résolue avant le chargement des membres,
      // handleLoggedMemberChange a sauté le patchValue (this.members était vide).
      // On relance ici maintenant que les membres sont disponibles.
      if (this.logged_member) {
        this.handleLoggedMemberChange(this.logged_member);
      }
      return;
    }

    // Essayer en priorité le query param buyerId (plus fiable que path param)
    // Puis fallback sur path param member_id ou @Input member_id
    const buyerIdFromQuery = this.route.snapshot.queryParamMap.get('buyerId');
    const memberIdFromRoute = buyerIdFromQuery || this.member_id || this.route.snapshot.paramMap.get('member_id');
    if (!memberIdFromRoute) return;

    const buyer = this.buyerContext.findBuyerById(memberIdFromRoute, this.members);
    if (buyer && this.buyerContext.isValidBuyer(buyer)) {
      this.buyerForm.patchValue({ buyer }, { emitEvent: false });
      this.onBuyerChange(buyer);
    } else {
      console.warn(`ShopComponent: member with id ${memberIdFromRoute} seems invalid`);
      this.buyerForm.patchValue({ buyer: null }, { emitEvent: false });
    }
  }

  /**
   * Gère les changements d'utilisateur connecté
   */
  private handleLoggedMemberChange(member: Member | null): void {
    if (this.onlineMode) {
      this.cartService.setSeller('en ligne');
      // En mode retour Stripe (BookEntry-first), le panier est déjà sauvegardé — on ne le recharge pas.
      // En mode normal, on configure l'acheteur seulement si pas encore fait (!this.buyer).
      const isStripeReturnMode = this.stripeCheckout.getCurrentPhase() !== 'idle';
      if (!isStripeReturnMode && !member) {
        this.buyerForm.patchValue({ buyer: null }, { emitEvent: false });
        void this.onBuyerChange(null);
      }
      if (!isStripeReturnMode && member && this.members?.length && !this.buyer) {
        const m = this.buyerContext.findBuyerById(member.id, this.members);
        if (m) {
          this.buyerForm.patchValue({ buyer: m }, { emitEvent: false });
          void this.onBuyerChange(m);
        }
      }
      // Toujours tenter de compléter le checkout Stripe si en attente
      this.tryCompleteStripeCheckout();
    } else {
      this.cartService.setSeller(member?.firstname ?? 'unknown');
    }
  }

  /**
   * Vérifie si un retour Stripe est en attente et que toutes les données sont prêtes
   */
  private tryCompleteStripeCheckout(): void {
    // Éviter les appels multiples
    if (this.stripeCheckoutPrepared) return;
    if (!this.logged_member) return;

    // Check if we're in redirect_pending state (redirect from Stripe)
    const sessionId = this.stripeCheckout.getPendingSessionId();
    if (!sessionId) return;

    this.stripeCheckoutPrepared = true;
    this.traceLog('[Shop] Stripe retour détecté, sessionId:', sessionId);

    // BookEntry-first : le BookEntry est déjà créé, on marque juste processed
    this.stripeCheckout.completeCheckout(sessionId, this.session).subscribe({
      next: () => this.traceLog('[Shop] completeCheckout next'),
      error: (error) => console.error('[Shop] completeCheckout error:', error),
      complete: () => this.traceLog('[Shop] completeCheckout complete'),
    });
  }

  private traceLog(message?: any, ...optionalParams: any[]): void {
    if (!this.traceModeEnabled) return;
    console.log(message, ...optionalParams);
  }

  focusBuyerInput(): void {
    this.buyerInput?.focus();
  }

  on_product_click(product: Product) {
    if (this.buyerBalanceLoading || !this.buyerBalanceReady || this.isSaving || this.tpePaymentInProgress) return;

    if (!this.buyerForm.valid || !this.ensureBuyerCanPurchase(this.buyer)) {
      this.toastService.showWarning('saisie achat', 'selectionner un acheteur');
      return;
    }

    if (product.paired) {
      // Open modal to pick 2nd member before adding to cart
      this.pendingPairedProduct = product;
      this.pairedSecondMember = null;
      this.showPairedModal = true;
    } else {
      const item = this.cartService.build_cart_item(product, this.buyer!);
      this.cartService.addToCart(item);
      this.showAddedToCart();
    }
  }

  on_paired_confirmed() {
    if (this.buyerBalanceLoading || !this.buyerBalanceReady || this.isSaving || this.tpePaymentInProgress) return;
    if (!this.pendingPairedProduct || !this.pairedSecondMember) return;
    if (!this.ensureBuyerCanPurchase(this.buyer) || !this.ensureBuyerCanPurchase(this.pairedSecondMember)) return;
    const item = this.cartService.build_cart_item(this.pendingPairedProduct, this.buyer!, this.pairedSecondMember);
    this.cartService.addToCart(item);
    this.showAddedToCart();
    this.showPairedModal = false;
    this.pendingPairedProduct = null;
    this.pairedSecondMember = null;
  }

  private showAddedToCart(): void {
    this.addedToCart = true;
    clearTimeout(this.addedToCartTimer);
    this.addedToCartTimer = setTimeout(() => {
      this.addedToCart = false;
      this.addedToCartTimer = undefined;
    }, 2000);
  }

  /**
   * Repas / événement : le critère est le bénéficiaire (nom porté sur l'article), pas l'acheteur.
   * Chaque bénéficiaire doit avoir répondu « je viens » au sondage du produit et ne pas l'avoir déjà réglé.
   */
  private async refreshEventTicketGuard(): Promise<void> {
    const revision = ++this.eventTicketRevision;
    const byProduct = new Map<string, { product: Product; members: Member[] }>();
    for (const item of this.cartItemsSnapshot) {
      const product = this.allProducts.find((candidate) => candidate.id === item.product_id);
      if (!product || product.fulfillmentAction !== SETTLE_TICKETING_RESERVATION) continue;
      const entry = byProduct.get(product.id) ?? { product, members: [] };
      entry.members.push(...[item.payee, item.paired_with].filter((member): member is Member => !!member));
      byProduct.set(product.id, entry);
    }
    if (byProduct.size === 0) {
      this.eventTicketCheckoutBlocked = false;
      this.eventTicketCheckoutWarning = '';
      return;
    }

    this.eventTicketCheckoutBlocked = true;
    this.eventTicketCheckoutWarning = 'Vérification des réponses au sondage…';
    let warning = '';
    try {
      for (const { product, members } of byProduct.values()) {
        const duplicate = members.find((member, index) => members.findIndex((other) => other.id === member.id) !== index);
        if (duplicate) {
          warning = `« ${product.name} » figure deux fois dans le panier pour ${duplicate.lastname} ${duplicate.firstname}.`;
          break;
        }
        const refusal = await this.eventTicketGuard.refusalReason(product, members);
        if (refusal) {
          warning = `${refusal} Changez le bénéficiaire de l’article (clic sur le nom) ou retirez-le.`;
          break;
        }
      }
    } catch (error) {
      console.error('[Shop] Contrôle de réponse au sondage impossible', error);
      warning = 'Impossible de vérifier les réponses au sondage : modifiez le panier pour réessayer.';
    }
    if (revision !== this.eventTicketRevision) return;
    this.eventTicketCheckoutBlocked = warning !== '';
    this.eventTicketCheckoutWarning = warning;
  }

  on_paired_cancelled() {
    this.showPairedModal = false;
    this.pendingPairedProduct = null;
    this.pairedSecondMember = null;
  }

  cart_confirmed(): void {
    if (this.checkoutBlocked || this.isSaving) return;
    if (!this.ensureBuyerCanPurchase(this.buyer)) return;
    let full_name = this.membersService.first_then_last_name(this.buyer!);
    if (!this.validateMembershipGuardrailBeforeCheckout()) {
      return;
    }
    this.isSaving = true;
    this.cartService.save_sale(this.session, this.buyer!)
      .then(() => {
        this.toastService.showSuccess('vente à ' + full_name, (this.debt_amount > 0) ? 'achats et dette enregistrés' : 'achats enregistrés');
      })
      .catch((error) => {
        console.error('error saving sale', error);
        if (error instanceof FulfillmentError) {
          this.toastService.showWarning(
            'vente à ' + full_name + ' enregistrée',
            `Attention : ${error.details.join(' ; ') || 'une action après vente a échoué'}. `
            + 'Une demande d’assistance a été créée ; vérifiez s’il faut rembourser.',
          );
          return;
        }
        this.toastService.showError('vente', 'erreur lors de l\'enregistrement de la vente');
      })
      .finally(() => {
        this.buyerForm.reset();
        this.isSaving = false;
        this.validateMembershipGuardrailBeforeCheckout();
        setTimeout(() => this.focusBuyerInput());
      });
  }

  clear_sale(): void {
    if (this.isSaving || this.tpePaymentInProgress) return;
    clearTimeout(this.addedToCartTimer);
    this.addedToCartTimer = undefined;
    this.addedToCart = false;
    this.cartService.clearCart();
    this.buyerForm.reset();
    this.mobileView = 'products';
    this.debt_amount = 0;
    this.asset_amount = 0;
    setTimeout(() => this.focusBuyerInput());
  }

  date_change(date: string): void {
    if (this.isSaving || this.tpePaymentInProgress) return;
    const parsedDate = new Date(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
      || Number.isNaN(parsedDate.getTime())
      || parsedDate.toISOString().split('T')[0] !== date) {
      this.toastService.showWarning('Date de vente', 'Veuillez saisir une date valide.');
      return;
    }
    this.session = {
      date,
      season: this.systemDataService.get_season(new Date(`${date}T12:00:00`)),
    };
  }

  member_name(member_id: string) {
    let member = this.members.find((m) => m.id === member_id);
    return member ? member.lastname + ' ' + member.firstname : '???';
  }

  private isMembershipProduct(product: Product): boolean {
    const account = String((product as any)?.account || '').toUpperCase();
    return account.startsWith('ADH');
  }

  private getMembershipBeneficiaryNamesInCart(): string[] {
    const names: string[] = [];
    for (const item of this.cartItemsSnapshot) {
      const isMembershipItem = String(item.product_account || '').toUpperCase().startsWith('ADH');
      if (!isMembershipItem) continue;
      if (item.payee_name) names.push(item.payee_name);
      if (item.paired_name) names.push(item.paired_name);
    }
    return names;
  }

  private validateMembershipGuardrailBeforeCheckout(): boolean {
    if (this.isSaving || this.tpePaymentInProgress) {
      this.membershipCheckoutBlocked = false;
      this.membershipCheckoutWarning = '';
      return true;
    }

    const beneficiaryNames = this.getMembershipBeneficiaryNamesInCart();
    if (beneficiaryNames.length === 0) {
      this.membershipCheckoutBlocked = false;
      this.membershipCheckoutWarning = '';
      return true;
    }

    const counts = new Map<string, number>();
    beneficiaryNames.forEach((name) => counts.set(name, (counts.get(name) || 0) + 1));
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name);
    if (duplicates.length > 0) {
      this.membershipCheckoutBlocked = true;
      this.membershipCheckoutWarning = `Attention, doublon d'adhésion dans le panier pour : ${duplicates.join(', ')}`;
      return false;
    }

    const alreadyPaid: string[] = [];
    const uniqueNames = [...new Set(beneficiaryNames)];
    for (const fullName of uniqueNames) {
      const member = this.members.find(m => this.membersService.full_name(m) === fullName);
      const hasHistoryMembership = member
        ? (this.membersService.hasPaidMembership(member) || this.membersService.hasAdhPaid(fullName, this.operations))
        : this.membersService.hasAdhPaid(fullName, this.operations);

      if (hasHistoryMembership) {
        alreadyPaid.push(fullName);
      }
    }

    if (alreadyPaid.length > 0) {
      this.membershipCheckoutBlocked = true;
      this.membershipCheckoutWarning = `Attention, ${alreadyPaid.join(', ')} a déjà son adhésion`;
      return false;
    }

    this.membershipCheckoutBlocked = false;
    this.membershipCheckoutWarning = '';
    return true;
  }


  /**
   * Gère les changements d'acheteur dans le formulaire
   */
  private async onBuyerChange(buyer: Member | null): Promise<void> {
    const revision = ++this.buyerRevision;
    this.buyerBalanceReady = false;
    this.buyerBalanceLoading = !!buyer;
    this.buyerBalanceMessage = '';
    if (!buyer) {
      await this.buyerContext.setupBuyer(null);
      if (revision !== this.buyerRevision) return;
      this.debt_amount = 0;
      this.asset_amount = 0;
      this.message = '';
      this.license_paied = false;
      this.membership_paied = false;
      return;
    }

    if (!this.ensureBuyerCanPurchase(buyer)) {
      this.buyerForm.patchValue({ buyer: null }, { emitEvent: false });
      await this.buyerContext.setupBuyer(null);
      this.buyerBalanceLoading = false;
      return;
    }

    // Setup buyer context (dettes, avoirs)
    try {
      const state = await this.buyerContext.setupBuyer(buyer);
      if (revision !== this.buyerRevision) return;
      this.debt_amount = state.debtAmount;
      this.asset_amount = state.assetAmount;
      this.buyerBalance = { debtAmount: state.debtAmount, assetAmount: state.assetAmount };
      this.buyerBalanceReady = true;

      this.updateBuyerPaymentFlags(buyer, this.bookEntriesReady);
      if (!this.bookEntriesReady) {
        this.shouldNotifyBuyerFlagsAfterSync = true;
      }

      if (this.asset_amount > 0) {
        this.toastService.showInfo('avoir', `cette personne a un avoir de ${this.asset_amount.toFixed(2)} €`);
      }
    } catch (error: unknown) {
      if (revision !== this.buyerRevision) return;
      console.error('[ShopComponent] Impossible de charger le solde', error);
      this.buyerBalanceMessage = 'Impossible de charger votre dette et vos avoirs. Réessayez avant de payer.';
    } finally {
      if (revision === this.buyerRevision) this.buyerBalanceLoading = false;
    }
  }

  async retryBuyerBalance(): Promise<void> {
    await this.onBuyerChange(this.buyer);
  }

  private async verifyOnlineBalance(member: Member): Promise<boolean> {
    const revision = this.buyerRevision;
    this.buyerBalanceLoading = true;
    try {
      const state = await this.buyerContext.loadBalance(member, true);
      if (revision !== this.buyerRevision || this.buyer?.id !== member.id) return false;
      const changed = state.debtAmount !== this.buyerBalance.debtAmount
        || state.assetAmount !== this.buyerBalance.assetAmount;
      this.buyerBalance = { debtAmount: state.debtAmount, assetAmount: state.assetAmount };
      this.debt_amount = state.debtAmount;
      this.asset_amount = state.assetAmount;
      const name = `${member.lastname} ${member.firstname}`;
      this.cartService.setDebt(name, state.debtAmount);
      this.cartService.setAsset(name, state.assetAmount);
      this.buyerBalanceMessage = changed
        ? 'Votre solde a changé. Vérifiez le panier actualisé, puis confirmez à nouveau le paiement.'
        : '';
      return !changed;
    } catch (error: unknown) {
      if (revision === this.buyerRevision) {
        console.error('[ShopComponent] Impossible de vérifier le solde avant paiement', error);
        this.buyerBalanceMessage = 'Impossible de vérifier votre solde. Aucun paiement lancé ; réessayez.';
      }
      return false;
    } finally {
      if (revision === this.buyerRevision) this.buyerBalanceLoading = false;
    }
  }

  private updateBuyerPaymentFlags(buyer: Member, notifyWarnings: boolean): void {
    const fullName = this.membersService.full_name(buyer);

    const hasLicenseOperation = this.membersService.hasLicPaid(fullName, this.operations);

    const hasMembershipOperation = this.membersService.hasAdhPaid(fullName, this.operations);

    // Prefer member profile status (source of truth from Members sync),
    // and keep accounting operations as fallback when profile fields lag.
    const hasProfileLicense =
      buyer.license_status === LicenseStatus.DULY_REGISTERED ||
      buyer.license_status === LicenseStatus.PROMOTED_ONLY;
    const hasProfileMembership = this.membersService.hasPaidMembership(buyer);

    this.license_paied = hasProfileLicense || hasLicenseOperation;
    this.membership_paied = hasProfileMembership || hasMembershipOperation;

    this.message = this.buyerContext.determineLicenseMessage(this.license_paied, this.membership_paied);

    if (!notifyWarnings) return;

    if (!this.license_paied) {
      this.toastService.showWarning('licence', `${buyer.firstname} ${buyer.lastname} n'a pas de licence pour cette saison`);
    }
    if (!this.membership_paied) {
      this.toastService.showWarning('adhésion', `${buyer.firstname} ${buyer.lastname} n'a pas payé l'adhésion au Club`);
    }
  }


  product_color_style(product: Product): string {
    return this.shopProducts.getProductColorStyle(product);
  }

  selectProductType(code: string): void {
    this.selectedProductType = code;
  }

  openCatalogue(content: TemplateRef<unknown>): void {
    if (this.catalogueRef) return;
    const ref = this.offcanvas.open(content, { position: 'start', ariaLabelledBy: 'shop-catalogue-title' });
    this.catalogueRef = ref;
    this.catalogueOpen = true;
    ref.hidden.subscribe(() => {
      if (this.catalogueRef === ref) {
        this.catalogueRef = undefined;
        this.catalogueOpen = false;
      }
    });
  }

  get selectedProducts(): Product[] {
    return this.productTypes.find((type) => type.code === this.selectedProductType)?.products ?? [];
  }

  productTypeDescription(code: string, account?: string): string {
    return this.productTypeDescriptions.get(code)
      || (account ? this.productTypeDescriptions.get(account) : undefined)
      || code;
  }

  private buildProductTypes(): void {
    const visibleProducts = [...this.products_array.values()]
      .flat()
      .filter((product) => product.active && (!this.onlineMode || product.stripeEnabled));
    const byCode = new Map<string, Product[]>();

    for (const product of visibleProducts) {
      const code = this.getProductTypeCode(product);
      const products = byCode.get(code) ?? [];
      products.push(product);
      byCode.set(code, products);
    }

    this.productTypes = [...byCode.entries()]
      .map(([code, products]) => ({
        code,
        products,
        glyph: this.getProductGlyph(products[0]),
      }))
      .sort((a, b) => {
        if (a.code === 'LIC') return 1;
        if (b.code === 'LIC') return -1;
        return a.code.localeCompare(b.code, 'fr');
      });

    if (!this.productTypes.some((type) => type.code === this.selectedProductType)) {
      this.selectedProductType = this.productTypes[0]?.code ?? '';
    }
  }

  private getProductTypeCode(product: Product): string {
    const code = product.productCode?.trim().toUpperCase();
    if (!code) return (product.account || 'AUTRES').trim().toUpperCase();
    return code.replace(/(?:[-_.]?\d.*)$/, '') || code;
  }

  dismissSuccessBanner(): void {
    this.clearSuccessBannerTimer();
    this.stripeCheckout.reset();
    this.stripeCheckoutPrepared = false;
    this.cartService.clearCart();
    // En mode online, re-établir l'acheteur (logged_member) immédiatement
    // pour permettre un nouvel achat sans attendre le cycle async auth/members
    if (this.onlineMode && this.logged_member) {
      const m = this.buyerContext.findBuyerById(this.logged_member.id, this.members);
      if (m) {
        this.buyerForm.patchValue({ buyer: m }, { emitEvent: false });
        void this.onBuyerChange(m);
      }
    }
    this.router.navigate([], { relativeTo: this.route, queryParams: {} });
  }

  private scheduleSuccessBannerDismiss(): void {
    this.clearSuccessBannerTimer();
    this.successBannerTimer = setTimeout(() => {
      if (this.stripeCheckout.getCurrentPhase() === 'success') {
        this.dismissSuccessBanner();
      }
    }, 10000);
  }

  private clearSuccessBannerTimer(): void {
    if (this.successBannerTimer !== null) {
      clearTimeout(this.successBannerTimer);
      this.successBannerTimer = null;
    }
  }

  async on_stripe_checkout(): Promise<void> {
    if (this.isSaving || this.checkoutBlocked) {
      return;
    }

    const member = this.onlineMode ? this.logged_member : this.buyer;

    if (!this.ensureBuyerCanPurchase(member)) {
      return;
    }

    if (!this.validateMembershipGuardrailBeforeCheckout()) {
      return;
    }
    if (this.onlineMode && !await this.verifyOnlineBalance(member!)) return;
    const cartItems = this.cartService.getCartItems();

    // Calculer la ristourne globale (mode offline uniquement)
    // = différence entre prix DB et prix saisis dans le cart
    let discountAmountCents: number | undefined;
    if (!this.onlineMode) {
      let totalDiscountCents = 0;
      for (const item of cartItems) {
        const product = this.allProducts.find(p => p.id === item.product_id);
        if (product) {
          const discountCents = Math.round((product.price - item.paied) * 100);
          if (discountCents > 0) totalDiscountCents += discountCents;
        }
      }
      if (totalDiscountCents > 0) discountAmountCents = totalDiscountCents;
    }

    const cartTotal = this.cartService.getCartAmount();
    if (Math.round(cartTotal * 100) === 0) {
      await this.completeZeroTotalOnlineSale(member!);
      return;
    }
    if (this.minimumCbAmount === null) {
      this.toastService.showWarning('Paiement en ligne', 'Configuration non chargée — réessayez dans un instant');
      return;
    }
    if (this.minimumCbAmount > 0 && cartTotal < this.minimumCbAmount) {
      this.toastService.showWarning('Paiement en ligne', `Montant minimum CB : ${this.minimumCbAmount.toFixed(2)} €`);
      return;
    }

    this.isSaving = true;
    try {
      const result = await this.stripeCheckout.initiateCheckout(
        cartItems,
        member || null,
        this.debt_amount,
        this.asset_amount,
        this.session,
        this.onlineMode,
        this.onlineSuccesUrl,
        this.onlineCancelUrl,
        discountAmountCents
      );
      window.location.href = result.sessionUrl;
    } catch (error: any) {
      this.isSaving = false;
      console.error('Stripe checkout error:', error);
    }
  }

  private async completeZeroTotalOnlineSale(member: Member): Promise<void> {
    this.isSaving = true;
    this.cartService.clearStripeTag();
    this.cartService.payment = {
      mode: PaymentMode.CASH,
      amount: 0,
      payer_id: member.id,
      bank: '',
      cheque_no: '',
    };

    try {
      await this.cartService.save_sale(this.session, member, 'backend');
      this.toastService.showSuccess(
        'Achat confirmé',
        'Votre achat était entièrement couvert : aucun paiement n’a été nécessaire.',
      );
    } catch (error) {
      console.error('error saving zero-total online sale', error);
      if (error instanceof FulfillmentError) {
        this.toastService.showWarning('Achat enregistré',
          `Attention : ${error.details.join(' ; ') || 'une action après vente a échoué'}. Le club a été prévenu.`);
        return;
      }
      this.toastService.showError('Achat', 'Erreur lors de l’enregistrement de la vente');
    } finally {
      this.isSaving = false;
      this.validateMembershipGuardrailBeforeCheckout();
    }
  }


  /**
   * Résout l'icône pour un produit
   * Préfère le compte (source de vérité) → fallback sur glyph en DB
   */
  getProductGlyph(product: Product): string {
    return resolveGlyph(product.account, product.glyph);
  }

  // ── TPE (Stripe Terminal) ──────────────────────────────────

  /**
   * Relance la découverte BLE (Android uniquement — bouton "Réessayer").
   * En mode distant (PC) : sans effet (connexion conduite par AppSync/TPESession).
   */
  async onRetryConnect(): Promise<void> {
    await this.shopInit.retryBLEDiscovery();
  }

  /**
   * Déconnecte le reader BLE (Android local uniquement).
   */
  async onDisconnectReader(): Promise<void> {
    try {
      await this.stripeTerminal.disconnectReader();
      this.shopInit.notifyDisconnected();
      this.toastService.showSuccess('TPE', 'Reader déconnecté.');
    } catch (err: any) {
      this.toastService.showError('TPE', err.message || 'Erreur lors de la déconnexion');
    }
  }

  /**
   * Déclenche le flux de paiement TPE :
    * 1. Enregistre un BookEntry pending
    * 2. Crée le PaymentIntent lié au BookEntry
    * 3. Le TPE collecte et traite le paiement
    * 4. Le webhook confirme le BookEntry et exécute ses actions
   */
  private ensureBuyerCanPurchase(member: Member | null): boolean {
     if (member && this.membersService.canPurchase(member)) {
       return true;
     }

     this.toastService.showError('Vente', 'Ce membre ne peut pas effectuer d’achat');
     return false;
  }

  async onPayByCard(): Promise<void> {
    if (this.tpePaymentInProgress || this.checkoutBlocked || this.isSaving) {
      return;
    }
    if (!this.tpeSharedAvailable) {
      this.toastService.showWarning('TPE', 'TPE occupé ou état non vérifié.');
      return;
    }

    if (!this.buyer) {
      this.toastService.showWarning('TPE', 'Sélectionner un acheteur');
      return;
    }
    if (!this.ensureBuyerCanPurchase(this.buyer)) return;

    if (!this.validateMembershipGuardrailBeforeCheckout()) {
      return;
    }

    const amountCents = Math.round(this.cartService.getCartAmount() * 100);
    if (amountCents <= 0) {
      this.toastService.showWarning('TPE', 'Montant invalide (≤ 0)');
      return;
    }
    if (this.minimumCbAmount === null) {
      this.toastService.showWarning('TPE', 'Configuration non chargée — réessayez dans un instant');
      return;
    }
    if (this.minimumCbAmount > 0 && amountCents < Math.round(this.minimumCbAmount * 100)) {
      this.toastService.showWarning('TPE', `Montant minimum CB : ${this.minimumCbAmount.toFixed(2)} €`);
      return;
    }

    this.tpePaymentInProgress = true;
    const buyer = this.buyer;
    try {
      await this.cardSale.start(this.cartService, buyer, this.session, {
        onSuccess: () => {
          this.cartService.clearCart();
          this.buyerForm.reset();
          this.tpePaymentInProgress = false;
          this.toastService.showSuccess('Paiement CB', 'Carte acceptée — confirmation de la vente en cours');
        },
        onFailed: (msg, cleanupComplete) => {
          this.tpePaymentInProgress = !cleanupComplete;
          if (cleanupComplete) this.validateMembershipGuardrailBeforeCheckout();
          this.toastService.showError('Paiement CB',
            cleanupComplete ? msg : `${msg} — nettoyage incomplet, nouvel essai bloqué`);
        },
        onCancelled: (cleanupComplete) => {
          this.tpePaymentInProgress = !cleanupComplete;
          if (cleanupComplete) this.validateMembershipGuardrailBeforeCheckout();
          this.toastService.showWarning('Paiement CB',
            cleanupComplete ? 'Paiement annulé' : 'Paiement annulé — nettoyage incomplet, nouvel essai bloqué');
        },
        onTimeout: () => {
          this.tpePaymentInProgress = false;
          this.validateMembershipGuardrailBeforeCheckout();
          this.toastService.showWarning('TPE', 'TPE ne répond pas — paiement annulé');
        },
        onError: () => {
          this.tpePaymentInProgress = true;
          this.toastService.showError('TPE', 'Résultat non confirmé — vérifier le paiement avant un nouvel essai');
        },
      });
    } catch (error) {
      this.tpePaymentInProgress = false;
      this.validateMembershipGuardrailBeforeCheckout();
      this.toastService.showError('Paiement CB',
        error instanceof Error ? error.message : 'Impossible de préparer la vente');
    }
  }

  /**
   * Annule le PaymentRequest en attente (mode distant) — délégué au service.
   */
  async cancelRemotePayment(): Promise<void> {
    try {
      await this.cardPaymentOrchestrator.cancelRemotePayment();
      this.tpePaymentInProgress = false;
      this.validateMembershipGuardrailBeforeCheckout();
    } catch (error) {
      console.error('[Shop] TPE cancellation could not be confirmed', error);
      this.toastService.showWarning('TPE', 'Annulation non confirmée : vérifiez le paiement avant un nouvel essai.');
    }
  }
}
