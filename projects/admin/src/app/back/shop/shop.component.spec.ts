import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, NO_ERRORS_SCHEMA, Output, TemplateRef, forwardRef } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR, ReactiveFormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { NgbTooltip, NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { Member } from '../../common/interfaces/member.interface';
import { Product } from '../products/product.interface';
import { ShopComponent } from './shop.component';
import { ShopProductCardComponent } from './shop-product-card.component';
import { SystemDataService } from '../../common/services/system-data.service';
import { SystemConfiguration } from '../../common/interfaces/system-conf.interface';
import { FeesCollectorComponent } from '../fees/fees-collector/fees-collector.component';

@Component({ selector: 'app-fees-collector', standalone: true, template: '' })
class TournamentPanelStub {
  @Input() cashierView = false;
  @Output() cashierPanelClosed = new EventEmitter<void>();
}

@Component({ selector: 'app-cart', standalone: true, template: '' })
class CartStub {
  @Input() onlineMode = false;
  @Input() onlinePaymentActive = false;
}

@Component({
  selector: 'app-input-member', standalone: true, template: '',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MemberInputStub), multi: true }],
})
class MemberInputStub implements ControlValueAccessor {
  writeValue(): void {}
  registerOnChange(): void {}
  registerOnTouched(): void {}
}

let shopDependencies: ConstructorParameters<typeof ShopComponent>;

@Component({
  standalone: true,
  templateUrl: './shop.component.html',
  imports: [CommonModule, FormsModule, ReactiveFormsModule, NgbTooltipModule, TournamentPanelStub, MemberInputStub, CartStub, ShopProductCardComponent],
  schemas: [NO_ERRORS_SCHEMA],
})
class ShopTemplateHarness extends ShopComponent {
  constructor() { super(...shopDependencies); }
  override ngOnInit(): void {}
  override ngAfterViewInit(): void {}
}

