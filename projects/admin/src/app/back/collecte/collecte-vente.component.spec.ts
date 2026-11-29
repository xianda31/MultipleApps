import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NgbModal, NgbModalConfig } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { ProductService } from '../../common/services/product.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { ToastService } from '../../common/services/toast.service';
import { Product } from '../products/product.interface';
import { BookService } from '../services/book.service';
import { CardPaymentOrchestratorService } from '../services/card-payment-orchestrator.service';
import { PaymentMode } from '../shop/cart/cart.interface';
import { ShopInitializationService } from '../shop/services/shop-initialization.service';
import { StripeTerminalService } from '../shop/services/stripe-terminal.service';
import { SondageService } from '../sondage/sondage.service';
import { SurveyResultsService } from '../sondage/survey-results.service';
import { BilletterieComponent } from './collecte-vente.component';
import { TicketingPayment, TicketingService } from './ticketing.service';

describe('Billetterie checkout dialog', () => {
  const product: Product = {
    id: 'event', name: 'Test event', description: '', glyph: '', price: 15,
    account: 'EVENT', paired: false, currency: 'EUR', stripeEnabled: false, active: true,
  };
  const payment: TicketingPayment = {
    id: 'payment', productId: product.id, eventTitle: product.name, season: '2026',
    date: '2026-11-25', createdAt: '2026-11-25T10:00:00Z', updatedAt: '2026-11-25T10:00:00Z',
    status: 'active', paymentMode: 'cash', totalAmount: 30, reservationCount: 2,
  };
  let fixture: ComponentFixture<BilletterieComponent>;
  let component: BilletterieComponent;
  let ticketing: jasmine.SpyObj<TicketingService>;
  let card: jasmine.SpyObj<CardPaymentOrchestratorService>;
  let toast: jasmine.SpyObj<ToastService>;

  function reservation(id: string, name: string): BilletterieComponent['reservations'][number] {
    return {
      id, memberName: name, reservationKey: id, isMember: true, reservationStatus: 'reserved',
      expectedProductId: product.id, eventTitle: product.name, season: '2026', date: '2026-11-25',
      createdAt: payment.createdAt, updatedAt: payment.updatedAt, selected: false, price: 15, product,
    };
  }

  function openCheckout(): void {
    component.paymentsEnabled = true;
    component.reservations.forEach(row => row.selected = true);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.selection-checkout .checkout-submit').click();
    TestBed.inject(ApplicationRef).tick();
  }

  beforeEach(async () => {
    registerLocaleData(localeFr);
    ticketing = jasmine.createSpyObj<TicketingService>('TicketingService', [
      'createPayment', 'markReservationsSold', 'listEventReservations', 'listEventPayments',
      'getEventClosure', 'getEventClosureState', 'previewClosure', 'closeEvent', 'reopenEvent', 'importReservations',
    ]);
    ticketing.createPayment.and.resolveTo(payment);
    ticketing.markReservationsSold.and.resolveTo();
    ticketing.listEventReservations.and.resolveTo([]);
    ticketing.listEventPayments.and.resolveTo([]);
    ticketing.getEventClosure.and.resolveTo(null);
    ticketing.getEventClosureState.and.resolveTo({ closure: null, reports: [] });
    ticketing.previewClosure.and.resolveTo({ expectedCashCents: 3000, expectedChequeCents: 0, sequence: 1 });
    ticketing.closeEvent.and.resolveTo();
    ticketing.reopenEvent.and.resolveTo();
    card = jasmine.createSpyObj<CardPaymentOrchestratorService>(
      'CardPaymentOrchestratorService', ['payByCard', 'cancelRemotePayment'], { isRemoteMode: true },
    );
    card.payByCard.and.resolveTo();
    card.cancelRemotePayment.and.resolveTo();
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['showError', 'showSuccess', 'showWarning']);
    await TestBed.configureTestingModule({
      imports: [BilletterieComponent],
      providers: [
        { provide: ProductService, useValue: { listProducts: () => of([]) } },
        { provide: TicketingService, useValue: ticketing },
        { provide: BookService, useValue: { refresh_book_entries: () => Promise.resolve() } },
        { provide: ToastService, useValue: toast },
        { provide: SystemDataService, useValue: {
          get_season: () => '2026', get_configuration: () => of({ tpe_payment_active: true }),
        } },
        { provide: StripeTerminalService, useValue: { status$: of('idle'), isNativeAndroid: false } },
        { provide: ShopInitializationService, useValue: {
          initTPE: () => Promise.resolve(), tpeReaderConnected$: of(false),
          tpeReaderLabel$: of(''), tpeScanning$: of(false),
        } },
        { provide: CardPaymentOrchestratorService, useValue: card },
        { provide: SurveyResultsService, useValue: {} },
        { provide: SondageService, useValue: { listSurveys: () => Promise.resolve([]) } },
      ],
    }).compileComponents();
    TestBed.inject(NgbModalConfig).animation = false;
    fixture = TestBed.createComponent(BilletterieComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    component.eventProduct = product;
    component.closureLoaded = true;
    component.reservations = [reservation('one', 'Alice Test'), reservation('two', 'Bruno Test')];
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('opens only on the explicit button and preserves selections on dismissal', async () => {
    component.paymentsEnabled = true;
    const checkboxes = fixture.nativeElement.querySelectorAll('.reservation-row input');
    checkboxes[0].click();
    checkboxes[1].click();
    fixture.detectChanges();
    expect(document.querySelector('ngb-modal-window')).toBeNull();
    fixture.nativeElement.querySelector('.selection-checkout .checkout-submit').click();
    TestBed.inject(ApplicationRef).tick();
    expect(document.querySelectorAll('.mini-cart-item').length).toBe(2);
    expect(document.querySelector('.checkout-total')?.textContent).toContain('30,00');
    expect(ticketing.createPayment).not.toHaveBeenCalled();
    expect(card.payByCard).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>('.modal-header .btn-close')!.click();
    await fixture.whenStable();
    expect(component.selectedCount).toBe(2);
    expect(component.checkoutOpen).toBeFalse();
    openCheckout();
    document.querySelector<HTMLElement>('ngb-modal-window')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await fixture.whenStable();
    expect(component.checkoutOpen).toBeFalse();
    expect(component.selectedCount).toBe(2);
  });

  it('requires per-page authorization and hides cancelled payments without deleting them', () => {
    component.reservations[0].selected = true;
    component.payments = [{ ...payment, status: 'cancelled' }];
    fixture.detectChanges();
    expect(component.canOpenCheckout).toBeFalse();
    expect(component.canValidateMiniCart).toBeFalse();
    expect(fixture.nativeElement.querySelectorAll('.payment-row').length).toBe(0);
    expect(fixture.nativeElement.querySelector('.payment-history').textContent).toContain('Aucun encaissement');
    expect(component.payments.length).toBe(1);
    component.paymentsEnabled = true;
    expect(component.canOpenCheckout).toBeTrue();
  });

  it('requires confirmation to open the event cashbox, but not to close it', async () => {
    const switchButton: HTMLButtonElement = fixture.nativeElement.querySelector('#paymentsEnabled');
    switchButton.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    fixture.detectChanges();

    expect(document.querySelector('ngb-tooltip-window')?.textContent).toContain('clôture comptable');
    expect(component.paymentsEnabled).toBeFalse();
    switchButton.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    switchButton.click();
    TestBed.inject(ApplicationRef).tick();
    expect(component.paymentsEnabled).toBeFalse();
    const dialog = document.querySelector<HTMLElement>('ngb-modal-window')!;
    expect(dialog.textContent).toContain('Test event');
    expect(dialog.textContent).toContain('clôture et la comptabilisation seront confirmées séparément');
    Array.from(dialog.querySelectorAll('button')).find(button => button.textContent?.includes('Annuler'))!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.paymentsEnabled).toBeFalse();

    switchButton.click();
    TestBed.inject(ApplicationRef).tick();
    Array.from(document.querySelectorAll<HTMLButtonElement>('ngb-modal-window button'))
      .find(button => button.textContent?.includes('Ouvrir la caisse'))!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(switchButton.getAttribute('aria-pressed')).toBe('true');
    expect(switchButton.querySelector('.bi-unlock-fill')).not.toBeNull();
    switchButton.click();
    fixture.detectChanges();
    expect(switchButton.querySelector('.bi-lock-fill')).not.toBeNull();
    expect(document.querySelector('ngb-modal-window')).toBeNull();
  });

  it('keeps reservations visible but blocks payments when closure status cannot be loaded', async () => {
    ticketing.listEventReservations.and.resolveTo([reservation('one', 'Alice Test')]);
    ticketing.getEventClosureState.and.rejectWith(new Error('Configuration Amplify à mettre à jour'));
    component.paymentsEnabled = true;
    await component.refreshFromDb();
    component.reservations[0].selected = true;
    fixture.detectChanges();
    expect(component.reservations.length).toBe(1);
    expect(component.canOpenCheckout).toBeFalse();
    expect(toast.showError).toHaveBeenCalledWith('Billetterie', 'Configuration Amplify à mettre à jour');
    expect(fixture.nativeElement.textContent).toContain('État de clôture indisponible');
  });

  it('charges members and guests their event prices together and keeps recorded prices for paid reservations', async () => {
    component.eventProduct = { ...product, nonMemberPrice: 20 };
    ticketing.listEventReservations.and.resolveTo([
      reservation('one', 'Alice Test'),
      { ...reservation('two', 'John Guest'), isMember: false },
      { ...reservation('paid', 'Paid Guest'), isMember: false, reservationStatus: 'sold', paidAmount: 18 },
    ]);
    await component.refreshFromDb();
    expect(component.reservations.map(row => row.price)).toEqual([15, 20]);
    expect(component.soldReservations[0].price).toBe(18);
    expect(component.dueAmount).toBe(35);
    openCheckout();
    await component.validateMiniCart();
    expect(ticketing.createPayment).toHaveBeenCalledWith(jasmine.objectContaining({ totalAmount: 35 }));
    expect(ticketing.markReservationsSold).toHaveBeenCalledWith(jasmine.objectContaining({
      paidByReservationId: jasmine.objectContaining({
        one: jasmine.objectContaining({ amount: 15 }),
        two: jasmine.objectContaining({ amount: 20 }),
      }),
    }));
  });

  it('uses the ordinary price when the guest price is absent, but accepts a zero guest price', async () => {
    ticketing.listEventReservations.and.resolveTo([{ ...reservation('guest', 'Guest'), isMember: false }]);
    await component.refreshFromDb();
    expect(component.reservations[0].price).toBe(15);
    component.eventProduct = { ...product, nonMemberPrice: 0 };
    await component.refreshFromDb();
    expect(component.reservations[0].price).toBe(0);
  });

  it('requires counted amounts and a comment for discrepancies, without deposit confirmation', async () => {
    const root: HTMLElement = fixture.nativeElement;
    const closureButton = Array.from(root.querySelectorAll<HTMLButtonElement>('.collecte-payments-panel button'))
      .find(button => button.textContent?.includes('Clôture espèces'))!;
    closureButton.click();
    await fixture.whenStable();
    expect(ticketing.previewClosure).toHaveBeenCalledOnceWith(product.id);
    component.closureCash = 28;
    component.closureCheque = 0;
    expect(component.canConfirmClosure).toBeFalse();
    component.closureComment = 'Écart constaté';
    expect(component.canConfirmClosure).toBeTrue();
    expect(document.querySelector('#closure-deposit')).toBeNull();
    TestBed.inject(NgbModal).dismissAll();
  });

  it('displays the frozen unpaid list and blocks later ticketing changes', async () => {
    const closure = {
      id: 'closure', eventId: product.id, eventTitle: product.name, date: '2026-11-26',
      createdAt: '2026-11-26T14:00:00Z', entryIds: ['entry1', 'entry2'],
      unpaidReservations: [{ id: 'unpaid', memberName: 'Camille', isMember: true, amountCents: 1500 }],
      reconciliation: { comment: '', modes: [
        { mode: 'cash' as const, expectedCents: 3000, countedCents: 3000, differenceCents: 0,
          revenueAccount: 'EVENT', paymentIds: ['payment'], reservationIds: ['one', 'two'] },
        { mode: 'cheque' as const, expectedCents: 0, countedCents: 0, differenceCents: 0,
          revenueAccount: 'EVENT', paymentIds: [], reservationIds: [] },
      ] },
    };
    const root: HTMLElement = fixture.nativeElement;
    const closureButton = Array.from(root.querySelectorAll<HTMLButtonElement>('.collecte-payments-panel button'))
      .find(button => button.textContent?.includes('Clôture espèces'))!;
    closureButton.click();
    await fixture.whenStable();
    component.closureCash = 30;
    component.closureCheque = 0;
    ticketing.getEventClosure.and.resolveTo(closure);
    ticketing.getEventClosureState.and.resolveTo({ closure, reports: [closure] });
    await component.confirmClosure();
    await fixture.whenStable();
    expect(ticketing.closeEvent).toHaveBeenCalledOnceWith(jasmine.objectContaining({
      eventId: product.id, expectedCashCents: 3000, countedCashCents: 3000, countedChequeCents: 0,
    }));
    expect(component.eventClosure).toEqual(closure);
    expect(component.paymentsEnabled).toBeFalse();
    expect(component.canCancelPayment(payment)).toBeFalse();
    component.reservations = [reservation('other', 'Autre Personne')];
    component.reservations[0].selected = true;
    component.paymentsEnabled = true;
    component.selectedPaymentMode = PaymentMode.CASH;
    expect(component.canValidateMiniCart).toBeFalse();
    component.selectedPaymentMode = PaymentMode.CARD;
    expect(component.canOpenCheckout).toBeFalse();
    expect(component.canValidateMiniCart).toBeFalse();
    expect(component.canCancelPayment({ ...payment, paymentMode: 'card' })).toBeFalse();
    fixture.detectChanges();
    expect(root.textContent).toContain('Impayés à la clôture : 1');
    expect(root.textContent).toContain('Camille');
    expect(root.textContent).not.toContain('Voir l’écriture');
    expect(root.querySelector<HTMLButtonElement>('#paymentsEnabled')?.disabled).toBeTrue();
    component.availableSurveys = [{
      id: 'survey', title: 'Test', closingDate: '2026-11-26', productTag: product.id,
      createdAt: payment.createdAt, updatedAt: payment.updatedAt,
    }];
    await component.synchronizeEventReservations();
    expect(ticketing.importReservations).not.toHaveBeenCalled();
  });

  it('confirms reopening, keeps past reports visible and protects only accounted payments', async () => {
    const report = {
      id: 'closure', eventId: product.id, eventTitle: product.name, date: '2026-11-26',
      createdAt: '2026-11-26T14:00:00Z', entryIds: [],
      unpaidReservations: [{ id: 'unpaid', memberName: 'Camille', isMember: true, amountCents: 1500 }],
      reconciliation: { comment: '', modes: [{
        mode: 'cash' as const, expectedCents: 3000, countedCents: 3000, differenceCents: 0,
        revenueAccount: 'EVENT', paymentIds: ['payment'], reservationIds: ['one'],
      }] },
    };
    const secondReport = {
      ...report, id: 'closure-2', createdAt: '2026-11-27T14:00:00Z',
      reconciliation: { comment: '', modes: [{ ...report.reconciliation.modes[0], paymentIds: ['second'], reservationIds: [] }] },
    };
    const later = { ...payment, id: 'later' };
    ticketing.listEventPayments.and.resolveTo([payment, { ...payment, id: 'second' }, later]);
    ticketing.listEventReservations.and.resolveTo([{ ...reservation('one', 'Alice Test'), reservationStatus: 'sold' }]);
    ticketing.getEventClosureState.and.resolveTo({ closure: secondReport, reports: [report, secondReport] });
    await component.refreshFromDb();
    fixture.detectChanges();
    const button = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(item => item.textContent?.includes('Rouvrir la billetterie'))!;
    button.click();
    TestBed.inject(ApplicationRef).tick();
    expect(ticketing.reopenEvent).not.toHaveBeenCalled();
    expect(document.querySelector('ngb-modal-window')?.textContent).toContain('Les fiches et écritures précédentes restent inchangées');
    ticketing.getEventClosureState.and.resolveTo({ closure: null, reports: [report, secondReport] });
    Array.from(document.querySelectorAll<HTMLButtonElement>('ngb-modal-window button'))
      .find(item => item.textContent?.includes('Rouvrir la billetterie'))!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(ticketing.reopenEvent).toHaveBeenCalledOnceWith(product.id, 2);
    expect(component.eventClosure).toBeNull();
    expect(component.canCancelPayment(component.payments[0])).toBeFalse();
    expect(component.canCancelPayment(component.payments[1])).toBeFalse();
    expect(component.canCancelPayment(component.payments[2])).toBeTrue();
    expect(component.payments[1].accountedAt).toBe(secondReport.createdAt);
    expect(component.soldReservations[0].accountedAt).toBe(report.createdAt);
    expect(fixture.nativeElement.textContent).toContain('Camille');
  });

  it('places refresh and summaries with reservations and the payment switch in the event cashbox', () => {
    const root: HTMLElement = fixture.nativeElement;
    const refresh = Array.from(root.querySelectorAll<HTMLButtonElement>('.collecte-products-panel button'))
      .find(button => button.textContent?.includes('Rafraîchir'))!;
    const synchronize = spyOn(component, 'synchronizeEventReservations').and.resolveTo();
    expect(refresh).toBeTruthy();
    expect(root.querySelector('#reservations-title')?.parentElement?.querySelector('#unpaidOnly')).not.toBeNull();
    expect(root.querySelector('.collecte-products-panel input[type="search"]')).toBeNull();
    expect(root.querySelector('.ticketing-toolbar .ticketing-context')).not.toBeNull();
    expect(root.querySelector('.collecte-products-panel')?.textContent).not.toContain('Tout sélectionner');
    expect(root.querySelector('.collecte-products-panel .event-cashbox')).toBeNull();
    expect(root.querySelector('#reservations-title')?.textContent).toContain('Réservations et paiements');
    expect(root.querySelector('.collecte-products-panel #ticketing-summary-content .summary-reservations')).not.toBeNull();
    expect(root.querySelector('#payments-title')?.textContent).toContain('Finaliser les encaissements');
    const cashbox = root.querySelector<HTMLElement>('.collecte-payments-panel .event-cashbox');
    expect(root.querySelector('#payments-title')?.parentElement).toBe(cashbox);
    expect(cashbox?.querySelector('#paymentsEnabled')).not.toBeNull();
    expect(cashbox?.querySelector('#paymentsEnabled')?.textContent).toContain('Caisse fermée');
    expect(root.querySelector('#payments-enabled-help')).toBeNull();
    expect(root.querySelector('.ticketing-help')?.textContent).toContain('séparée de la caisse habituelle');
    expect(root.querySelector('.ticketing-context')?.textContent).not.toContain('Encaissement du');
    refresh.click();
    expect(synchronize).toHaveBeenCalledOnceWith(true);
  });

  it('can clear selected reservations without a select-all action', () => {
    component.reservations.forEach(row => row.selected = true);
    fixture.detectChanges();
    const clear = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.includes('Effacer la sélection'))!;
    clear.click();
    fixture.detectChanges();
    expect(component.selectedCount).toBe(0);
    expect(fixture.nativeElement.querySelector('.selection-checkout .btn-link')).toBeNull();
  });

  it('shows paid reservations when the unpaid-only switch is turned off', () => {
    component.soldReservations = [{ ...component.reservations[0], id: 'paid', reservationStatus: 'sold' }];
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.reservation-row').length).toBe(2);
    fixture.nativeElement.querySelector('#unpaidOnly').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.reservation-row').length).toBe(3);
    expect(fixture.nativeElement.querySelector('.row-paid input').disabled).toBeTrue();
  });

  it('locks dismissal and edits during persistence, then closes after successful recording', async () => {
    let finish!: () => void;
    ticketing.markReservationsSold.and.returnValue(new Promise<void>(resolve => finish = resolve));
    openCheckout();
    const saving = component.validateMiniCart();
    await Promise.resolve();
    TestBed.inject(NgbModal).dismissAll('attempt while saving');
    component.toggleReservationSelection('one');
    component.selectPaymentMode(PaymentMode.CHEQUE);
    expect(component.checkoutOpen).toBeTrue();
    expect(component.selectedCount).toBe(2);
    expect(component.selectedPaymentMode).toBe(PaymentMode.CASH);
    finish();
    await saving;
    await fixture.whenStable();
    expect(component.checkoutOpen).toBeFalse();
    expect(document.querySelector('ngb-modal-window')).toBeNull();
    expect(ticketing.markReservationsSold).toHaveBeenCalledWith(jasmine.objectContaining({
      reservationIds: ['one', 'two'], paymentId: payment.id, paymentMode: 'cash',
    }));
    expect(component.selectedCount).toBe(0);
  });

  it('keeps the dialog and selection on a recording failure and reports the error', async () => {
    ticketing.markReservationsSold.and.rejectWith(new Error('Recording failed'));
    openCheckout();
    await component.validateMiniCart();
    expect(component.checkoutOpen).toBeTrue();
    expect(component.selectedCount).toBe(2);
    expect(component.saleSubmitInProgress).toBeFalse();
    expect(toast.showError).toHaveBeenCalledWith('Billetterie', 'Recording failed');
  });

  it('keeps remote card checkout locked until actual success, not request initiation', async () => {
    openCheckout();
    component.tpeReaderConnected = true;
    component.selectPaymentMode(PaymentMode.CARD);
    await component.validateMiniCart();
    expect(component.checkoutOpen).toBeTrue();
    expect(component.saleSubmitInProgress).toBeTrue();
    expect(ticketing.createPayment).not.toHaveBeenCalled();
    TestBed.inject(NgbModal).dismissAll('attempt during card payment');
    expect(component.checkoutOpen).toBeTrue();
    await card.payByCard.calls.mostRecent().args[1].onSuccess({
      paymentIntentId: 'intent', stripeTag: 'stripe:test',
    });
    await fixture.whenStable();
    expect(component.checkoutOpen).toBeFalse();
    expect(ticketing.createPayment).toHaveBeenCalledWith(jasmine.objectContaining({ paymentMode: 'card' }));
  });

  it('keeps a failed remote payment open for correction without recording a receipt', async () => {
    openCheckout();
    component.tpeReaderConnected = true;
    component.selectPaymentMode(PaymentMode.CARD);
    await component.validateMiniCart();
    card.payByCard.calls.mostRecent().args[1].onFailed('Declined', true);
    expect(component.checkoutOpen).toBeTrue();
    expect(component.saleSubmitInProgress).toBeFalse();
    expect(ticketing.createPayment).not.toHaveBeenCalled();
    expect(toast.showError).toHaveBeenCalledWith('Paiement CB', 'Declined');
  });

  it('renders 150 reservations and receipts in responsive columns without horizontal scrolling', () => {
    fixture.nativeElement.style.width = '1440px';
    component.reservations = Array.from({ length: 150 }, (_, index) =>
      reservation(`reservation-${index}`, `Person ${String(index).padStart(3, '0')}`));
    component.payments = component.reservations.map((row, index) => ({
      ...payment, id: `payment-${index}`, reservationCount: 1, totalAmount: row.price,
    }));
    component.soldReservations = component.reservations.map((row, index) => ({
      ...row, id: `sold-${index}`, reservationStatus: 'sold', paymentId: `payment-${index}`,
    }));
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const columnCount = matchMedia('(max-width: 767.98px)').matches ? 1 : 2;
    for (const selector of ['.reservation-row', '.payment-row']) {
      const rows = root.querySelectorAll<HTMLElement>(selector);
      expect(rows.length).toBe(150);
      const first = rows[0].getBoundingClientRect();
      const last = rows[149].getBoundingClientRect();
      expect(new Set(Array.from(rows, row => Math.round(row.getBoundingClientRect().left))).size).toBe(columnCount);
      if (columnCount === 2) {
        expect(last.left).toBeGreaterThan(first.left);
        expect(Math.abs(rows[75].getBoundingClientRect().top - first.top)).toBeLessThan(2);
      } else {
        expect(last.top).toBeGreaterThan(first.top);
      }
    }
    for (const selector of ['.reservation-list', '.payment-history']) {
      const list = root.querySelector<HTMLElement>(selector)!;
      expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
    }
    component.paymentFilter = 'Person 149';
    fixture.detectChanges();
    expect(root.querySelectorAll('.payment-row').length).toBe(1);
    expect(root.querySelector('.payment-names')?.textContent).toBe('Person 149');
    component.paymentFilter = 'No match';
    fixture.detectChanges();
    expect(root.querySelectorAll('.payment-row').length).toBe(0);
    expect(root.querySelector('.payment-history')?.textContent).toContain('recherche');
  });

  it('removes its open dialog when the page is destroyed', () => {
    openCheckout();
    fixture.destroy();
    expect(document.querySelector('ngb-modal-window')).toBeNull();
  });
});
