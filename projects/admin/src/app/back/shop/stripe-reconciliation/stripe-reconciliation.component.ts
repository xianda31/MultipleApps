import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { DBhandler } from '../../../common/services/graphQL.service';
import { BookService } from '../../services/book.service';
import { MembersService } from '../../../common/services/members.service';
import { ToastService } from '../../../common/services/toast.service';
import { SystemDataService } from '../../../common/services/system-data.service';
import { StripeService } from '../../../front/services/stripe.service';
import { Member } from '../../../common/interfaces/member.interface';
import { BookEntry, TRANSACTION_ID, FINANCIAL_ACCOUNT, CUSTOMER_ACCOUNT } from '../../../common/interfaces/accounting.interface';
import { environment } from '../../../../environments/environment';
import { StripeReconciliationHealthService } from '../services/stripe-reconciliation-health.service';

interface PayoutLine {
  bookEntry: BookEntry | null;     // null pour les transactions abandonnées sans BookEntry
  stripeTransaction: any | null;   // StripeTransaction enrichie
  buyerName: string;
  cartSummary: string;
  stripeTag: string | null;
  grossCents: number;              // = bookEntry.amounts[stripe_in] * 100
  feesCents: number;               // depuis StripeTransaction.amountFeesCents ou payout lookup
  get netCents(): number;
  selected: boolean;
}

const CUSTOMER_ACCOUNT_LABELS: Partial<Record<CUSTOMER_ACCOUNT, string>> = {
  [CUSTOMER_ACCOUNT.DEBT_debit]: 'achat à crédit',
  [CUSTOMER_ACCOUNT.DEBT_credit]: 'créance remboursée',
  [CUSTOMER_ACCOUNT.ASSET_debit]: 'avoir utilisé',
  [CUSTOMER_ACCOUNT.ASSET_credit]: 'avoir attribué',
};

export function paymentCartSummary(bookEntry: BookEntry, source?: string | null): string {
  const channel = source === 'terminal' ? 'TPE' : 'ligne';
  const accounts = [...new Set(
    bookEntry.operations.flatMap(operation => Object.keys(operation.values))
  )].map(account => CUSTOMER_ACCOUNT_LABELS[account as CUSTOMER_ACCOUNT] || account);
  const beneficiaryCount = new Set(
    bookEntry.operations.map(operation => operation.member).filter(Boolean)
  ).size;
  const details = accounts.join(', ');
  const summary = beneficiaryCount > 1 ? `${details} · ${beneficiaryCount} bénéficiaires` : details;
  return `${channel}${summary ? ` — ${summary}` : ''}`;
}

export function canReconcilePayoutStatus(status: string): boolean {
  return status === 'paid';
}

interface StripePayout {
  id: string;
  amountCents: number;
  status: string;
  arrivalDate: string;
  description: string | null;
  automatic: boolean;
}

export interface StripeRefundItem {
  refundId: string | null;
  chargeId: string | null;
  stripeTag: string | null;
  bookEntryId: string | null;
  amountCents: number;  // négatif = remboursement sortant du payout
  feesCents: number;
  netCents: number;
  reason: string | null;
}

interface StripeChargeItem {
  chargeId: string | null;
  stripeTag: string | null;
  bookEntryId: string | null;
  grossCents: number;
}

export function refundsForCharge(charge: StripeChargeItem, refunds: StripeRefundItem[]): StripeRefundItem[] {
  return refunds.filter(refund => {
    if (charge.chargeId && refund.chargeId) return charge.chargeId === refund.chargeId;
    if (charge.bookEntryId && refund.bookEntryId) return charge.bookEntryId === refund.bookEntryId;
    return !!charge.stripeTag && charge.stripeTag === refund.stripeTag;
  });
}

interface MissingBookEntryProposal {
  chargeId: string;
  stripeTag: string;
  grossCents: number;
  date: string;
}

interface WebhookHealth {
  windowDays: number;
  totalEvents: number;
  pendingEvents: number;
  deliveredEvents: number;
  stripeEnvironment?: 'test' | 'live';
  status: 'ok' | 'warning';
  events: { id: string; type: string; created: string; pendingWebhooks: number; status: string }[];
  paymentSummary?: {
    succeeded: number;
    canceled: number;
    incomplete: number;
    refunded: number;
  };
  paymentAttempts?: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    refunded: boolean;
    created: string;
    updatedAt: string;
    buyerName: string | null;
    customerEmail: string | null;
  }[];
}

@Component({
  selector: 'app-stripe-reconciliation',
  standalone: true,
  imports: [CommonModule, FormsModule, NgbTooltipModule],
  templateUrl: './stripe-reconciliation.component.html',
  styleUrl: './stripe-reconciliation.component.scss',
})
export class StripeReconciliationComponent {
  stripeSource: 'test' | 'live' = 'test';
  readonly portableTraining = environment.portable_training;
  readonly isDevMode = !environment.production && !this.portableTraining;