describe('ShopComponent buyer list', () => {
  function createComponent(onlineMode = false) {
    const members$ = new Subject<Member[]>();
    const membersService = jasmine.createSpyObj('MembersService', [
      'listMembers', 'canPurchase', 'full_name', 'hasLicPaid', 'hasAdhPaid', 'hasPaidMembership',
    ]);
    membersService.listMembers.and.returnValue(members$);
    membersService.canPurchase.and.callFake((member: Member) => member.lifecycleStatus === 'ACTIVE');
    membersService.hasLicPaid.and.returnValue(true);
    membersService.hasAdhPaid.and.returnValue(true);
    membersService.hasPaidMembership.and.returnValue(true);
    const toast = jasmine.createSpyObj('ToastService', ['showError', 'showWarning', 'showInfo']);
    const shopInit = jasmine.createSpyObj('ShopInitializationService', ['initializeShop'], {
      tpeReaderConnected$: EMPTY,
      tpeReaderLabel$: EMPTY,
      tpeScanning$: EMPTY,
    });
    shopInit.initializeShop.and.resolveTo({
      session: { date: '2026-10-29', season: '2026/2027' },
      operations: [],
      canEditPrice: false,
    });
    const products = jasmine.createSpyObj('ShopProductService', ['loadAndOrganizeProducts']);
    products.loadAndOrganizeProducts.and.returnValue(EMPTY);
    const cart$ = new Subject<any>();
    const configuration = jasmine.createSpyObj('SystemDataService', [
      'get_configuration', 'get_season', 'get_accounting_season_state',
    ]);
    configuration.get_accounting_season_state.and.returnValue({ writesAllowed: true });
    configuration.get_season.and.callFake((date: Date) => SystemDataService.prototype.get_season(date));
    configuration.get_configuration.and.returnValue(EMPTY);
    const books = jasmine.createSpyObj('BookService', ['is_book_entries_loaded', 'list_book_entries'], {
      loading$: EMPTY,
    });
    books.is_book_entries_loaded.and.returnValue(true);
    books.list_book_entries.and.returnValue(EMPTY);
    const cartService = jasmine.createSpyObj('CartService', [
      'clearCart', 'save_sale', 'setSeller', 'setDebt', 'setAsset', 'getCartItems', 'getCartAmount',
      'addToCart', 'build_cart_item',
    ], { cart$ });
    cartService.getCartItems.and.returnValue([]);
    const loggedMember$ = new BehaviorSubject<Member | null>(null);
    const buyerContext = jasmine.createSpyObj('BuyerContextService', [
      'findBuyerById', 'setupBuyer', 'loadBalance', 'determineLicenseMessage',
    ]);
    buyerContext.findBuyerById.and.callFake((id: string, members: Member[]) => members.find(m => m.id === id));
    buyerContext.setupBuyer.and.callFake(async (buyer: Member | null) => ({
      buyer, debtAmount: 30, assetAmount: 0, message: '',
    }));
    const stripeCheckout = jasmine.createSpyObj('StripeCheckoutOrchestrator', [
      'getCurrentPhase', 'getPendingSessionId', 'initiateCheckout',
    ], { checkoutState$: EMPTY });
    stripeCheckout.getCurrentPhase.and.returnValue('idle');
    stripeCheckout.getPendingSessionId.and.returnValue(null);
    const eventTicketGuard = jasmine.createSpyObj('EventTicketGuardService', ['refusalReason']);
    eventTicketGuard.refusalReason.and.resolveTo(null);
    const offcanvas = jasmine.createSpyObj('NgbOffcanvas', ['open']);
    const dependencies: ConstructorParameters<typeof ShopComponent> = [
      cartService,
      membersService,
      toast,
      jasmine.createSpyObj('AuthentificationService', [], { logged_member$: loggedMember$ }),
      jasmine.createSpyObj('ActivatedRoute', [], {
        snapshot: {
          data: { onlineMode },
          queryParamMap: { get: () => null },
          paramMap: { get: () => null },
        },
      }),
      jasmine.createSpyObj('Router', ['navigate']),
      stripeCheckout,
      shopInit,
      buyerContext,
      products,
      configuration,
      jasmine.createSpyObj('StripeTerminalService', ['disconnectReader']),
      jasmine.createSpyObj('CardPaymentOrchestratorService', ['cancelRemotePayment']),
      books,
      eventTicketGuard,
      jasmine.createSpyObj('CardSaleService', ['start']),
      offcanvas,
    ];
    const component = new ShopComponent(...dependencies);
    return { component, dependencies, members$, membersService, toast, cartService, loggedMember$, buyerContext, stripeCheckout, eventTicketGuard, products, cart$, configuration, offcanvas };
  }

  it('starts with the tournament panel closed and reopens it without resetting the sale', async () => {
    const { dependencies, cartService } = createComponent();
    shopDependencies = dependencies;
    await TestBed.configureTestingModule({ imports: [ShopTemplateHarness] }).compileComponents();
    const fixture = TestBed.createComponent(ShopTemplateHarness);
    const component = fixture.componentInstance;
    const buyer = { id: 'buyer', firstname: 'Jean', lastname: 'Test' } as Member;
    component.onlineMode = false;
    component.buyerForm.setValue({ buyer });
    const cart = [{ productId: 'item' }];
    cartService.getCartItems.and.returnValue(cart);
    fixture.detectChanges();

    const cartElement = fixture.nativeElement.querySelector('app-cart');
    expect(cartElement).not.toBeNull();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).toBeNull();
    expect(component.buyer).toBe(buyer);
    expect(cartService.getCartItems()).toBe(cart);
    expect(cartService.clearCart).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('app-cart')).toBe(cartElement);
    const opener = fixture.nativeElement.querySelector('.shop-tournament-open') as HTMLButtonElement;
    expect(fixture.nativeElement.querySelector('.shop-header-bar').nextElementSibling.classList.contains('shop-mobile-tabs')).toBeTrue();
    expect(opener.getAttribute('aria-label')).toBe("Ouvrir l'encart paiement tournoi");
    const tooltip = fixture.debugElement.query(By.css('.shop-tournament-open')).injector.get(NgbTooltip);
    expect(tooltip.placement).toBe('bottom');
    tooltip.animation = false;
    opener.dispatchEvent(new Event('mouseenter'));
    fixture.detectChanges();
    expect(document.body.querySelector('.tooltip-inner')?.textContent).toContain("Ouvrir l'encart paiement tournoi");
    opener.dispatchEvent(new Event('mouseleave'));
    fixture.detectChanges();
    expect(opener.querySelector('.bi-plus-circle')).not.toBeNull();
    expect(opener.closest('.shop-panel-tournament')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.shop-header-bar .shop-tournament-open')).toBeNull();
    expect(fixture.nativeElement.querySelector('.shop-panel-cart .shop-column-heading').textContent.trim()).toBe('Panier');
    opener.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).not.toBeNull();
    expect(component.mobileView).toBe('tournament');
    const tournamentElement = fixture.nativeElement.querySelector('.shop-panel-tournament') as HTMLElement;
    expect(tournamentElement.parentElement).toBe(fixture.nativeElement.querySelector('.shop-panels'));
    expect(tournamentElement.previousElementSibling?.classList.contains('shop-panel-cart')).toBeTrue();
    fixture.nativeElement.querySelector('.shop-mobile-view-toggle').click();
    fixture.detectChanges();
    expect(tournamentElement.classList.contains('mobile-hidden')).toBeTrue();
    fixture.nativeElement.querySelector('.shop-tournament-tab').click();
    fixture.detectChanges();
    expect(tournamentElement.classList.contains('mobile-hidden')).toBeFalse();
    expect(fixture.nativeElement.querySelector('.shop-tournament-open')).toBeNull();
    expect(component.buyer).toBe(buyer);
    expect(cartService.clearCart).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('app-cart')).toBe(cartElement);

    const panel = fixture.debugElement.query(By.directive(TournamentPanelStub)).componentInstance as TournamentPanelStub;
    panel.cashierPanelClosed.emit();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).toBeNull();
    expect(component.mobileView).toBe('products');
    fixture.nativeElement.querySelector('.shop-tournament-tab').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).not.toBeNull();
    expect(component.buyer).toBe(buyer);
    expect(cartService.getCartItems()).toBe(cart);
    expect(cartService.clearCart).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('app-cart')).toBe(cartElement);

    component.onlineMode = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.shop-tournament-open')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).toBeNull();
    expect(fixture.nativeElement.querySelector('.shop-panel-products').classList.contains('mobile-hidden')).toBeFalse();
    expect(fixture.nativeElement.querySelector('.shop-panels').classList.contains('shop-column-layout')).toBeTrue();
    expect(fixture.nativeElement.querySelector('app-cart').classList.contains('shop-cart-with-column-heading')).toBeTrue();
    component.tournamentPanelVisible = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.shop-tournament-open')).toBeNull();
    component.onlineMode = false;
    component.embedded = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.shop-tournament-open')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).toBeNull();
    expect(fixture.nativeElement.querySelector('.shop-panels').classList.contains('shop-column-layout')).toBeFalse();
    component.tournamentPanelVisible = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-fees-collector')).toBeNull();
  });

  it('prevents leaving while a tournament operation is pending without clearing the cart', () => {
    const { component, cartService } = createComponent();
    const tournament = jasmine.createSpyObj<FeesCollectorComponent>('FeesCollectorComponent', ['canLeave']);
    tournament.canLeave.and.returnValue(false);
    component.tournamentCollector = tournament;
    expect(component.canLeave()).toBeFalse();
    expect(cartService.clearCart).not.toHaveBeenCalled();
    tournament.canLeave.and.returnValue(true);
    expect(component.canLeave()).toBeTrue();
  });

  it('keeps the products disabled during checkout without dimming the column heading', async () => {
    const { dependencies } = createComponent();
    shopDependencies = dependencies;
    await TestBed.configureTestingModule({ imports: [ShopTemplateHarness] }).compileComponents();
    const fixture = TestBed.createComponent(ShopTemplateHarness);
    fixture.componentInstance.buyerBalanceReady = true;
    fixture.componentInstance.isSaving = true;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.shop-products-content').classList.contains('pe-none')).toBeTrue();
    expect(fixture.nativeElement.querySelector('.shop-panel-products').classList.contains('opacity-50')).toBeFalse();
  });

  it('renders a product card and passes its click to the shop', async () => {
    const { dependencies } = createComponent();
    shopDependencies = dependencies;
    await TestBed.configureTestingModule({ imports: [ShopTemplateHarness] }).compileComponents();
    const fixture = TestBed.createComponent(ShopTemplateHarness);
    const component = fixture.componentInstance;
    const product = { id: 'item', name: 'Adhésion', description: 'Adhésion annuelle', price: 35,
      productCode: 'ADH', paired: true } as Product;
    component.onlineMode = true;
    component.buyerBalanceReady = true;
    component.productTypes = [{ code: 'ADH', products: [product], glyph: 'bi-star' }];
    component.selectedProductType = 'ADH';
    spyOn(component, 'getProductGlyph').and.returnValue('bi-star');
    const onClick = spyOn(component, 'on_product_click');
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('.shop-product-card') as HTMLButtonElement;
    expect(card.getAttribute('aria-label')).toBe('Ajouter Adhésion au panier pour 35.00 euros');
    expect(card.title).toBe('Adhésion annuelle');
    expect(card.querySelector('.shop-product-glyph i')?.classList.contains('bi-star')).toBeTrue();
    expect(card.querySelector('.shop-product-formula')?.textContent).toContain('Couple');
    expect(card.querySelector('.price')?.textContent).toContain('35.00€');
    card.click();
    expect(onClick).toHaveBeenCalledOnceWith(product);
  });

  it('opens only one catalogue and cleans it up on dismissal or destruction', () => {
    const { component, offcanvas } = createComponent();
    const hidden = new Subject<void>();
    const ref = { hidden, dismiss: jasmine.createSpy('dismiss') };
    const template = {} as TemplateRef<unknown>;
    offcanvas.open.and.returnValue(ref);

    component.openCatalogue(template);
    component.openCatalogue(template);
    expect(offcanvas.open).toHaveBeenCalledTimes(1);
    expect(component.catalogueOpen).toBeTrue();

    hidden.next();
    expect(component.catalogueOpen).toBeFalse();
    component.openCatalogue(template);
    component.ngOnDestroy();
    expect(ref.dismiss).toHaveBeenCalled();
  });

  it('only confirms a paired product after the second member is selected', fakeAsync(() => {
    const { component, cartService } = createComponent();
    const buyer = { id: 'buyer', lifecycleStatus: 'ACTIVE' } as Member;
    const partner = { id: 'partner', lifecycleStatus: 'ACTIVE' } as Member;
    component.buyerForm.setValue({ buyer });
    component.buyerBalanceReady = true;
    component.on_product_click({ paired: true } as Product);
    expect(component.showPairedModal).toBeTrue();
    expect(component.addedToCart).toBeFalse();
    component.on_paired_confirmed();
    expect(cartService.addToCart).not.toHaveBeenCalled();

    component.pairedSecondMember = partner;
    component.on_paired_confirmed();
    expect(cartService.addToCart).toHaveBeenCalledTimes(1);
    expect(component.addedToCart).toBeTrue();
    tick(2000);
    expect(component.addedToCart).toBeFalse();
    component.ngOnDestroy();
  }));

  it('confirms an individual product after it is added', fakeAsync(() => {
    const { component, cartService } = createComponent();
    component.buyerForm.setValue({ buyer: { id: 'buyer', lifecycleStatus: 'ACTIVE' } as Member });
    component.buyerBalanceReady = true;
    component.on_product_click({ paired: false } as Product);
    expect(cartService.addToCart).toHaveBeenCalledTimes(1);
    expect(component.addedToCart).toBeTrue();
    tick(2000);
    expect(component.addedToCart).toBeFalse();
    component.ngOnDestroy();
  }));

  it('uses configured type descriptions, falls back to the account, and follows configuration updates', async () => {
    const { component, configuration } = createComponent(true);
    const configuration$ = new Subject<SystemConfiguration>();
    configuration.get_configuration.and.returnValue(configuration$);
    const conf: SystemConfiguration = {
      club_identifier: 'test',
      club_bank_key: '',
      trace_mode: false,
      online_payment_active: true,
      tpe_payment_active: false,
      CB_fees_account: '',
      minimum_cb_amount: 0,
      fee_rates: [],
      profit_and_loss: { debit_key: '', credit_key: '' },
      revenue_and_expense_tree: {
        sections: [],
        revenues: [
          { key: 'CAR', section: '', description: 'Cartes de droits de table' },
          { key: 'PAF', section: '', description: 'Participation aux événements' },
        ],
        expenses: [],
      },
      banks: [],
    };

    component.ngOnInit();
    await Promise.resolve();
    configuration$.next(conf);
    expect(component.productTypeDescription('CAR')).toBe('Cartes de droits de table');
    expect(component.productTypeDescription('NOEL', 'PAF')).toBe('Participation aux événements');
    expect(component.productTypeDescription('AUTRE')).toBe('AUTRE');

    conf.revenue_and_expense_tree.revenues[0].description = 'Cartes admission';
    configuration$.next(conf);
    expect(component.productTypeDescription('CAR')).toBe('Cartes admission');
    configuration$.complete();
    component.ngOnDestroy();
  });

  it('groups products with different product codes into the same accounting category', () => {
    const { component } = createComponent();
    component.products_array = new Map([
      ['PAF', [
        {
          id: 'paf-christmas',
          name: 'Noël 2026',
          productCode: 'NOEL2026',
          account: 'PAF',
          active: true,
          stripeEnabled: true,
        } as Product,
        {
          id: 'paf-kings',
          name: 'Fête 3 Rois 2027',
          productCode: 'FETE3ROIS2027',
          account: 'PAF',
          active: true,
          stripeEnabled: true,
        } as Product,
      ]],
    ]);

    (component as unknown as { buildProductTypes(): void }).buildProductTypes();

    expect(component.productTypes.map(type => type.code)).toEqual(['PAF']);
    expect(component.productTypes[0].products.map(product => product.id))
      .toEqual(['paf-christmas', 'paf-kings']);
    expect(component.selectedProducts).toEqual(component.productTypes[0].products);
  });

  for (const onlineMode of [false, true]) {
    it(`loads local buyers without an FFB dependency (online=${onlineMode})`, async () => {
      const { component, members$, membersService } = createComponent(onlineMode);
      component.ngOnInit();
      await Promise.resolve();
      expect(membersService.listMembers).toHaveBeenCalledTimes(1);
      expect(component.membersLoading).toBeTrue();

      const active = { id: 'active', lifecycleStatus: 'ACTIVE' } as Member;
      const inactive = { id: 'inactive', lifecycleStatus: 'ARCHIVED' } as Member;
      members$.next([active, inactive]);
      expect(component.membersLoading).toBeFalse();
      expect(component.members).toEqual([active]);

      const added = { id: 'new', lifecycleStatus: 'ACTIVE' } as Member;
      members$.next([active, added]);
      expect(component.members).toEqual([active, added]);

      component.ngOnDestroy();
      members$.next([]);
      expect(component.members).toEqual([active, added]);
    });
  }

  it('keeps the embedded cashier offline despite parent route data and protects a pending basket', async () => {
    const { component, cart$, cartService } = createComponent(true);
    component.embedded = true;
    component.onlineMode = false;
    component.ngOnInit();
    await Promise.resolve();
    expect(component.onlineMode).toBeFalse();
    cart$.next({ items: [{ product: 'card' }] });
    expect(component.hasPendingSale).toBeTrue();
    expect(component.cartItemCount).toBe(1);
    cart$.next({ items: [{ product: 'card' }, { product: 'card' }] });
    expect(component.cartItemCount).toBe(2);
    cart$.next({ items: [] });
    expect(component.cartItemCount).toBe(0);
    component.tpePaymentInProgress = true;
    component.clear_sale();
    expect(cartService.clearCart).not.toHaveBeenCalled();
    expect(component.hasPendingSale).toBeTrue();
    component.tpePaymentInProgress = false;
    expect(component.hasPendingSale).toBeFalse();
    component.ngOnDestroy();
  });

  it('reports member loading failures instead of leaving a permanent spinner', async () => {
    const { component, members$, toast } = createComponent();
    spyOn(console, 'error');
    component.ngOnInit();
    await Promise.resolve();
    members$.error(new Error('Member list unavailable'));
    expect(component.membersLoading).toBeFalse();
    expect(toast.showError).toHaveBeenCalledWith('Acheteurs', 'Impossible de charger la liste des membres.');
    component.ngOnDestroy();
  });

  it('changes the sale date without resetting the buyer or touching the cart', () => {
    const { component, cartService } = createComponent();
    const buyer = { id: 'buyer', lifecycleStatus: 'ACTIVE' } as Member;
    component.buyerForm.patchValue({ buyer }, { emitEvent: false });
    component.session = { date: '2026-10-29', season: '2026/2027' };
    const reset = spyOn(component.buyerForm, 'reset').and.callThrough();

    component.date_change('2026-10-08');

    expect(component.session).toEqual({ date: '2026-10-08', season: '2026/2027' });
    expect(component.buyer).toBe(buyer);
    expect(reset).not.toHaveBeenCalled();
    expect(cartService.clearCart).not.toHaveBeenCalled();
    expect(cartService.save_sale).not.toHaveBeenCalled();
  });

  it('updates the season at the July boundary', () => {
    const { component } = createComponent();
    component.date_change('2026-06-30');
    expect(component.session.season).toBe('2025/2026');
    component.date_change('2026-07-01');
    expect(component.session.season).toBe('2026/2027');
  });

  for (const date of ['', 'invalid', '2026-02-30']) {
    it(`rejects invalid date "${date}" without altering the sale`, () => {
      const { component, toast, cartService } = createComponent();
      const session = { date: '2026-10-29', season: '2026/2027' };
      component.session = session;
      component.date_change(date);
      expect(component.session).toBe(session);
      expect(toast.showWarning).toHaveBeenCalled();
      expect(cartService.clearCart).not.toHaveBeenCalled();
    });
  }

  it('does not change the date during save or terminal payment', () => {
    const { component } = createComponent();
    const session = { date: '2026-10-29', season: '2026/2027' };
    component.session = session;
    component.isSaving = true;
    component.date_change('2026-10-08');
    expect(component.session).toBe(session);
    component.isSaving = false;
    component.tpePaymentInProgress = true;
    component.date_change('2026-10-08');
    expect(component.session).toBe(session);
  });

  const buyer = {
    id: 'buyer', firstname: 'Jean', lastname: 'TEST', lifecycleStatus: 'ACTIVE',
  } as Member;

  it('loads debt when authentication is already resolved before members arrive', async () => {
    const { component, members$, loggedMember$, buyerContext } = createComponent(true);
    loggedMember$.next(buyer);
    component.ngOnInit();
    await Promise.resolve();
    members$.next([buyer]);
    expect(component.checkoutBlocked).toBeTrue();
    await Promise.resolve();

    expect(buyerContext.setupBuyer).toHaveBeenCalledOnceWith(buyer);
    expect(component.debt_amount).toBe(30);
    expect(component.buyerBalanceReady).toBeTrue();
    expect(component.checkoutBlocked).toBeFalse();
    component.ngOnDestroy();
  });

  it('blocks checkout until a delayed balance is ready', async () => {
    const { component, members$, loggedMember$, buyerContext, stripeCheckout } = createComponent(true);
    let resolveBalance!: (state: { buyer: Member; debtAmount: number; assetAmount: number; message: string }) => void;
    buyerContext.setupBuyer.and.returnValue(new Promise(resolve => { resolveBalance = resolve; }));
    loggedMember$.next(buyer);
    component.ngOnInit();
    await Promise.resolve();
    members$.next([buyer]);
    await component.on_stripe_checkout();
    expect(stripeCheckout.initiateCheckout).not.toHaveBeenCalled();
    expect(buyerContext.loadBalance).not.toHaveBeenCalled();
    expect(component.buyerBalanceLoading).toBeTrue();
    resolveBalance({ buyer, debtAmount: 30, assetAmount: 0, message: '' });
    await Promise.resolve();
    expect(component.checkoutBlocked).toBeFalse();
    component.ngOnDestroy();
  });

  it('keeps checkout blocked with a visible retry message when balances fail', async () => {
    const { component, members$, loggedMember$, buyerContext } = createComponent(true);
    buyerContext.setupBuyer.and.rejectWith(new Error('Accounting unavailable'));
    spyOn(console, 'error');
    loggedMember$.next(buyer);
    component.ngOnInit();
    await Promise.resolve();
    members$.next([buyer]);
    await Promise.resolve();
    expect(component.checkoutBlocked).toBeTrue();
    expect(component.buyerBalanceMessage).toContain('Impossible de charger');
    buyerContext.setupBuyer.and.resolveTo({ buyer, debtAmount: 30, assetAmount: 0, message: '' });
    await component.retryBuyerBalance();
    expect(component.checkoutBlocked).toBeFalse();
    expect(component.buyerBalanceMessage).toBe('');
    component.ngOnDestroy();
  });

  it('checks the meal beneficiary, not the buyer, and blocks checkout until every beneficiary answered', async () => {
    const dinner = { id: 'product-noel', name: 'Repas de Noël', fulfillmentAction: 'SETTLE_TICKETING_RESERVATION' } as any;
    const { component, loggedMember$, eventTicketGuard, products, cart$ } = createComponent(true);
    products.loadAndOrganizeProducts.and.returnValue(new BehaviorSubject({ allProducts: [dinner], productsArray: [] }));
    const other = { id: 'member-2', firstname: 'Marie', lastname: 'AUTRE', lifecycleStatus: 'ACTIVE' } as Member;
    eventTicketGuard.refusalReason.and.callFake(async (_product: any, members: Member[]) =>
      members.some((member) => member.id === buyer.id) ? 'TEST Jean n’a pas répondu « je viens » au sondage : achat impossible.' : null);
    loggedMember$.next(buyer);
    component.ngOnInit();
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    await settle();

    cart$.next({ items: [{ product_id: 'product-noel', payee: buyer, payee_name: 'TEST Jean', paied: 15 }] });
    await settle();
    expect(component.eventTicketCheckoutBlocked).toBeTrue();
    expect(component.checkoutWarning).toContain('achat impossible');

    cart$.next({ items: [{ product_id: 'product-noel', payee: other, payee_name: 'AUTRE Marie', paied: 15 }] });
    await settle();
    expect(eventTicketGuard.refusalReason).toHaveBeenCalledWith(dinner, [other]);
    expect(component.eventTicketCheckoutBlocked).toBeFalse();

    cart$.next({ items: [
      { product_id: 'product-noel', payee: other, payee_name: 'AUTRE Marie', paied: 15 },
      { product_id: 'product-noel', payee: other, payee_name: 'AUTRE Marie', paied: 15 },
    ] });
    await settle();
    expect(component.eventTicketCheckoutWarning).toContain('deux fois');

    cart$.next({ items: [] });
    await settle();
    expect(component.eventTicketCheckoutBlocked).toBeFalse();
    component.ngOnDestroy();
  });

  it('updates changed balances without starting Stripe or clearing cart products', async () => {
    const { component, members$, loggedMember$, buyerContext, cartService, stripeCheckout } = createComponent(true);
    loggedMember$.next(buyer);
    component.ngOnInit();
    await Promise.resolve();
    members$.next([buyer]);
    await Promise.resolve();
    buyerContext.loadBalance.and.resolveTo({ buyer, debtAmount: 0, assetAmount: 10, message: '' });
    await component.on_stripe_checkout();
    expect(buyerContext.loadBalance).toHaveBeenCalledOnceWith(buyer, true);
    expect(cartService.setDebt).toHaveBeenCalledWith('TEST Jean', 0);
    expect(cartService.setAsset).toHaveBeenCalledWith('TEST Jean', 10);
    expect(cartService.clearCart).not.toHaveBeenCalled();
    expect(component.buyerBalanceMessage).toContain('confirmez à nouveau');
    expect(stripeCheckout.initiateCheckout).not.toHaveBeenCalled();
    component.ngOnDestroy();
  });

  it('does not start Stripe when the final server balance check fails', async () => {
    const { component, members$, loggedMember$, buyerContext, stripeCheckout } = createComponent(true);
    loggedMember$.next(buyer);
    component.ngOnInit();
    await Promise.resolve();
    members$.next([buyer]);
    await Promise.resolve();
    buyerContext.loadBalance.and.rejectWith(new Error('Network unavailable'));
    spyOn(console, 'error');
    await component.on_stripe_checkout();
    expect(component.buyerBalanceMessage).toContain('Aucun paiement lancé');
    expect(component.buyerBalanceLoading).toBeFalse();
    expect(stripeCheckout.initiateCheckout).not.toHaveBeenCalled();
    component.ngOnDestroy();
  });

  it('requires another click after a changed balance, then submits the updated debt', async () => {
    const { component, members$, loggedMember$, buyerContext, cartService, stripeCheckout } = createComponent(true);
    loggedMember$.next(buyer);
    component.ngOnInit();
    await Promise.resolve();
    members$.next([buyer]);
    await Promise.resolve();
    buyerContext.loadBalance.and.resolveTo({ buyer, debtAmount: 20, assetAmount: 0, message: '' });
    cartService.getCartAmount.and.returnValue(20);
    component.minimumCbAmount = 0;
    stripeCheckout.initiateCheckout.and.rejectWith(new Error('Stop before navigation'));
    spyOn(console, 'error');

    await component.on_stripe_checkout();
    expect(stripeCheckout.initiateCheckout).not.toHaveBeenCalled();
    await component.on_stripe_checkout();
    expect(stripeCheckout.initiateCheckout).toHaveBeenCalledOnceWith(
      [], buyer, 20, 0, component.session, true,
      component.onlineSuccesUrl, component.onlineCancelUrl, undefined,
    );
    expect(component.buyerBalanceMessage).toBe('');
    component.ngOnDestroy();
  });
});
