import { Component, OnDestroy, OnInit, TemplateRef } from '@angular/core';
import { CommonModule, CurrencyPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { NgbModal, NgbModalRef, NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';

import { Product } from '../products/product.interface';
import { ProductService } from '../../common/services/product.service';
import { BookService } from '../services/book.service';
import { ToastService } from '../../common/services/toast.service';
import { SystemDataService } from '../../common/services/system-data.service';
import { StripeTerminalService, TerminalStatus } from '../shop/services/stripe-terminal.service';
import { ShopInitializationService } from '../shop/services/shop-initialization.service';
import { CardPaymentOrchestratorService } from '../services/card-payment-orchestrator.service';
import { PaymentMode } from '../shop/cart/cart.interface';
import { SurveyResultsService } from '../sondage/survey-results.service';
import { SondageService, SurveyItem } from '../sondage/sondage.service';

import {
  BookEntry,
  FINANCIAL_ACCOUNT,
  TRANSACTION_ID,
} from '../../common/interfaces/accounting.interface';
import { TRANSACTION_DIRECTORY } from '../../common/interfaces/transaction.definition';
import { TicketingClosure, TicketingPayment, TicketingService, TicketingReservation } from './ticketing.service';
import { BILLETTERIE_CSV_HEADERS, billetterieCsvRows, paidChannelLabel, paymentModeLabel } from './billetterie-export';

const EVENT_PRODUCT_KEY = 'billetterie-event-product';

function readStoredEventProductId(): string {
  try { return localStorage.getItem(EVENT_PRODUCT_KEY) ?? ''; } catch { return ''; }
}

function storeEventProductId(productId: string): void {
  try { localStorage.setItem(EVENT_PRODUCT_KEY, productId); } catch { /* stockage indisponible */ }
}

interface ReservationView extends TicketingReservation {
  selected: boolean;
  price: number;
  product: Product | null;
}

@Component({
  selector: 'app-billetterie',
  standalone: true,
  imports: [CommonModule, FormsModule, CurrencyPipe, NgbTooltipModule],
  templateUrl: './collecte-vente.component.html',
  styleUrl: './collecte-vente.component.scss',
})
export class BilletterieComponent implements OnInit, OnDestroy {
  paymentMode = PaymentMode;
  selectedPaymentMode: PaymentMode = PaymentMode.CASH;
  tpePaymentActive = false;

  tpeStatus: TerminalStatus = 'idle';
  tpeReaderLabel = '';
  tpeReaderScanning = false;
  tpeReaderConnected = false;
  tpePaymentInProgress = false;
  saleSubmitInProgress = false;
  accountingInProgress = false;

  /** Événement suivi : un produit « Billetterie » dédié (ex. « Repas de Noël 2026 »). */
  eventProduct: Product | null = null;
  eventProducts: Product[] = [];

  reservations: ReservationView[] = [];
  soldReservations: ReservationView[] = [];
  payments: TicketingPayment[] = [];
  eventClosure: TicketingClosure | null = null;
  closureReports: TicketingClosure[] = [];
  closureLoaded = false;
  closureSequence = 1;
  closureExpectedCashCents = 0;
  closureExpectedChequeCents = 0;
  closureCash: number | null = null;
  closureCheque: number | null = null;
  closureComment = '';
  closureDate = '';

  paymentFilter = '';
  paymentsEnabled = false;
  showOnlyUnpaid = true;
  summaryExpanded = false;
  paymentSummaryExpanded = false;

  // ── Ingestion sondage ─────────────────────────────────────────────────────
  availableSurveys: SurveyItem[] = [];
  loadingSurveys = false;
  importingSurvey = false;

  soldCount = 0;
  notSoldCount = 0;
  dueAmount = 0;
  soldByChannelText = '';
  chequeAmountsByValue: Array<{ amount: number; count: number }> = [];
  cashAmount = 0;
  cbAccumulatedAmount = 0;

  private session = { date: '', season: '' };
  private subs: Subscription[] = [];
  private surveyLoadPromise: Promise<void> | null = null;
  private checkoutModal: NgbModalRef | null = null;
  private closureModal: NgbModalRef | null = null;
  private paymentsConfirmationModal: NgbModalRef | null = null;
  private reopenModal: NgbModalRef | null = null;

  constructor(
    private productService: ProductService,
    private ticketingService: TicketingService,
    private bookService: BookService,
    private toastService: ToastService,
    private systemDataService: SystemDataService,
    private stripeTerminal: StripeTerminalService,
    private shopInit: ShopInitializationService,
    private cardPaymentOrchestrator: CardPaymentOrchestratorService,
    private surveyResults: SurveyResultsService,
    private sondageService: SondageService,
    private modalService: NgbModal,
  ) {}

  ngOnInit(): void {
    const today = new Date();
    this.session = {
      date: today.toISOString().split('T')[0],
      season: this.systemDataService.get_season(today),
    };
    this.surveyLoadPromise = this.loadAvailableSurveys();

    this.subs.push(
      this.productService.listProducts(true).subscribe({
        next: (products) => {
          this.eventProducts = products
            .filter((p) => !!p.batchEnabled && !!p.active)
            .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'fr'));
          const current = this.eventProducts.find((p) => p.id === this.eventProduct?.id);
          const remembered = this.eventProducts.find((p) => p.id === readStoredEventProductId());
          this.eventProduct = current ?? remembered ?? (this.eventProducts.length === 1 ? this.eventProducts[0] : null);
          void this.synchronizeEventReservations();
        },
        error: (error: unknown) => this.toastService.showError(
          'Billetterie',
          error instanceof Error ? error.message : 'Erreur de chargement des produits',
        ),
      }),
    );

    this.subs.push(
      this.systemDataService.get_configuration().subscribe((conf) => {
        this.tpePaymentActive = !!conf.tpe_payment_active;
        if (!this.tpePaymentActive && this.selectedPaymentMode === PaymentMode.CARD) {
          this.selectedPaymentMode = PaymentMode.CASH;
        }
        this.shopInit.initTPE(this.tpePaymentActive).catch(console.error);
      }),
    );

    this.subs.push(this.shopInit.tpeReaderConnected$.subscribe((v) => (this.tpeReaderConnected = v)));
    this.subs.push(this.shopInit.tpeReaderLabel$.subscribe((v) => (this.tpeReaderLabel = v)));
    this.subs.push(this.stripeTerminal.status$.subscribe((s) => (this.tpeStatus = s)));
    this.subs.push(this.shopInit.tpeScanning$.subscribe((v) => (this.tpeReaderScanning = v)));

  }

  get eventTitle(): string {
    return this.eventProduct?.name?.trim() ?? '';
  }

  onEventProductSelected(product: Product | null): void {
    if (this.checkoutOpen || this.selectionLocked) return;
    this.paymentsEnabled = false;
    this.closureLoaded = false;
    this.eventClosure = null;
    this.closureReports = [];
    this.eventProduct = product;
    storeEventProductId(product?.id ?? '');
    void this.synchronizeEventReservations();
  }

  ngOnDestroy(): void {
    this.checkoutModal?.close();
    this.closureModal?.close();
    this.paymentsConfirmationModal?.close();
    this.reopenModal?.close();
    this.cardPaymentOrchestrator.cancelRemotePayment();
    this.subs.forEach((s) => s.unsubscribe());
  }

  get isNativeAndroid(): boolean {
    return this.stripeTerminal.isNativeAndroid;
  }

  get tpeRemoteMode(): boolean {
    return this.cardPaymentOrchestrator.isRemoteMode;
  }

  get tpeStatusLabel(): string {
    if (this.tpeReaderConnected && (this.tpeStatus === 'idle' || this.tpeStatus === 'disconnected')) return 'Connecté';
    const labels: Record<TerminalStatus, string> = {
      idle: 'Déconnecté',
      connecting: 'Connexion…',
      connected: 'Connecté',
      collecting: 'Lecture carte…',
      success: 'Accepté',
      error: 'Erreur',
      disconnected: 'Déconnecté',
    };
    return labels[this.tpeStatus] ?? this.tpeStatus;
  }

  get tpeStatusClass(): string {
    if (this.tpeReaderConnected) return 'text-success';
    if (this.tpeStatus === 'error') return 'text-danger';
    return 'text-secondary';
  }

  get filteredReservations(): ReservationView[] {
    return [...this.reservations, ...(this.showOnlyUnpaid ? [] : this.soldReservations)]
      .sort((a, b) => a.memberName.localeCompare(b.memberName, 'fr', { sensitivity: 'base' }));
  }

  paidChannelLabel(channel: string | null | undefined): string {
    return paidChannelLabel(channel);
  }

  get selectedReservations(): ReservationView[] {
    return this.reservations.filter((row) => row.selected);
  }

  get checkoutOpen(): boolean {
    return this.checkoutModal !== null;
  }

  togglePayments(template: TemplateRef<unknown>): void {
    if (!this.eventProduct || !this.closureLoaded || this.eventClosure || this.selectionLocked || this.checkoutOpen) return;
    if (this.paymentsEnabled) {
      this.paymentsEnabled = false;
      return;
    }
    const modal = this.modalService.open(template, { centered: true, ariaLabelledBy: 'payments-confirmation-title' });
    this.paymentsConfirmationModal = modal;
    this.subs.push(modal.hidden.subscribe(() => {
      if (this.paymentsConfirmationModal === modal) this.paymentsConfirmationModal = null;
    }));
  }

  confirmPayments(): void {
    if (!this.paymentsConfirmationModal || !this.eventProduct || !this.closureLoaded || this.eventClosure) return;
    this.paymentsEnabled = true;
    this.paymentsConfirmationModal.close();
  }

  get canOpenCheckout(): boolean {
    return this.paymentsEnabled && this.closureLoaded && !this.eventClosure && !!this.eventTitle.trim() && this.selectedCount > 0
      && !this.selectionLocked && !this.loadingSurveys && !this.checkoutOpen;
  }

  openCheckout(template: TemplateRef<unknown>): void {
    if (!this.canOpenCheckout) return;
    const modal = this.modalService.open(template, {
      centered: true,
      scrollable: true,
      ariaLabelledBy: 'checkout-title',
      beforeDismiss: () => !this.saleSubmitInProgress && !this.tpePaymentInProgress,
    });
    this.checkoutModal = modal;
    this.subs.push(modal.hidden.subscribe(() => {
      if (this.checkoutModal === modal) this.checkoutModal = null;
    }));
  }

  get selectionLocked(): boolean {
    return this.saleSubmitInProgress || this.tpePaymentInProgress || this.accountingInProgress || this.importingSurvey
      || this.closureModal !== null || this.paymentsConfirmationModal !== null || this.reopenModal !== null;
  }

  get selectedCount(): number {
    return this.reservations.filter((row) => row.selected).length;
  }

  get selectedTotal(): number {
    return Math.round(
      this.reservations
        .filter((row) => row.selected)
        .reduce((sum, row) => sum + row.price, 0) * 100,
    ) / 100;
  }

  get canValidateMiniCart(): boolean {
    if (!this.paymentsEnabled || !this.closureLoaded || this.eventClosure) return false;
    if (this.selectionLocked) return false;
    if (!this.eventTitle.trim()) return false;
    if (this.selectedCount === 0) return false;
    if (!this.eventProduct) return false;
    if (this.selectedPaymentMode !== PaymentMode.CARD) return true;
    return this.tpePaymentActive && this.tpeReaderConnected;
  }

  get canWriteAccountingEntry(): boolean {
    return this.closureLoaded && !this.eventClosure && !this.selectionLocked && !this.checkoutOpen
      && !!this.eventTitle.trim()
      && this.soldReservations.some((row) => !row.accountedAt);
  }

  get activePayments(): TicketingPayment[] {
    return this.payments.filter((payment) => payment.status !== 'cancelled');
  }

  get filteredPayments(): TicketingPayment[] {
    const term = this._normalize(this.paymentFilter);
    return this.activePayments
      .filter((payment) => !term || this._normalize(this.getPaymentLinkedNames(payment)).includes(term))
      .sort((a, b) => (b.createdAt ?? b.date).localeCompare(a.createdAt ?? a.date));
  }

  selectPaymentMode(mode: PaymentMode): void {
    if (this.saleSubmitInProgress || this.tpePaymentInProgress || this.accountingInProgress) return;
    if (this.eventClosure && (mode === PaymentMode.CASH || mode === PaymentMode.CHEQUE)) return;
    if (mode === PaymentMode.CARD && !this.tpePaymentActive) return;
    this.selectedPaymentMode = mode;
  }

  toggleReservationSelection(id: string): void {
    if (this.selectionLocked || this.eventClosure || !this.closureLoaded) return;
    const row = this.reservations.find((r) => r.id === id);
    if (!row) return;
    row.selected = !row.selected;
  }

  clearSelection(): void {
    if (this.selectionLocked) return;
    this.reservations.forEach((row) => {
      row.selected = false;
    });
  }

  async scanAndConnect(): Promise<void> {
    await this.shopInit.retryBLEDiscovery();
  }

  async disconnect(): Promise<void> {
    try {
      await this.stripeTerminal.disconnectReader();
      this.shopInit.notifyDisconnected();
    } catch (err: any) {
      this.toastService.showError('TPE', err.message ?? 'Erreur lors de la déconnexion');
    }
  }

  private amountInCents(value: number | null): number | null {
    if (value === null || !Number.isFinite(value) || value < 0
      || !Number.isSafeInteger(Math.round(value * 100))
      || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) return null;
    return Math.round(value * 100);
  }

  get canConfirmClosure(): boolean {
    const cash = this.amountInCents(this.closureCash);
    const cheque = this.amountInCents(this.closureCheque);
    return !this.accountingInProgress && !!this.closureDate
      && cash !== null && cheque !== null
      && ((cash === this.closureExpectedCashCents && cheque === this.closureExpectedChequeCents)
        || !!this.closureComment.trim());
  }

  async openClosure(template: TemplateRef<unknown>): Promise<void> {
    const eventId = this.eventProduct?.id;
    if (!eventId || !this.closureLoaded || this.eventClosure || this.selectionLocked || this.checkoutOpen) return;
    this.accountingInProgress = true;
    try {
      const expected = await this.ticketingService.previewClosure(eventId);
      if (this.eventProduct?.id !== eventId) return;
      this.closureExpectedCashCents = expected.expectedCashCents;
      this.closureExpectedChequeCents = expected.expectedChequeCents;
      this.closureSequence = expected.sequence;
      this.closureCash = null;
      this.closureCheque = null;
      this.closureComment = '';
      this.closureDate = this.session.date;
      const modal = this.modalService.open(template, {
        centered: true, scrollable: true, ariaLabelledBy: 'closure-title',
        beforeDismiss: () => !this.accountingInProgress,
      });
      this.closureModal = modal;
      this.subs.push(modal.hidden.subscribe(() => {
        if (this.closureModal === modal) this.closureModal = null;
      }));
    } catch (error: unknown) {
      this.toastService.showError('Clôture', error instanceof Error ? error.message : 'Préparation de la clôture impossible.');
    } finally {
      this.accountingInProgress = false;
    }
  }

  async confirmClosure(): Promise<void> {
    const cash = this.amountInCents(this.closureCash);
    const cheque = this.amountInCents(this.closureCheque);
    const eventId = this.eventProduct?.id;
    if (!this.closureModal || !eventId || !this.canConfirmClosure || cash === null || cheque === null) return;
    this.accountingInProgress = true;
    try {
      await this.ticketingService.closeEvent({
        eventId, sequence: this.closureSequence,
        expectedCashCents: this.closureExpectedCashCents, expectedChequeCents: this.closureExpectedChequeCents,
        countedCashCents: cash, countedChequeCents: cheque, comment: this.closureComment.trim(), date: this.closureDate,
      });
      await this.refreshFromDb();
      if (!this.eventClosure) throw new Error('Clôture enregistrée mais fiche non rechargée : actualisez la page.');
      this.closureModal.close();
      this.toastService.showSuccess('Clôture', 'Caisse événement clôturée et montants comptabilisés.');
      try {
        await this.bookService.refresh_book_entries();
      } catch (error: unknown) {
        this.toastService.showError('Comptabilité',
          `Clôture enregistrée, mais actualisation comptable impossible : ${error instanceof Error ? error.message : 'rechargez l’application.'}`);
      }
    } catch (error: unknown) {
      this.toastService.showError('Clôture', error instanceof Error ? error.message : 'Clôture impossible.');
    } finally {
      this.accountingInProgress = false;
    }
  }

  openReopenConfirmation(template: TemplateRef<unknown>): void {
    if (!this.eventClosure || !this.closureLoaded || this.selectionLocked || this.checkoutOpen) return;
    const modal = this.modalService.open(template, {
      centered: true, ariaLabelledBy: 'reopen-title',
      beforeDismiss: () => !this.accountingInProgress,
    });
    this.reopenModal = modal;
    this.subs.push(modal.hidden.subscribe(() => {
      if (this.reopenModal === modal) this.reopenModal = null;
    }));
  }

  async confirmReopen(): Promise<void> {
    const eventId = this.eventProduct?.id;
    if (!eventId || !this.eventClosure || !this.reopenModal || this.accountingInProgress) return;
    this.accountingInProgress = true;
    try {
      await this.ticketingService.reopenEvent(eventId, this.closureReports.length);
      await this.refreshFromDb();
      if (!this.closureLoaded || this.eventClosure) throw new Error('Réouverture enregistrée mais état non rechargé : actualisez la page.');
      this.reopenModal.close();
      this.toastService.showSuccess('Clôture', 'Billetterie rouverte pour les encaissements complémentaires.');
    } catch (error: unknown) {
      this.toastService.showError('Clôture', error instanceof Error ? error.message : 'Réouverture impossible.');
    } finally {
      this.accountingInProgress = false;
    }
  }

  async validateMiniCart(): Promise<void> {
    if (!this.canValidateMiniCart) return;

    const selected = this.reservations.filter((row) => row.selected);
    if (selected.length === 0) return;

    this.saleSubmitInProgress = true;

    const persistSale = async () => {
      const total = Math.round(selected.reduce((sum, row) => sum + row.price, 0) * 100) / 100;
      const payment = await this.ticketingService.createPayment({
        season: this.session.season,
        date: this.session.date,
        eventTitle: this.eventTitle,
        productId: this.eventProduct!.id,
        paymentMode: this._toTicketingMode(this.selectedPaymentMode),
        totalAmount: total,
        reservationCount: selected.length,
      });

      await this.ticketingService.markReservationsSold({
        reservationIds: selected.map((row) => row.id),
        paymentId: payment.id,
        paymentMode: this._toTicketingMode(this.selectedPaymentMode),
        paidByReservationId: Object.fromEntries(
          selected.map((row) => [
            row.id,
            {
              amount: row.price,
              account: row.product?.account ?? '',
              productId: row.product?.id ?? '',
            },
          ]),
        ),
      });
      this.checkoutModal?.close();
    };

    if (this.selectedPaymentMode === PaymentMode.CASH || this.selectedPaymentMode === PaymentMode.CHEQUE) {
      try {
        await persistSale();
        this.toastService.showSuccess('Billetterie', `${selected.length} réservation(s) encaissée(s)`);
        await this.refreshFromDb();
      } catch (err: any) {
        this.toastService.showError('Billetterie', err?.message ?? 'Erreur de persistance ticketing');
      } finally {
        this.saleSubmitInProgress = false;
      }
      return;
    }

    if (!this.tpePaymentActive || !this.tpeReaderConnected || this.tpePaymentInProgress) {
      this.saleSubmitInProgress = false;
      return;
    }

    this.tpePaymentInProgress = true;

    const total = Math.round(selected.reduce((sum, row) => sum + row.price, 0) * 100) / 100;
    const paymentParams = {
      amountCents: Math.round(total * 100),
      memberName: 'Ticketing',
      season: this.session.season,
      date: this.session.date,
      origin: 'ticketing' as const,
    };

    const onSuccess = async () => {
      await persistSale();
      this.toastService.showSuccess('Paiement CB', `${selected.length} réservation(s) encaissée(s)`);
      await this.refreshFromDb();
    };

    if (this.tpeRemoteMode) {
      this.cardPaymentOrchestrator.payByCard(paymentParams, {
        onSuccess: async () => {
          this.tpePaymentInProgress = false;
          try {
            await onSuccess();
          } catch (err: any) {
            this.toastService.showError('Paiement CB', err?.message ?? 'Paiement validé mais persistance en erreur');
          } finally {
            this.saleSubmitInProgress = false;
          }
        },
        onFailed: (msg) => {
          this.tpePaymentInProgress = false;
          this.saleSubmitInProgress = false;
          this.toastService.showError('Paiement CB', msg);
        },
        onCancelled: () => {
          this.tpePaymentInProgress = false;
          this.saleSubmitInProgress = false;
          this.toastService.showWarning('Paiement CB', 'Paiement annulé');
        },
        onTimeout: () => {
          this.tpePaymentInProgress = false;
          this.saleSubmitInProgress = false;
          this.toastService.showWarning('TPE', 'TPE ne répond pas — paiement annulé');
        },
        onError: () => {
          this.tpePaymentInProgress = false;
          this.saleSubmitInProgress = false;
          this.toastService.showError('TPE', 'Connexion AppSync perdue');
        },
      }).catch((err) => {
        this.toastService.showError('Paiement CB', err.message || 'Erreur PaymentRequest');
        this.tpePaymentInProgress = false;
        this.saleSubmitInProgress = false;
      });
      return;
    }

    try {
      await this.cardPaymentOrchestrator.payByCard(paymentParams, {
        onSuccess,
        onFailed: (msg) => this.toastService.showError('Paiement CB', msg),
        onCancelled: () => this.toastService.showWarning('Paiement CB', 'Paiement annulé'),
        onTimeout: () => this.toastService.showWarning('TPE', 'TPE ne répond pas — paiement annulé'),
        onError: () => this.toastService.showError('TPE', 'Connexion AppSync perdue'),
      });
    } catch (err: any) {
      this.toastService.showError('Paiement CB', err.message ?? 'Erreur TPE');
      this.stripeTerminal.resetStatus();
    } finally {
      this.tpePaymentInProgress = false;
      this.saleSubmitInProgress = false;
    }
  }

  async writeAccountingEntry(): Promise<void> {
    if (!this.canWriteAccountingEntry) return;

    const pending = this.soldReservations.filter((row) => !row.accountedAt);
    if (pending.length === 0) return;

    this.accountingInProgress = true;

    try {
      const bookEntryIdByReservationId: Record<string, string> = {};
      for (const mode of [PaymentMode.CASH, PaymentMode.CHEQUE, PaymentMode.CARD]) {
        const modeKey = mode === PaymentMode.CASH ? 'cash' : mode === PaymentMode.CHEQUE ? 'cheque' : 'card';
        const rows = pending.filter((row) => row.paymentMode === modeKey);
        const bookEntryId = await this._writeModeAccounting(mode, rows);
        if (bookEntryId) rows.forEach((row) => { bookEntryIdByReservationId[row.id] = bookEntryId; });
      }

      await this.ticketingService.markAccounted({
        reservationIds: pending.map((row) => row.id),
        paymentIds: [...new Set(pending.map((row) => row.paymentId).filter((id): id is string => !!id))],
        bookEntryIdByReservationId,
      });

      this.toastService.showSuccess('Comptabilité', `${pending.length} réservation(s) intégrée(s) en compta`);
      await this.refreshFromDb();
    } catch (err: any) {
      this.toastService.showError('Comptabilité', err?.message ?? 'Erreur lors de l\'écriture comptable');
    } finally {
      this.accountingInProgress = false;
    }
  }

  exportBilletterieCsv(): void {
    const rows = billetterieCsvRows(this.soldReservations);

    const csv = [BILLETTERIE_CSV_HEADERS, ...rows].map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(';')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `billetterie-${this._slug(this.eventTitle) || this.session.date}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async refreshFromDb(): Promise<void> {
    const eventId = this.eventProduct?.id;
    try {
      if (!eventId) {
        this.reservations = [];
        this.soldReservations = [];
        this.payments = [];
        this.eventClosure = null;
        this.closureReports = [];
        this.closureLoaded = false;
        this._refreshSummary();
        return;
      }

      const [allReservations, payments] = await Promise.all([
        this.ticketingService.listEventReservations(eventId),
        this.ticketingService.listEventPayments(eventId),
      ]);
      if (this.eventProduct?.id !== eventId) return;
      let closure: TicketingClosure | null = null;
      let reports: TicketingClosure[] = [];
      try {
        const state = await this.ticketingService.getEventClosureState(eventId);
        closure = state.closure;
        reports = state.reports;
        if (this.eventProduct?.id !== eventId) return;
        this.closureLoaded = true;
      } catch (error: unknown) {
        if (this.eventProduct?.id !== eventId) return;
        this.closureLoaded = false;
        this.toastService.showError('Billetterie', error instanceof Error ? error.message : 'État de clôture indisponible.');
      }
      this.eventClosure = closure;
      this.closureReports = reports;
      if (closure) this.paymentsEnabled = false;
      const closedReservationDates = new Map(reports.flatMap(report =>
        report.reconciliation.modes.flatMap(mode => mode.reservationIds.map(id => [id, report.createdAt] as const))));
      const closedPaymentDates = new Map(reports.flatMap(report =>
        report.reconciliation.modes.flatMap(mode => mode.paymentIds.map(id => [id, report.createdAt] as const))));
      const active = allReservations.filter((row) => row.reservationStatus !== 'cancelled')
        .map(row => closedReservationDates.has(row.id) ? { ...row, accountedAt: closedReservationDates.get(row.id)! } : row);
      this.reservations = active
        .filter((row) => row.reservationStatus !== 'sold')
        .map((row) => ({ ...row, selected: false, ...this._priceForReservation(row) }));

      this.soldReservations = active
        .filter((row) => row.reservationStatus === 'sold')
        .map((row) => ({ ...row, selected: false, ...this._priceForReservation(row) }));

      this.payments = payments.map(payment => closedPaymentDates.has(payment.id)
        ? { ...payment, accountedAt: closedPaymentDates.get(payment.id)! } : payment);

      this._refreshSummary();
    } catch (err: any) {
      if (this.eventProduct?.id !== eventId) return;
      this.closureLoaded = false;
      this.toastService.showError('Billetterie', err?.message ?? 'Erreur de chargement ticketing');
    }
  }

  get linkedSurveyText(): string {
    if (!this.eventProduct) return 'Choisissez un événement';
    const linkedSurveys = this.availableSurveys.filter((survey) => survey.productTag === this.eventProduct?.id);
    if (linkedSurveys.length === 0) return 'Aucun sondage rattaché';
    if (linkedSurveys.length === 1) return `Sondage : ${linkedSurveys[0].title}`;
    return `${linkedSurveys.length} sondages rattachés`;
  }

  async loadAvailableSurveys(): Promise<void> {
    this.loadingSurveys = true;
    try {
      this.availableSurveys = await this.sondageService.listSurveys();
    } catch (err: any) {
      this.toastService.showError('Billetterie', err?.message ?? 'Erreur de chargement des sondages');
    } finally {
      this.loadingSurveys = false;
    }
  }

  async synchronizeEventReservations(showFeedback = false): Promise<void> {
    const product = this.eventProduct;
    if (!product) {
      await this.refreshFromDb();
      return;
    }

    if (showFeedback) {
      await this.loadAvailableSurveys();
    } else if (this.surveyLoadPromise) {
      await this.surveyLoadPromise;
    }
    if (this.eventProduct?.id !== product.id) return;

    try {
      const closure = await this.ticketingService.getEventClosure(product.id);
      if (this.eventProduct?.id !== product.id) return;
      if (closure) {
        await this.refreshFromDb();
        return;
      }
    } catch (error: unknown) {
      if (this.eventProduct?.id !== product.id) return;
      this.closureLoaded = false;
      this.toastService.showError('Billetterie', error instanceof Error ? error.message : 'État de clôture indisponible.');
      return;
    }

    const linkedSurveys = this.availableSurveys.filter((survey) => survey.productTag === product.id);
    if (linkedSurveys.length === 0) {
      await this.refreshFromDb();
      if (showFeedback) {
        this.toastService.showWarning(
          'Billetterie',
          'Aucun sondage n’est rattaché à cet événement. Les réservations enregistrées ont été rechargées.',
        );
      }
      return;
    }

    this.importingSurvey = true;
    try {
      const surveyRows = await Promise.all(
        linkedSurveys.map((survey) => this.surveyResults.getReservationsFromSurvey(survey.id)),
      );
      const rowsByKey = new Map(
        surveyRows.flat().map((row) => [
          row.memberId ? `member:${row.memberId}` : `name:${this._normalize(row.memberName)}`,
          row,
        ]),
      );
      const rows = [...rowsByKey.values()];
      if (rows.length === 0) {
        await this.refreshFromDb();
        if (showFeedback) {
          this.toastService.showWarning('Billetterie', 'Aucune réponse payable dans le ou les sondages rattachés.');
        }
        return;
      }

      const result = await this.ticketingService.importReservations(rows, {
        productId: product.id,
        date: this.session.date,
        season: this.session.season,
        eventTitle: product.name?.trim() ?? '',
        source: `survey:${linkedSurveys.map((survey) => survey.id).join(',')}`,
      });

      await this.refreshFromDb();
      if (showFeedback) {
        this.toastService.showSuccess(
          'Billetterie',
          `${result.created} créée(s), ${result.updated} mise(s) à jour`,
        );
      }
    } catch (err: any) {
      this.toastService.showError('Billetterie', err?.message ?? 'Erreur de synchronisation des sondages');
    } finally {
      this.importingSurvey = false;
    }
  }

  canCancelPayment(payment: TicketingPayment): boolean {
    return this.closureLoaded && !this.eventClosure
      && payment.status !== 'cancelled' && !payment.accountedAt && !this.saleSubmitInProgress && !this.accountingInProgress;
  }

  getPaymentLinkedNames(payment: TicketingPayment): string {
    const linkedNames = this.soldReservations
      .filter((row) => row.paymentId === payment.id)
      .map((row) => row.memberName);

    if (linkedNames.length === 0) {
      return payment.status === 'cancelled'
        ? 'réservations relibérées'
        : 'noms indisponibles';
    }

    return linkedNames.join(', ');
  }

  getPaymentModeLabel(mode: string | null | undefined): string {
    return paymentModeLabel(mode);
  }

  async cancelPayment(payment: TicketingPayment): Promise<void> {
    if (!this.canCancelPayment(payment)) return;
    if (!confirm(`Annuler le paiement de ${payment.totalAmount?.toFixed(2) ?? '0.00'} € ?`)) return;

    try {
      await this.ticketingService.cancelPayment(payment);
      this.toastService.showSuccess('Billetterie', 'Paiement annulé, réservations relibérées.');
      await this.refreshFromDb();
    } catch (err: any) {
      this.toastService.showError('Billetterie', err?.message ?? 'Erreur lors de l\'annulation du paiement');
    }
  }

  private async _writeModeAccounting(mode: PaymentMode, reservations: ReservationView[]): Promise<string | null> {
    if (reservations.length === 0) return null;

    const valuesByAccount: Record<string, number> = {};
    reservations.forEach((row) => {
      const key = row.paidAccount?.trim() || row.product?.account || '';
      const amount = Math.round((row.paidAmount ?? row.price ?? 0) * 100) / 100;
      if (!key || amount <= 0) return;
      valuesByAccount[key] = Math.round(((valuesByAccount[key] ?? 0) + amount) * 100) / 100;
    });

    if (Object.keys(valuesByAccount).length === 0) return null;

    const transactionId = this._transactionIdForMode(mode);
    const financialAccount = this._getCollecteFinancialAccount(transactionId);
    const total = Math.round(Object.values(valuesByAccount).reduce((sum, amount) => sum + amount, 0) * 100) / 100;

    const entry: BookEntry = {
      id: '',
      season: this.session.season,
      date: this.session.date,
      tag: this.eventTitle,
      amounts: { [financialAccount]: total },
      operations: [{ label: `${reservations.length} encaissements billetterie`, values: valuesByAccount }],
      transaction_id: transactionId,
    };

    const created = await this.bookService.create_book_entry(entry);
    return created?.id ?? null;
  }

  private _refreshSummary(): void {
    this.soldCount = this.soldReservations.length;
    this.notSoldCount = this.reservations.length;
    this.dueAmount = Math.round(this.reservations.reduce((sum, row) => sum + row.price, 0) * 100) / 100;

    const byChannel = new Map<string, number>();
    this.soldReservations.forEach((row) => {
      const label = paidChannelLabel(row.paidChannel);
      byChannel.set(label, (byChannel.get(label) ?? 0) + 1);
    });
    this.soldByChannelText = [...byChannel.entries()].map(([label, count]) => `${label} ${count}`).join(', ');

    this.cashAmount = Math.round(
      this.activePayments
        .filter((payment) => payment.paymentMode === 'cash')
        .reduce((sum, payment) => sum + (payment.totalAmount ?? 0), 0) * 100,
    ) / 100;

    this.cbAccumulatedAmount = Math.round(
      this.activePayments
        .filter((payment) => payment.paymentMode === 'card')
        .reduce((sum, payment) => sum + (payment.totalAmount ?? 0), 0) * 100,
    ) / 100;

    const cheques = new Map<number, number>();
    this.activePayments
      .filter((payment) => payment.paymentMode === 'cheque')
      .forEach((payment) => {
        const amount = Math.round((payment.totalAmount ?? 0) * 100) / 100;
        cheques.set(amount, (cheques.get(amount) ?? 0) + 1);
      });

    this.chequeAmountsByValue = [...cheques.entries()]
      .map(([amount, count]) => ({ amount, count }))
      .sort((a, b) => b.amount - a.amount);
  }

  private _priceForReservation(reservation: TicketingReservation): { price: number; product: Product | null } {
    const product = this.eventProducts.find(candidate => candidate.id === reservation.expectedProductId) ?? this.eventProduct;
    const price = reservation.reservationStatus === 'sold' && reservation.paidAmount != null
      ? reservation.paidAmount
      : !reservation.isMember ? (product?.nonMemberPrice ?? product?.price ?? 0) : (product?.price ?? 0);
    return { price, product };
  }

  private _slug(text: string): string {
    return this._normalize(text).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  private _toTicketingMode(mode: PaymentMode): 'cash' | 'cheque' | 'card' | 'other' {
    if (mode === PaymentMode.CHEQUE) return 'cheque';
    if (mode === PaymentMode.CARD) return 'card';
    return 'cash';
  }

  private _transactionIdForMode(mode: PaymentMode): TRANSACTION_ID {
    if (mode === PaymentMode.CHEQUE) return TRANSACTION_ID.dépôt_collecte_chèques;
    if (mode === PaymentMode.CARD) return TRANSACTION_ID.collecte_par_cb;
    return TRANSACTION_ID.dépôt_collecte_espèces;
  }

  private _getCollecteFinancialAccount(transactionId: TRANSACTION_ID): FINANCIAL_ACCOUNT {
    const mapping = TRANSACTION_DIRECTORY[transactionId]?.financial_accounts_to_charge ?? [];
    const account = mapping.find((key) => this._isFinancialAccount(key));
    if (!account) {
      throw new Error(`Aucun compte financier défini dans TRANSACTION_DIRECTORY pour ${transactionId}`);
    }
    return account;
  }

  private _isFinancialAccount(key: unknown): key is FINANCIAL_ACCOUNT {
    return Object.values(FINANCIAL_ACCOUNT).includes(key as FINANCIAL_ACCOUNT);
  }

  private _normalize(value: string): string {
    return (value ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

}
