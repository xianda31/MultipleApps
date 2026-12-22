import { canReconcilePayoutStatus, paymentCartSummary, refundsForCharge, StripeReconciliationComponent, StripeRefundItem } from './stripe-reconciliation.component';
import { BookEntry, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { of, Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { environment } from '../../../../environments/environment';
import { DBhandler } from '../../../common/services/graphQL.service';
import { BookService } from '../../services/book.service';
import { MembersService } from '../../../common/services/members.service';
import { ToastService } from '../../../common/services/toast.service';
import { SystemDataService } from '../../../common/services/system-data.service';
import { StripeService } from '../../../front/services/stripe.service';
import { StripeReconciliationHealthService } from '../services/stripe-reconciliation-health.service';

describe('Stripe payment cart summary', () => {
  it('summarizes a shared product without exposing technical operation labels', () => {
    const bookEntry = {
      id: 'shared-purchase',
      season: '2026/2027',
      date: '2026-09-25',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_carte,
      amounts: {},
      operations: [
        { label: 'vendu par en ligne', member: 'DAVOINE Brigitte', values: { CAR: 30 } },
        { label: 'vendu par en ligne (co-acheteur)', member: 'AUTRE Jean', values: { CAR: 0 } },
      ],
    } satisfies BookEntry;

    expect(paymentCartSummary(bookEntry)).toBe('ligne — CAR · 2 bénéficiaires');
  });

  it('identifies a terminal purchase', () => {
    const bookEntry = {
      id: 'terminal-purchase',
      season: '2026/2027',
      date: '2026-09-25',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_carte,
      amounts: {},
      operations: [
        { label: 'vendu par TPE', member: 'TEST Jean', values: { CAR: 30 } },
      ],
    } satisfies BookEntry;

    expect(paymentCartSummary(bookEntry, 'terminal')).toBe('TPE — CAR');
  });
});

describe('Stripe payout refund matching', () => {
  it('matches a refund by chargeId when its stripeTag is unavailable', () => {
    const refunds: StripeRefundItem[] = [{
      refundId: 're_test',
      chargeId: 'ch_refunded',
      stripeTag: null,
      bookEntryId: null,
      amountCents: -3000,
      feesCents: 0,
      netCents: -3000,
      reason: null,
    }];

    expect(refundsForCharge({
      chargeId: 'ch_refunded',
      stripeTag: 'stripe:charge',
      bookEntryId: null,
      grossCents: 3000,
    }, refunds)).toEqual(refunds);
  });

  it('does not match a refund belonging to another charge', () => {
    const refunds: StripeRefundItem[] = [{
      refundId: 're_other',
      chargeId: 'ch_other',
      stripeTag: 'stripe:other',
      bookEntryId: 'other-entry',
      amountCents: -3000,
      feesCents: 0,
      netCents: -3000,
      reason: null,
    }];

    expect(refundsForCharge({
      chargeId: 'ch_charge',
      stripeTag: 'stripe:charge',
      bookEntryId: 'charge-entry',
      grossCents: 3000,
    }, refunds)).toEqual([]);
  });
});

describe('Stripe payout reconciliation status', () => {
  it('allows only paid payouts to be reconciled', () => {
    expect(canReconcilePayoutStatus('paid')).toBeTrue();
    expect(canReconcilePayoutStatus('pending')).toBeFalse();
    expect(canReconcilePayoutStatus('in_transit')).toBeFalse();
    expect(canReconcilePayoutStatus('canceled')).toBeFalse();
    expect(canReconcilePayoutStatus('failed')).toBeFalse();
  });
});

describe('Stripe payout reconciliation refresh', () => {
  it('ignores intermediate book updates while a payout is being reconciled', () => {
    const component = Object.create(StripeReconciliationComponent.prototype) as StripeReconciliationComponent;
    const bookEntries$ = new Subject<BookEntry[]>();
    const bookService = jasmine.createSpyObj('BookService', ['list_book_entries']);
    bookService.list_book_entries.and.returnValue(bookEntries$);
    const membersService = jasmine.createSpyObj('MembersService', ['listMembers']);
    membersService.listMembers.and.returnValue(of([]));
    const stripeService = jasmine.createSpyObj('StripeService', ['getWebhookHealth', 'listPayouts']);
    stripeService.getWebhookHealth.and.resolveTo({
      windowDays: 30,
      totalEvents: 0,
      pendingEvents: 0,
      deliveredEvents: 0,
      status: 'ok',
      events: [],
    });

    stripeService.listPayouts.and.resolveTo([]);
    const systemDataService = jasmine.createSpyObj('SystemDataService', ['get_configuration']);
    systemDataService.get_configuration.and.returnValue(of({ CB_fees_account: 'FRAIS_CB' }));
    Object.assign(component as object, {
      isDevMode: true,
      stripeSource: 'test',
      processingPayout: true,
      bookService,
      membersService,
      stripeService,
      systemDataService,
      toastService: jasmine.createSpyObj('ToastService', ['showError']),
    });
    const loadLines = spyOn(component, 'loadLines').and.resolveTo();

    component.ngOnInit();
    bookEntries$.next([]);
    expect(loadLines).not.toHaveBeenCalled();

    component.processingPayout = false;
    bookEntries$.next([]);
    expect(loadLines).toHaveBeenCalledTimes(1);
  });

  it('does not inspect or delete an abandoned entry before the 24 hour delay', async () => {
    const component = Object.create(StripeReconciliationComponent.prototype) as StripeReconciliationComponent;
    const stripeService = jasmine.createSpyObj<StripeService>('StripeService', ['inspectPaymentDisposition']);
    const bookService = jasmine.createSpyObj<BookService>('BookService', ['delete_book_entry']);
    const toastService = jasmine.createSpyObj<ToastService>('ToastService', ['showWarning']);
    const entry = {
      id: 'recent',
      season: '2026/2027',
      date: '2026-12-22',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_carte,
      stripeSessionId: 'cs_recent',
      amounts: {},
      operations: [],
    } satisfies BookEntry;
    Object.assign(component, {
      staleAbandonedCheckouts: [],
      stripeService,
      bookService,
      toastService,
    });

    await component.deleteAbandonedCheckout(entry);

    expect(stripeService.inspectPaymentDisposition).not.toHaveBeenCalled();
    expect(bookService.delete_book_entry).not.toHaveBeenCalled();
    expect(toastService.showWarning).toHaveBeenCalled();
  });

  it('keeps a stale abandoned entry when Stripe reports that it was paid', async () => {
    const component = Object.create(StripeReconciliationComponent.prototype) as StripeReconciliationComponent;
    const stripeService = jasmine.createSpyObj<StripeService>('StripeService', ['inspectPaymentDisposition']);
    const bookService = jasmine.createSpyObj<BookService>('BookService', ['delete_book_entry']);
    const toastService = jasmine.createSpyObj<ToastService>('ToastService', ['showWarning']);
    const entry = {
      id: 'paid',
      season: '2026/2027',
      date: '2026-12-20',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_carte,
      stripeSessionId: 'cs_paid',
      amounts: {},
      operations: [],
    } satisfies BookEntry;
    stripeService.inspectPaymentDisposition.and.resolveTo({
      paymentReferenceId: 'cs_paid',
      stripeStatus: 'complete',
      paymentStatus: 'paid',
      safeToDelete: false,
    });
    Object.assign(component, {
      staleAbandonedCheckouts: [entry],
      stripeSource: 'live',
      stripeService,
      bookService,
      toastService,
      isDevMode: false,
      portableTraining: false,
    });
    spyOn(component, 'loadLines').and.resolveTo();

    await component.deleteAbandonedCheckout(entry);

    expect(bookService.delete_book_entry).not.toHaveBeenCalled();
    expect(toastService.showWarning).toHaveBeenCalled();
    expect(component.loadLines).toHaveBeenCalled();
  });
});

describe('Stripe reconciliation environment', () => {
  const originalTraining = environment.portable_training;
  const originalProduction = environment.production;
  let stripeService: jasmine.SpyObj<StripeService>;

  beforeEach(async () => {
    stripeService = jasmine.createSpyObj('StripeService', ['getWebhookHealth', 'listPayouts']);
    stripeService.getWebhookHealth.and.resolveTo({
      windowDays: 7, totalEvents: 0, pendingEvents: 0, deliveredEvents: 0, status: 'ok', events: [],
    });
    stripeService.listPayouts.and.resolveTo([]);
    await TestBed.configureTestingModule({
      imports: [StripeReconciliationComponent],
      providers: [
        { provide: DBhandler, useValue: {} },
        { provide: BookService, useValue: { list_book_entries: () => of([]) } },
        { provide: MembersService, useValue: { listMembers: () => of([]) } },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['showError']) },
        { provide: SystemDataService, useValue: { get_configuration: () => of({ CB_fees_account: 'FRAIS_CB' }) } },
        { provide: StripeService, useValue: stripeService },
        { provide: StripeReconciliationHealthService, useValue: {} },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    environment.portable_training = originalTraining;
    environment.production = originalProduction;
  });

  for (const scenario of [
    { training: true, production: true, expected: 'test', readOnly: false },
    { training: true, production: false, expected: 'test', readOnly: false },
    { training: false, production: true, expected: 'live', readOnly: false },
    { training: false, production: false, expected: 'live', readOnly: true },
  ] as const) {
    it(`uses ${scenario.expected} with training=${scenario.training}, production=${scenario.production} even when live is selected`, async () => {
      environment.portable_training = scenario.training;
      environment.production = scenario.production;
      const fixture = TestBed.createComponent(StripeReconciliationComponent);
      const component = fixture.componentInstance;
      spyOn(component, 'loadLines').and.resolveTo();
      fixture.detectChanges();
      await fixture.whenStable();
      component.stripeSource = 'live';
      await component.onStripeSourceChange();
      fixture.detectChanges();

      expect(component.effectiveStripeSource).toBe(scenario.expected);
      expect(stripeService.listPayouts.calls.mostRecent().args).toEqual([scenario.expected]);
      expect(stripeService.getWebhookHealth.calls.mostRecent().args).toEqual([scenario.expected]);
      expect(component.isProductionReadOnlyMode).toBe(scenario.readOnly);
      const page: HTMLElement = fixture.nativeElement;
      expect(page.querySelector('#stripeSourceLive') !== null).toBe(!scenario.training && !scenario.production);
      if (scenario.training) expect(page.querySelector('[role="status"]')!.textContent).toContain('mode Test');
    });
  }
});