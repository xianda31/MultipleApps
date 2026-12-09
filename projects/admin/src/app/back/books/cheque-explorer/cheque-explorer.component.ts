import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { combineLatest } from 'rxjs';

import { Bank } from '../../../common/interfaces/system-conf.interface';
import { BookEntry, FINANCIAL_ACCOUNT, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { _CHEQUES_FIRST_IN_CASHBOX } from '../../../common/interfaces/transaction.definition';
import { SystemDataService } from '../../../common/services/system-data.service';
import { ToastService } from '../../../common/services/toast.service';
import { BackNavigationService } from '../../services/back-navigation.service';
import { BookService } from '../../services/book.service';
import { TransactionService } from '../../services/transaction.service';
import { BACK_ROUTE_PATHS } from '../../routes/back-route-paths';

export type ChequeDepositStatus = 'in_cashbox' | 'pending_reference' | 'deposited' | 'anomaly';

export interface ChequeReference {
  entry: BookEntry;
  bank: string;
  number: string;
  member: string;
  amount: number;
}

export interface ChequeDeposit {
  reference: string;
  displayReference: string;
  date?: string;
  bankReport?: string | null;
  amount: number;
  depositedAmount: number;
  difference: number;
  status: ChequeDepositStatus;
  chequeCount: number | null;
  cheques: ChequeReference[];
  depositEntry?: BookEntry;
}

const UNASSIGNED_DEPOSIT = '__UNASSIGNED_DEPOSIT__';
const DIRECT_DEPOSIT_PREFIX = '__DIRECT_DEPOSIT__';

function splitChequeReference(reference: string | undefined, banks: Bank[]): { bank: string; number: string } {
  if (!reference) return { bank: '', number: '' };
  const bank = banks.find(candidate => reference.startsWith(candidate.key));
  return bank
    ? { bank: bank.name, number: reference.slice(bank.key.length) }
    : { bank: '', number: reference };
}

export function buildChequeDeposits(
  entries: BookEntry[],
  banks: Bank[],
  isIncomingCheque: (entry: BookEntry) => boolean,
): ChequeDeposit[] {
  const groups = new Map<string, { cheques: BookEntry[]; depositEntry?: BookEntry }>();

  entries.filter(isIncomingCheque).forEach(entry => {
    const reference = entry.deposit_ref || UNASSIGNED_DEPOSIT;
    const group = groups.get(reference) ?? { cheques: [] };
    group.cheques.push(entry);
    groups.set(reference, group);
  });

  entries
    .filter(entry =>
      (entry.transaction_id === TRANSACTION_ID.dépôt_caisse_chèques && !!entry.deposit_ref)
      || entry.transaction_id === TRANSACTION_ID.dépôt_collecte_chèques
    )
    .forEach(entry => {
      const reference = entry.deposit_ref || `${DIRECT_DEPOSIT_PREFIX}${entry.id}`;
      const group = groups.get(reference) ?? { cheques: [] };
      group.depositEntry = entry;
      groups.set(reference, group);
    });

  return Array.from(groups.entries())
    .map(([reference, group]) => {
      const cheques = group.cheques.map(entry => {
        const parsedReference = splitChequeReference(entry.cheque_ref, banks);
        return {
          entry,
          bank: parsedReference.bank,
          number: parsedReference.number,
          member: entry.operations.find(operation => operation.member)?.member ?? '',
          amount: entry.amounts[FINANCIAL_ACCOUNT.CASHBOX_debit] ?? 0,
        };
      });
      const chequeAmount = cheques.reduce((total, cheque) => total + cheque.amount, 0);
      const directDeposit = group.depositEntry?.transaction_id === TRANSACTION_ID.dépôt_collecte_chèques;
      const depositedAmount = directDeposit
        ? group.depositEntry?.amounts[FINANCIAL_ACCOUNT.BANK_debit] ?? 0
        : group.depositEntry?.amounts[FINANCIAL_ACCOUNT.CASHBOX_credit] ?? 0;
      const amount = directDeposit && cheques.length === 0 ? depositedAmount : chequeAmount;
      const difference = directDeposit && cheques.length === 0
        ? 0
        : Math.round((depositedAmount - chequeAmount) * 100) / 100;
      const temporary = reference.startsWith('TEMP_');
      const status: ChequeDepositStatus = group.depositEntry
        ? (difference === 0 ? 'deposited' : 'anomaly')
        : temporary ? 'pending_reference' : 'in_cashbox';

      return {
        reference,
        displayReference: reference === UNASSIGNED_DEPOSIT
          ? 'Non déposés'
          : reference.startsWith(DIRECT_DEPOSIT_PREFIX) ? '—' : reference,
        date: group.depositEntry?.date,
        bankReport: group.depositEntry?.bank_report,
        amount,
        depositedAmount,
        difference,
        status,
        chequeCount: directDeposit && cheques.length === 0 ? null : cheques.length,
        cheques: cheques.sort((a, b) => b.entry.date.localeCompare(a.entry.date)),
        depositEntry: group.depositEntry,
      };
    })
    .sort((a, b) => {
      const statusOrder: Record<ChequeDepositStatus, number> = {
        anomaly: 0,
        pending_reference: 1,
        in_cashbox: 2,
        deposited: 3,
      };
      return statusOrder[a.status] - statusOrder[b.status]
        || (b.date ?? '').localeCompare(a.date ?? '')
        || b.displayReference.localeCompare(a.displayReference);
    });
}

@Component({
  selector: 'app-cheque-explorer',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './cheque-explorer.component.html',
  styleUrl: './cheque-explorer.component.scss',
})
export class ChequeExplorerComponent {
  private readonly destroyRef = inject(DestroyRef);
  season = '';
  banks: Bank[] = [];
  deposits: ChequeDeposit[] = [];
  search = '';
  selectedChequeIds = new Set<string>();
  pendingReferences: Record<string, string> = {};
  processing = false;
  actionError = '';
  readonly statusLabels: Record<ChequeDepositStatus, string> = {
    in_cashbox: 'En caisse',
    pending_reference: 'Référence à compléter',
    deposited: 'Déposé',
    anomaly: 'Écart à contrôler',
  };

  constructor(
    private systemDataService: SystemDataService,
    private bookService: BookService,
    private transactionService: TransactionService,
    private backNavigationService: BackNavigationService,
    private toastService: ToastService,
  ) {}

  ngOnInit(): void {
    combineLatest([
      this.systemDataService.get_configuration(),
      this.bookService.list_book_entries(),
    ]).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(([configuration, entries]) => {
      this.season = configuration.season!;
      this.banks = configuration.banks;
      this.deposits = buildChequeDeposits(
        entries,
        configuration.banks,
        entry => this.transactionService.get_transaction(entry.transaction_id).cheque === 'in',
      );
    });
  }

  get chequesInCashbox(): ChequeReference[] {
    return (this.deposits.find(deposit => deposit.reference === UNASSIGNED_DEPOSIT)?.cheques ?? [])
      .filter(cheque => cheque.entry.cheque_ref !== undefined);
  }

  get selectedCheques(): ChequeReference[] {
    return this.chequesInCashbox.filter(cheque => this.selectedChequeIds.has(cheque.entry.id));
  }

  get selectedAmount(): number {
    return this.selectedCheques.reduce((total, cheque) => total + cheque.amount, 0);
  }

  get pendingDeposits(): ChequeDeposit[] {
    return this.deposits.filter(deposit => deposit.status === 'pending_reference');
  }

  get unreconciledDeposits(): ChequeDeposit[] {
    return this.deposits.filter(deposit =>
      deposit.depositEntry?.transaction_id === TRANSACTION_ID.dépôt_caisse_chèques
      && !deposit.depositEntry.bank_report,
    );
  }

  toggleCheque(id: string, event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    const selected = new Set(this.selectedChequeIds);
    if (event.target.checked) selected.add(id);
    else selected.delete(id);
    this.selectedChequeIds = selected;
  }

  toggleAllCheques(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.selectedChequeIds = event.target.checked
      ? new Set(this.chequesInCashbox.map(cheque => cheque.entry.id))
      : new Set<string>();
  }

  async markSelectedForDeposit(): Promise<void> {
    if (this.processing || this.selectedCheques.length === 0) return;
    this.processing = true;
    this.actionError = '';
    const selected = this.selectedCheques.map(cheque => cheque.entry);
    const temporaryReference = `TEMP_${new Date().toISOString()}`;
    const updated: BookEntry[] = [];
    try {
      for (const entry of selected) {
        await this.bookService.update_book_entry({ ...entry, deposit_ref: temporaryReference });
        updated.push(entry);
      }
      this.selectedChequeIds = new Set<string>();
      this.toastService.showSuccess('Chèques', 'Les chèques sont marqués en attente du bordereau.');
    } catch (error) {
      const rollbackFailed = await this.rollbackChequeReferences(updated, entry => entry.deposit_ref ?? '');
      this.actionError = rollbackFailed
        ? 'La mise à jour a échoué et certains chèques n’ont pas pu être rétablis. Vérifiez la liste avant de réessayer.'
        : 'La mise à jour a échoué. Aucun bordereau n’a été créé ; vérifiez la sélection avant de réessayer.';
      console.error('[ChequeExplorer] Unable to mark cheques for deposit:', error);
    } finally {
      this.processing = false;
    }
  }

  async validateDeposit(deposit: ChequeDeposit): Promise<void> {
    const newReference = this.pendingReferences[deposit.reference]?.trim();
    if (this.processing || !newReference || deposit.status !== 'pending_reference') return;

    this.processing = true;
    this.actionError = '';
    const chequeEntries = deposit.cheques.map(cheque => cheque.entry);
    const updated: BookEntry[] = [];
    try {
      for (const entry of chequeEntries) {
        await this.bookService.update_book_entry({ ...entry, deposit_ref: newReference });
        updated.push(entry);
      }
      if (_CHEQUES_FIRST_IN_CASHBOX) {
        await this.bookService.create_book_entry({
          season: this.season,
          date: new Date().toISOString().split('T')[0],
          transaction_id: TRANSACTION_ID.dépôt_caisse_chèques,
          amounts: {
            [FINANCIAL_ACCOUNT.CASHBOX_credit]: deposit.amount,
            [FINANCIAL_ACCOUNT.BANK_debit]: deposit.amount,
          },
          deposit_ref: newReference,
          operations: [],
          id: '',
        });
      }
      delete this.pendingReferences[deposit.reference];
      this.toastService.showSuccess('Chèques', 'Le bordereau et son écriture de dépôt ont été enregistrés.');
    } catch (error) {
      const rollbackFailed = await this.rollbackChequeReferences(updated, () => deposit.reference);
      this.actionError = rollbackFailed
        ? 'La validation a échoué et certains chèques n’ont pas pu être rétablis. Vérifiez la liste et les écritures avant de réessayer.'
        : 'La validation a échoué. Les chèques restent en attente du bordereau ; vérifiez les écritures avant de réessayer.';
      console.error('[ChequeExplorer] Unable to validate cheque deposit:', error);
    } finally {
      this.processing = false;
    }
  }

  private async rollbackChequeReferences(
    entries: BookEntry[],
    getReference: (entry: BookEntry) => string,
  ): Promise<boolean> {
    let failed = false;
    for (const entry of entries) {
      try {
        await this.bookService.update_book_entry({ ...entry, deposit_ref: getReference(entry) });
      } catch (error) {
        failed = true;
        console.error(`[ChequeExplorer] Unable to restore cheque ${entry.id} after a failed operation:`, error);
      }
    }
    return failed;
  }

  temporaryReferenceDate(reference: string): string {
    const date = reference.slice('TEMP_'.length).split('T')[0];
    return new Date(date).toLocaleDateString('fr-FR');
  }

  reconciliationPath(): string {
    return `/back/${BACK_ROUTE_PATHS.BankReconciliation}`;
  }

  get visibleDeposits(): ChequeDeposit[] {
    const search = this.search.trim().toLocaleLowerCase('fr');
    return this.deposits.filter(deposit => {
      if (!search) return true;
      return this.matchesDepositReference(deposit, search)
        || deposit.cheques.some(cheque => this.matchesCheque(cheque, search));
    });
  }

  visibleCheques(deposit: ChequeDeposit): ChequeReference[] {
    const search = this.search.trim().toLocaleLowerCase('fr');
    if (!search || this.matchesDepositReference(deposit, search)) return deposit.cheques;
    return deposit.cheques.filter(cheque => this.matchesCheque(cheque, search));
  }

  private matchesCheque(cheque: ChequeReference, search: string): boolean {
    return [cheque.bank, cheque.number, cheque.member]
      .some(value => value.toLocaleLowerCase('fr').includes(search));
  }

  private matchesDepositReference(deposit: ChequeDeposit, search: string): boolean {
    return [deposit.displayReference, deposit.bankReport ?? '']
      .some(value => value.toLocaleLowerCase('fr').includes(search));
  }

  get chequeCount(): number {
    return this.deposits.reduce((total, deposit) => total + (deposit.chequeCount ?? 0), 0);
  }

  get chequeAmount(): number {
    return this.deposits.reduce((total, deposit) => total + deposit.amount, 0);
  }

  get anomalyCount(): number {
    return this.deposits.filter(deposit => deposit.status === 'anomaly').length;
  }

  showEntry(entry: BookEntry): void {
    this.backNavigationService.goToBooksEditorFull(entry.id);
  }
}