  lines: PayoutLine[] = [];
  loadingLines = false;

  // Rapprochements déjà effectués (annulation possible)
  reconciledPayouts: { payoutId: string; bookEntries: BookEntry[] }[] = [];
  undoingPayoutId: string | null = null;

  // Paiements orphelins : deposit_ref set mais aucune écriture virement correspondante
  orphanedPayments: BookEntry[] = [];
  fixingOrphans = false;

  // Checkouts abandonnés : BookEntry achat_carte avec stripeTag mais aucune StripeTransaction confirmée
  abandonedCheckouts: BookEntry[] = [];
  staleAbandonedCheckouts: BookEntry[] = [];
  untrackedCheckouts: BookEntry[] = [];
  deletingAbandonedId: string | null = null;

  // Liste des payouts Stripe
  availablePayouts: StripePayout[] = [];
  loadingPayouts = false;
  payoutsError: string | null = null;
  private reconciledPayoutIds = new Set<string>();
  private diagnosticStripeTransactions: any[] = [];

  // Santé webhook Stripe
  webhookHealth: WebhookHealth | null = null;
  loadingWebhookHealth = false;
  webhookHealthError: string | null = null;

  get filteredPayouts(): StripePayout[] {
    return this.availablePayouts.filter(p => !this.reconciledPayoutIds.has(p.id));
  }

  get paidPayouts(): StripePayout[] {
    return this.filteredPayouts.filter(payout => canReconcilePayoutStatus(payout.status));
  }

  get otherPayouts(): StripePayout[] {
    return this.filteredPayouts.filter(payout => !canReconcilePayoutStatus(payout.status));
  }

  get isProductionReadOnlyMode(): boolean {
    return this.isDevMode && this.stripeSource === 'live';
  }

  get effectiveStripeSource(): 'test' | 'live' {
    if (this.portableTraining) return 'test';
    return this.isDevMode ? this.stripeSource : 'live';
  }

  // Formulaire payout
  payoutId = '';
  payoutDate = new Date().toISOString().slice(0, 10);
  netBancaire: number | null = null;   // montant net viré en banque
  lookingUp = false;
  processingPayout = false;
  isManualPayout = false;
  manualEntryMode = false;

  get selectedPayout(): StripePayout | null {
    if (this.manualEntryMode) return null;
    return this.availablePayouts.find(payout => payout.id === this.payoutId) || null;
  }

  // Données de cohérence issues du lookup automatique
  expectedGrossCents = 0;    // brut total attendu (depuis Stripe, payout auto uniquement)
  expectedChargeCount = 0;   // nombre de charges attendues
  missingBookEntryProposals: MissingBookEntryProposal[] = [];
  stripeRefunds: StripeRefundItem[] = [];

  // Computed
  get selectedLines(): PayoutLine[] { return this.lines.filter(l => l.selected); }
  get selectedGrossCents(): number { return this.selectedLines.reduce((s, l) => s + l.grossCents, 0); }
  get totalRefundsAbsCents(): number {
    return this.stripeRefunds.reduce((sum, r) => sum + Math.max(0, -r.amountCents), 0);
  }
  get selectedGrossAfterRefundsCents(): number {
    return Math.max(0, this.selectedGrossCents - this.totalRefundsAbsCents);
  }
  get selectedFeesCents(): number { return this.selectedLines.reduce((s, l) => s + l.feesCents, 0); }
  get selectedNetCents(): number { return this.selectedGrossCents - this.selectedFeesCents; }
  get allSelected(): boolean { return this.lines.length > 0 && this.lines.every(l => l.selected); }

  // Cohérence de la sélection
  get impliedFeesCents(): number {
    return this.netBancaire !== null ? this.selectedGrossAfterRefundsCents - Math.round(this.netBancaire * 100) : 0;
  }
  get selectionCoherent(): boolean {
    if (this.selectedLines.length === 0 || !this.netBancaire) return false;
    if (this.impliedFeesCents < 0) return false;
    if (!this.isManualPayout && this.expectedGrossCents > 0) {
      // Auto: le brut sélectionné doit correspondre exactement
      return this.selectedGrossCents === this.expectedGrossCents;
    }
    // Manuel: frais implicites < 10% du brut
    if (this.selectedGrossAfterRefundsCents <= 0) return false;
    return this.impliedFeesCents >= 0 && this.impliedFeesCents / this.selectedGrossAfterRefundsCents < 0.10;
  }
  get coherenceWarning(): string | null {
    if (this.selectedLines.length === 0 || !this.netBancaire) return null;
    if (!this.isManualPayout && this.expectedGrossCents > 0) {
      if (this.selectedGrossCents !== this.expectedGrossCents) {
        const diff = this.selectedGrossCents - this.expectedGrossCents;
        return `Brut sélectionné (${this.formatAmount(this.selectedGrossCents)}) ≠ brut Stripe attendu (${this.formatAmount(this.expectedGrossCents)}) — écart : ${diff > 0 ? '+' : ''}${this.formatAmount(diff)}`;
      }
    } else if (this.isManualPayout && this.impliedFeesCents > 0) {
      const rate = this.selectedGrossAfterRefundsCents > 0
        ? this.impliedFeesCents / this.selectedGrossAfterRefundsCents
        : 1;
      if (rate >= 0.10) {
        return `Frais implicites inhabituellement élevés (${(rate * 100).toFixed(1)}% du brut) — vérifiez la sélection.`;
      }
    }
    return null;
  }

  private members: Member[] = [];
  private CB_fees_account: string = '';

  constructor(
    private dbHandler: DBhandler,
    private bookService: BookService,
    private membersService: MembersService,
    private toastService: ToastService,
    private systemDataService: SystemDataService,
    private stripeService: StripeService,
    private stripeReconciliationHealth: StripeReconciliationHealthService,
  ) {}

  ngOnInit(): void {
    if (!this.isDevMode) {
      this.stripeSource = 'test';
    }
    this.loadWebhookHealth();
    this.loadStripePayouts();
    this.systemDataService.get_configuration().subscribe(conf => {
      this.CB_fees_account = conf.CB_fees_account || '';
      if (!this.CB_fees_account) {
        this.toastService.showError('Configuration', 'Compte frais CB non configuré — configurez-le dans les paramètres système');
      }
    });
    this.bookService.list_book_entries().subscribe(() => {
      this.membersService.listMembers().subscribe((members) => {
        this.members = members;
        if (!this.processingPayout) {
          void this.loadLines();
        }
      });
    });
  }

  async loadWebhookHealth(): Promise<void> {
    this.loadingWebhookHealth = true;
    this.webhookHealthError = null;
    try {
      this.webhookHealth = await this.stripeService.getWebhookHealth(this.effectiveStripeSource);
    } catch (error: any) {
      this.webhookHealthError = error?.message || 'Impossible de charger la santé webhook';
    } finally {
      this.loadingWebhookHealth = false;
    }
  }


  async loadStripePayouts(): Promise<void> {
    this.loadingPayouts = true;
    this.payoutsError = null;
    try {
      this.availablePayouts = await this.stripeService.listPayouts(this.effectiveStripeSource);
    } catch (error: any) {
      this.payoutsError = error?.message || 'Impossible de charger les virements Stripe';
    } finally {
      this.loadingPayouts = false;
    }
  }

  async selectPayout(payout: StripePayout): Promise<void> {
    if (!canReconcilePayoutStatus(payout.status)) {
      this.toastService.showWarning('Payout non rapprochable', 'Seul un payout viré peut être comptabilisé en banque.');
      return;
    }
    this.manualEntryMode = false;
    this.payoutId = payout.id;
    this.payoutDate = payout.arrivalDate;
    this.netBancaire = payout.amountCents / 100;
    this.expectedGrossCents = 0;
    this.expectedChargeCount = 0;
    this.missingBookEntryProposals = [];
    this.stripeRefunds = [];
    await this.lookupPayout();
  }

  async onStripeSourceChange(): Promise<void> {
    this.webhookHealth = null;
    this.webhookHealthError = null;
    this.availablePayouts = [];
    this.payoutsError = null;
    this.payoutId = '';
    this.manualEntryMode = false;
    this.netBancaire = null;
    this.expectedGrossCents = 0;
    this.expectedChargeCount = 0;
    this.missingBookEntryProposals = [];
    this.stripeRefunds = [];
    this.lines.forEach(l => l.selected = false);
    await Promise.all([this.loadWebhookHealth(), this.loadStripePayouts()]);
  }

  startManualReconciliation(): void {
    this.manualEntryMode = true;
    this.payoutId = '';
    this.payoutDate = new Date().toISOString().slice(0, 10);
    this.netBancaire = null;
    this.expectedGrossCents = 0;
    this.expectedChargeCount = 0;
    this.missingBookEntryProposals = [];
    this.stripeRefunds = [];
    this.isManualPayout = true;
    this.lines.forEach(line => line.selected = false);
  }

  cancelManualReconciliation(): void {
    this.manualEntryMode = false;
    this.payoutId = '';
    this.netBancaire = null;
    this.isManualPayout = false;
    this.lines.forEach(line => line.selected = false);
  }

  private findMatchingLineForCharge(charge: { bookEntryId?: string | null; stripeTag?: string | null }): PayoutLine | null {
    return this.lines.find(l =>
      l.bookEntry && (
        (!!charge.bookEntryId && l.bookEntry.id === charge.bookEntryId) ||
        (!!charge.stripeTag && l.bookEntry.stripeTag && l.bookEntry.stripeTag === charge.stripeTag)
      )
    ) || null;
  }

  payoutStatusClass(status: string): string {
    if (status === 'paid') return 'text-success';
    if (status === 'pending' || status === 'in_transit') return 'text-warning';
    return 'text-danger';
  }

  payoutStatusLabel(status: string): string {
    if (status === 'paid') return 'Viré';
    if (status === 'in_transit') return 'En transit';
    if (status === 'pending') return 'En attente';
    if (status === 'canceled') return 'Annulé';
    if (status === 'failed') return 'Échoué';
    return status;
  }

  isPayoutBankReconciled(bookEntries: BookEntry[]): boolean {
    return bookEntries.some(entry => !!entry.bank_report);
  }

  isPayoutUndoLocked(bookEntries: BookEntry[]): boolean {
    return !this.isDevMode && this.isPayoutBankReconciled(bookEntries);
  }

  isStaleAbandonedCheckout(bookEntry: BookEntry): boolean {
    return this.staleAbandonedCheckouts.some(candidate => candidate.id === bookEntry.id);
  }

  async copyPayoutId(payoutId: string): Promise<void> {
    await this.copyStripeIdentifier(payoutId, 'Identifiant Stripe');
  }

  async copyStripeTag(stripeTag: string): Promise<void> {
    await this.copyStripeIdentifier(stripeTag, 'Tag Stripe');
  }

  private async copyStripeIdentifier(value: string, title: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.toastService.showSuccess(title, 'Identifiant copié dans le presse-papiers');
    } catch {
      this.toastService.showWarning(title, 'Impossible de copier l’identifiant');
    }
  }

  async loadLines(): Promise<void> {
    this.loadingLines = true;
    try {
      const allBookEntries = this.bookService.get_book_entries();

      // BookEntries virement_stripe_vers_banque avec deposit_ref po_xxx = payouts déjà réconciliés
      const payoutBookEntries = allBookEntries.filter(e =>
        e.transaction_id === TRANSACTION_ID.virement_stripe_vers_banque &&
        e.deposit_ref?.startsWith('po_')
      );
      this.reconciledPayoutIds = new Set(payoutBookEntries.map(e => e.deposit_ref!));

      // Regrouper les bookEntries de virement par payoutId (pour permettre l'annulation)
      const payoutMap = new Map<string, BookEntry[]>();
      for (const e of payoutBookEntries) {
        const pId = e.deposit_ref!;
        if (!payoutMap.has(pId)) payoutMap.set(pId, []);
        payoutMap.get(pId)!.push(e);
      }
      this.reconciledPayouts = [...payoutMap.entries()]
        .map(([payoutId, bookEntries]) => ({ payoutId, bookEntries }))
        .sort((a, b) => b.bookEntries[0].date.localeCompare(a.bookEntries[0].date));

      // Paiements orphelins : deposit_ref set mais aucune écriture virement correspondante
      this.orphanedPayments = allBookEntries.filter(e =>
        e.transaction_id === TRANSACTION_ID.achat_adhérent_par_carte &&
        e.deposit_ref?.startsWith('po_') &&
        !this.reconciledPayoutIds.has(e.deposit_ref)
      );

      const healthSnapshot = await this.stripeReconciliationHealth.refresh();
      const bookEntries = healthSnapshot.candidateBookEntries;
      const abandonedTransactions = healthSnapshot.abandonedTransactions;
      const allStripeTransactions = healthSnapshot.allStripeTransactions;
      this.diagnosticStripeTransactions = allStripeTransactions;

      // Créer les lignes depuis les BookEntries
      const mappedLines = bookEntries.map(be => {
        const st = allStripeTransactions.find(
          (t: any) => t.bookEntryId === be.id || (be.stripeTag && t.stripeTag === be.stripeTag)
        ) || null;

        // Pas de StripeTransaction = checkout abandonné sans retour sur cancel_url
        if (!st) {
          return null;
        }

        const grossCents = Math.round(((be.amounts as any)[FINANCIAL_ACCOUNT.STRIPE_debit] || 0) * 100);

        const member = this.members.find(m =>
          be.operations.some(op => op.member && op.member.includes(m.lastname))
        );
        const buyerName = member
          ? member.lastname + ' ' + member.firstname
          : be.operations.find(op => op.member)?.member || be.tag || '(inconnu)';

        const line: PayoutLine = {
          bookEntry: be,
          stripeTransaction: st,
          buyerName,
          cartSummary: paymentCartSummary(be, st?.source),
          stripeTag: be.stripeTag || st?.stripeTag || null,
          grossCents,
          feesCents: st?.amountFeesCents || 0,
          get netCents() { return this.grossCents - this.feesCents; },
          selected: false,
        };
        return line;
      });

      this.abandonedCheckouts = healthSnapshot.abandonedCheckouts;
      this.staleAbandonedCheckouts = healthSnapshot.staleAbandonedCheckouts;
      this.untrackedCheckouts = healthSnapshot.untrackedCheckouts;
      this.lines = mappedLines.filter((line): line is PayoutLine => line !== null);

      // Ajouter les transactions abandonnées sans BookEntry correspondante
      const abandonedWithoutBookEntry = abandonedTransactions.filter(at =>
        !allBookEntries.find(be => be.id === at.bookEntryId || be.stripeTag === at.stripeTag)
      );

      const abandonedLines = abandonedWithoutBookEntry.map(st => {
        const grossCents = st.amountCents || 0;
        const cartSummary = `Paiement abandonné (${st.source === 'terminal' ? 'par TPE' : 'en ligne'})`;
        const abandonedAtTime = st.abandonedAt ? new Date(st.abandonedAt).toLocaleString('fr-FR') : 'inconnu';

        const line: PayoutLine = {
          bookEntry: null,  // Pas de BookEntry pour les abandons
          stripeTransaction: st,
          buyerName: st.stripeMeta?.memberName || '(inconnu)',
          cartSummary: `${cartSummary} — Abandonné le ${abandonedAtTime}`,
          stripeTag: st.stripeTag || null,
          grossCents,
          feesCents: st?.amountFeesCents || 0,
          get netCents() { return this.grossCents - this.feesCents; },
          selected: false,
        };
        return line;
      });

      this.lines = [...this.lines, ...abandonedLines];
    } catch (error) {
      console.error('Erreur chargement lignes payout:', error);
      this.toastService.showError('Réconciliation', 'Impossible de charger les paiements');
    } finally {
      this.loadingLines = false;
    }
  }

  toggleAll(checked: boolean): void {
    this.lines.forEach(l => l.selected = checked);
  }
 
  /**
   * Approche B : auto-sélection depuis Stripe API
   */
  async lookupPayout(): Promise<void> {
    if (!this.payoutId.trim()) {
      this.toastService.showWarning('Lookup payout', 'Identifiant payout requis (po_...)');
      return;
    }
    this.lookingUp = true;
    this.isManualPayout = false;
    try {
      const result = await this.stripeService.lookupPayout(this.payoutId.trim(), this.effectiveStripeSource);
      this.missingBookEntryProposals = [];
      this.stripeRefunds = [];

      if (result.isManual) {
        this.isManualPayout = true;
        this.expectedGrossCents = 0;
        this.expectedChargeCount = 0;
        // virement automatique Stripe : toutes les lignes en attente font partie du virement
        this.lines.forEach(l => l.selected = true);
        this.toastService.showWarning('Sélection automatique indisponible',
          'Les paiements en attente ont été présélectionnés — vérifiez la sélection et le montant net, puis validez.');
        return;
      }

      // expectedGrossCents sera ajusté après la boucle (charges remboursées exclues)
      this.expectedChargeCount = result.charges.length;

      // Désélectionner tout d'abord
      this.lines.forEach(l => l.selected = false);

      const allBookEntries = this.bookService.get_book_entries();
      const pId = this.payoutId.trim();
      let matched = 0;
      const wrongPayoutTags: string[] = [];
      const missingBookEntryProposals: MissingBookEntryProposal[] = [];

      // Construire un set des stripeTag remboursés pour marquage visuel
      const refundedTags = new Set<string>(
        (result.refunds || []).filter((r: any) => r.stripeTag).map((r: any) => r.stripeTag)
      );

      // stripeTag des remboursements déjà comptabilisés localement (annulation_paiement_carte_adhérent)
      const localRefundedTags = new Set<string>(
        allBookEntries
          .filter(e => e.transaction_id === TRANSACTION_ID.annulation_paiement_carte_adhérent && !!e.stripeTag)
          .map(e => e.stripeTag as string)
      );

      // grossCents à soustraire de expectedGrossCents pour les charges remboursées sans ligne
      const refundedNoLineCharges = new Set<any>();
      const pairedRefunds = new Set<StripeRefundItem>();
      const payoutRefunds: StripeRefundItem[] = result.refunds || [];

      result.charges.forEach((charge: any) => {
        const line = this.findMatchingLineForCharge(charge);
        if (line) {
          line.selected = true;
          line.feesCents = charge.feesCents;
          (line as any).isRefunded = refundedTags.has(charge.stripeTag);
          matched++;
        } else {
          const chargeRefunds = refundsForCharge(charge, payoutRefunds);
          const refundedCents = chargeRefunds.reduce((sum, refund) => sum + Math.max(0, -refund.amountCents), 0);

          // charge exclue des lignes car entièrement remboursée localement → pas une anomalie
          if (refundedCents >= charge.grossCents ||
              (!!charge.stripeTag && (localRefundedTags.has(charge.stripeTag) || refundedTags.has(charge.stripeTag)))) {
            refundedNoLineCharges.add(charge);
            chargeRefunds.forEach(refund => pairedRefunds.add(refund));
            return;
          }

          if (!charge.stripeTag) return;

          const matchingStripeTransaction = this.diagnosticStripeTransactions.find((t: any) =>
            t.bookEntryId === charge.bookEntryId || t.stripeTag === charge.stripeTag
          ) || null;
          const stripeMeta = matchingStripeTransaction?.stripeMeta || {};
          const date = String(stripeMeta.date || this.payoutDate || '');

          missingBookEntryProposals.push({
            chargeId: charge.chargeId,
            stripeTag: charge.stripeTag,
            grossCents: charge.grossCents,
            date,
          });

          // Détecter si cette charge est déjà réconciliée avec un AUTRE payout (deposit_ref incorrect)
          const alreadyReconciled = allBookEntries.find(e =>
            e.stripeTag === charge.stripeTag &&
            e.deposit_ref &&
            e.deposit_ref !== pId
          );
          if (alreadyReconciled) {
            wrongPayoutTags.push(`${charge.stripeTag} → ${alreadyReconciled.deposit_ref}`);
          }
        }
      });

      // Retirer du brut attendu et des remboursements affichés les paires +/- déjà équilibrées localement
      const refundedNoLineGross = result.charges
        .filter((charge: any) => refundedNoLineCharges.has(charge))
        .reduce((s: number, c: any) => s + c.grossCents, 0);

      // Pré-remplir le net bancaire (inclut la déduction des remboursements)
      this.netBancaire = result.totalNetCents / 100;
      this.expectedGrossCents = result.totalGrossCents - refundedNoLineGross;
      this.missingBookEntryProposals = missingBookEntryProposals;
      this.stripeRefunds = payoutRefunds.filter(refund => !pairedRefunds.has(refund));

      this.toastService.showSuccess('Lookup payout',
        `${matched} paiement(s) identifié(s) sur ${result.charges.length} charge(s) Stripe`);

      if (wrongPayoutTags.length > 0) {
        this.toastService.showWarning('Lookup payout',
          `${wrongPayoutTags.length} charge(s) déjà réconciliée(s) avec un autre payout :\n${wrongPayoutTags.join('\n')}\nCorrigez le deposit_ref (remettez-le à null) pour re-réconcilier.`);
      }
    } catch (error: any) {
      this.toastService.showError('Lookup payout', error?.message || 'Erreur Stripe API');
    } finally {
      this.lookingUp = false;
    }
  }

  /**
   * Réinitialise deposit_ref sur les paiements orphelins
   * (deposit_ref set mais aucune écriture virement correspondante en BD)
   */
  async fixOrphans(): Promise<void> {
    if (this.isProductionReadOnlyMode) {
      this.toastService.showWarning('Mode lecture seule', 'La réintégration est désactivée lorsque Stripe production est utilisé en lecture seule.');
      return;
    }
    if (this.orphanedPayments.length === 0) return;
    this.fixingOrphans = true;
    try {
      await Promise.all(
        this.orphanedPayments.map(e => this.bookService.update_book_entry({ ...e, deposit_ref: null as any }))
      );
      this.toastService.showSuccess('Réparation',
        `${this.orphanedPayments.length} paiement(s) orphelin(s) réintégré(s) dans la liste`
      );
      await this.loadLines();
    } catch (error: any) {
      console.error('Erreur fixOrphans:', error);
      this.toastService.showError('Réparation', 'Erreur lors de la réinitialisation');
    } finally {
      this.fixingOrphans = false;
    }
  }

  /**
   * Annule un rapprochement existant :
   * - Supprime toutes les écritures virement_stripe_vers_banque liées au payoutId
   * - Réinitialise payoutId + reconciledAt sur les StripeTransactions correspondantes
   * - Les BookEntries paiement (deposit_ref) sont réinitialisés si présents
   */
  async undoPayout(pId: string): Promise<void> {
    if (this.isProductionReadOnlyMode) {
      this.toastService.showWarning('Mode lecture seule', 'L\'annulation est désactivée lorsque Stripe production est utilisé en lecture seule.');
      return;
    }

    const allBookEntries = this.bookService.get_book_entries();
    const payoutEntries = allBookEntries.filter(e =>
      e.transaction_id === TRANSACTION_ID.virement_stripe_vers_banque &&
      e.deposit_ref === pId
    );
    if (payoutEntries.length === 0) {
      this.toastService.showWarning('Annulation', 'Aucune écriture de rapprochement correspondante n\'a été trouvée.');
      return;
    }
    if (this.isPayoutUndoLocked(payoutEntries)) {
      this.toastService.showWarning(
        'Annulation impossible',
        'Ce rapprochement est déjà pointé dans un relevé bancaire. Utilisez une écriture corrective.'
      );
      return;
    }

    const bankReconciledWarning = this.isPayoutBankReconciled(payoutEntries)
      ? `\n\nATTENTION : cette écriture est pointée. Son annulation est autorisée uniquement dans cet environnement de développement.`
      : '';
    const confirmation = window.prompt(
      `Cette action supprime l'écriture comptable du rapprochement et remet ses paiements en attente.\n\n` +
      `Pour confirmer l'annulation, saisissez exactement : ${pId}${bankReconciledWarning}`
    );
    if (confirmation !== pId) {
      if (confirmation !== null) {
        this.toastService.showWarning('Annulation', 'Confirmation incorrecte : aucune donnée n\'a été modifiée.');
      }
      return;
    }

    this.undoingPayoutId = pId;
    try {
      // 1. Supprimer toutes les écritures virement liées à ce payoutId (peut être > 1 si doublon)
      await Promise.all(payoutEntries.map(e => this.bookService.delete_book_entry(e)));

      // 2. Réinitialiser deposit_ref sur les BookEntries paiement marqués avec ce payoutId
      const paymentEntries = allBookEntries.filter(e =>
        (e.transaction_id === TRANSACTION_ID.achat_adhérent_par_carte ||
          e.transaction_id === TRANSACTION_ID.report_psp) &&
        e.deposit_ref === pId
      );
      await Promise.all(
        paymentEntries.map(e => this.bookService.update_book_entry({ ...e, deposit_ref: null as any }))
      );

      // 3. Réinitialiser payoutId sur les StripeTransactions
      const transactions = await this.dbHandler.listStripeTransactionsByPayoutId(pId);
      await Promise.all(transactions.map((t: any) => this.dbHandler.resetStripeTransactionPayout(t.id)));

      const count = payoutEntries.length;
      this.toastService.showSuccess('Annulation',
        `Rapprochement ${pId} annulé — ${count} écriture(s) supprimée(s), ${transactions.length} transaction(s) réinitialisée(s)`
      );
      await this.loadLines();
    } catch (error: any) {
      console.error('Erreur annulation payout:', error);
      this.toastService.showError('Annulation', 'Erreur lors de l\'annulation du rapprochement');
    } finally {
      this.undoingPayoutId = null;
    }
  }

  /**
   * Approche A+B : créer l'écriture virement + marquer les BookEntries
   */
  async createPayout(): Promise<void> {
    if (this.isProductionReadOnlyMode) {
      this.toastService.showWarning('Mode lecture seule', 'La création d\'écriture est désactivée lorsque Stripe production est utilisé en lecture seule.');
      return;
    }
    if (!this.payoutId.trim()) {
      this.toastService.showWarning('Payout', 'Identifiant payout Stripe requis');
      return;
    }
    if (!this.manualEntryMode && (!this.selectedPayout || !canReconcilePayoutStatus(this.selectedPayout.status))) {
      this.toastService.showWarning('Payout non rapprochable', 'Seul un payout viré peut être comptabilisé en banque.');
      return;
    }
    if (this.selectedLines.length === 0) {
      this.toastService.showWarning('Payout', 'Aucun paiement sélectionné');
      return;
    }
    if (!this.netBancaire || this.netBancaire <= 0) {
      this.toastService.showWarning('Payout', 'Montant net invalide');
      return;
    }
    this.processingPayout = true;
    const reconciledAt = new Date().toISOString();
    const pId = this.payoutId.trim();

    // Capturer les valeurs avant les opérations async (les getters seraient recalculés à 0 après loadLines)
    // IMPORTANT: selectedLines est un getter sur this.lines — create_book_entry émet _book_entries$ ce qui
    // déclenche la subscription ngOnInit → loadLines() → this.lines est reconstruit avec selected=false
    const snapshotLines = [...this.selectedLines];
    const snapshotCount = snapshotLines.length;
    const snapshotGrossAfterRefunds = this.selectedGrossAfterRefundsCents;
    const netCents = Math.round(this.netBancaire * 100);
    const snapshotFees = snapshotGrossAfterRefunds - netCents;
    const snapshotNet = netCents;

    if (snapshotFees < 0) {
      this.processingPayout = false;
      this.toastService.showError(
        'Rapprochement incohérent',
        `Le virement bancaire dépasse le solde Stripe de ${this.formatAmount(-snapshotFees)}.`
      );
      return;
    }

    try {
      // 1. Écriture virement_stripe_vers_banque
      // bank_report reste non renseigné pour laisser le pointage manuel en rapprochement bancaire.
      await this.bookService.create_book_entry({
        id: '',
        season: this.systemDataService.get_season(new Date(this.payoutDate)),
        date: this.payoutDate,
        transaction_id: TRANSACTION_ID.virement_stripe_vers_banque,
        deposit_ref: pId,
        amounts: {
          [FINANCIAL_ACCOUNT.STRIPE_credit]: snapshotGrossAfterRefunds / 100,
          [FINANCIAL_ACCOUNT.BANK_debit]: snapshotNet / 100,
        } as any,
        operations: snapshotFees > 0 ? [{
          label: 'virement organisme CB',
          values: { [this.CB_fees_account]: snapshotFees / 100 },
        }] : [],
      });

      // 2. Mettre à jour deposit_ref sur chaque BookEntry sélectionné
      await Promise.all(
        snapshotLines
          .filter(l => l.bookEntry)
          .map(l =>
            this.bookService.update_book_entry({ ...l.bookEntry!, deposit_ref: pId })
          )
      );

      // 3. Taguer les StripeTransactions avec le payoutId
      await Promise.all(
        snapshotLines
          .filter(l => l.stripeTransaction)
          .map(l => this.dbHandler.updateStripeTransactionPayout(l.stripeTransaction.id, pId, reconciledAt))
      );

      this.toastService.showSuccess('Rapprochement Stripe',
        `Payout rapproché — ${snapshotCount} paiement(s) comptabilisé(s) ` +
        `(brut net de remboursements: ${this.formatAmount(snapshotGrossAfterRefunds)}, ` +
        `frais: ${this.formatAmount(snapshotFees)}, ` +
        `net: ${this.formatAmount(snapshotNet)})`);

      // Reset
      this.payoutId = '';
      this.netBancaire = null;
      this.payoutDate = new Date().toISOString().slice(0, 10);
      this.expectedGrossCents = 0;
      this.expectedChargeCount = 0;
      this.isManualPayout = false;
      this.manualEntryMode = false;
    } catch (error: any) {
      console.error('Erreur création payout:', error);
      this.toastService.showError('Rapprochement Stripe', 'Erreur lors de la comptabilisation du payout');
    } finally {
      try {
        await this.loadLines();
      } finally {
        this.processingPayout = false;
      }
    }
  }

  async deleteAbandonedCheckout(be: BookEntry): Promise<void> {
    if (this.isProductionReadOnlyMode) return;
    if (!this.isStaleAbandonedCheckout(be)) {
      this.toastService.showWarning('Nettoyage', 'Attendez 24 h avant de supprimer un paiement abandonné.');
      return;
    }
    if (!be.stripeSessionId) {
      this.toastService.showError('Nettoyage', 'Référence Stripe absente : aucune suppression autorisée.');
      return;
    }
    this.deletingAbandonedId = be.id;
    try {
      const disposition = await this.stripeService.inspectPaymentDisposition(
        be.stripeSessionId,
        this.effectiveStripeSource,
      );
      if (!disposition.safeToDelete) {
        this.toastService.showWarning(
          'Suppression refusée par Stripe',
          `Statut Stripe actuel : ${disposition.stripeStatus}. L’écriture a été conservée.`
        );
        await this.loadLines();
        return;
      }
      await this.bookService.delete_book_entry(be);
      this.toastService.showSuccess('Nettoyage', `BookEntry abandonné supprimé (${be.stripeTag})`);
      await this.loadLines();
    } catch (error: any) {
      console.error('Erreur suppression checkout abandonné:', error);
      this.toastService.showError('Nettoyage', error?.message || 'Impossible de vérifier ou supprimer le BookEntry');
    } finally {
      this.deletingAbandonedId = null;
    }
  }

  formatAmount(cents: number): string {
    return (cents / 100).toFixed(2) + ' €';
  }

  paymentOperationsTooltip(bookEntry: BookEntry): string {
    return bookEntry.operations
      .map(operation => {
        const values = Object.entries(operation.values)
          .map(([account, value]) => `${account} = ${value}`)
          .join(', ');
        return `${operation.member || operation.label} : ${values}`;
      })
      .join('\n');
  }

  totalRefundsReducer = (sum: number, r: StripeRefundItem) => sum + (-r.amountCents);

  formatDate(iso: string): string {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('fr-FR', {
        day: '2-digit', month: '2-digit', year: 'numeric'
      });
    } catch { return iso; }
  }

  formatDateTime(iso: string): string {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('fr-FR', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch { return iso; }
  }

  paymentIntentStatusLabel(attempt: { status: string; refunded?: boolean }): string {
    if (attempt.refunded) return 'Remboursé';
    const status = attempt.status;
    switch (status) {
      case 'succeeded': return 'Réussi';
      case 'canceled': return 'Annulé';
      case 'requires_action': return 'Incomplet (3DS)';
      case 'requires_payment_method': return 'Échoué / moyen requis';
      case 'processing': return 'En traitement';
      case 'requires_confirmation': return 'À confirmer';
      case 'requires_capture': return 'Non capturé';
      default: return status;
    }
  }

  paymentIntentStatusBadgeClass(attempt: { status: string; refunded?: boolean }): string {
    if (attempt.refunded) return 'bg-primary';
    const status = attempt.status;
    switch (status) {
      case 'succeeded': return 'bg-success';
      case 'canceled': return 'bg-secondary';
      case 'requires_action': return 'bg-info text-dark';
      case 'requires_payment_method': return 'bg-danger';
      case 'processing': return 'bg-warning text-dark';
      case 'requires_confirmation': return 'bg-warning text-dark';
      case 'requires_capture': return 'bg-warning text-dark';
      default: return 'bg-light text-dark';
    }
  }
}
