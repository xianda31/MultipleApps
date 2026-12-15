import { Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BookEntry, TRANSACTION_ID, FINANCIAL_ACCOUNT } from '../../../common/interfaces/accounting.interface';
import { BookService } from '../../services/book.service';
import { CommonModule } from '@angular/common';
import { AbstractControl, FormBuilder, FormControl, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { SystemDataService } from '../../../common/services/system-data.service';
import { map, switchMap, tap } from 'rxjs';
import { FinancialReportService } from '../../services/financial_report.service';
import { ToastService } from '../../../common/services/toast.service';
import { BACK_ROUTE_NAV, BACK_ROUTE_PATHS } from '../../routes/back-route-paths';
import { Balance_sheet } from '../../../common/interfaces/balance.interface';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { GetConfirmationComponent } from '../../../common/modals/get-confirmation.component';

@Component({
  selector: 'app-cash-box-status',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, RouterModule],
  templateUrl: './cash-box-status.component.html',
  styleUrl: './cash-box-status.component.scss'
})
export class CashBoxStatusComponent {

  private readonly destroyRef = inject(DestroyRef);
  season!: string;
  current_cash_amount: number = 0;
  cash_for_deposit: BookEntry[] = [];
  cash_for_deposit_amount: number = 0;
  truncature = '1.2-2';  // '1.0-0';// '1.2-2';  //

  prev_balance_sheet!: Balance_sheet

  cashForm!: FormGroup;
  cashActionPending = false;
  cashHistory: { entry: BookEntry; amount: number; balance: number }[] = [];
  showAllCashHistory = false;
  readonly booksEditorPath = BACK_ROUTE_NAV.booksEditorFull;

  constructor(
    private bookService: BookService,
    private systemDataService: SystemDataService,
    private financialService: FinancialReportService,
    private toastService: ToastService,
    private fb: FormBuilder,
    private modalService: NgbModal,
  ) { }


  ngOnInit() {

    this.cashForm = this.fb.group({
      cash_out_amount: ['', this.cash_out_validator],
      cash_real_amount: ['', [Validators.required, Validators.min(0)]],
    });

    this.systemDataService.get_configuration().pipe(
      map((conf) => {
        this.season = conf.season!;
        return conf;
      }),
      switchMap((conf) =>
        this.financialService.read_balance_sheet(this.systemDataService.previous_season(conf.season!))
      ),
      tap((prev_balance_sheet) => {
        this.prev_balance_sheet = prev_balance_sheet;
      }),
      switchMap(() => this.bookService.list_book_entries()),
      takeUntilDestroyed(this.destroyRef),
    )
      .subscribe((book_entries) => {
        this.current_cash_amount = this.prev_balance_sheet.cash + this.bookService.get_cash_movements_amount();
        this.cash_for_deposit = book_entries
          .filter(book_entry => book_entry.transaction_id === TRANSACTION_ID.dépôt_caisse_espèces)
          .filter(book_entry => !book_entry.bank_report);
        this.cash_for_deposit_amount = this.cash_for_deposit.reduce((acc, book_entry) => {
          return acc + (book_entry.amounts['cashbox_out'] ?? 0);
        }, 0);
        // Pending withdrawals already leave the cashbox, before bank reconciliation.
        const movements = [...this.bookService.get_cash_movements(), ...this.cash_for_deposit]
          .sort((a, b) => a.date.localeCompare(b.date)
            || (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '')
            || a.id.localeCompare(b.id));
        let balanceCents = Math.round(this.prev_balance_sheet.cash * 100);
        this.cashHistory = movements.map(entry => {
          const amountCents = Math.round((entry.amounts[FINANCIAL_ACCOUNT.CASHBOX_debit] ?? 0) * 100)
            - Math.round((entry.amounts[FINANCIAL_ACCOUNT.CASHBOX_credit] ?? 0) * 100);
          balanceCents += amountCents;
          return { entry, amount: amountCents / 100, balance: balanceCents / 100 };
        });
        this.cash_out_amount.updateValueAndValidity({ emitEvent: false });
      });
  }

  get availableCash(): number {
    return this.current_cash_amount - this.cash_for_deposit_amount;
  }

  get remainingCash(): number | null {
    const amount = this.cash_out_amount.value;
    if (this.cash_out_amount.invalid || typeof amount !== 'number' || amount <= 0) return null;
    return Math.round((this.availableCash - amount) * 100) / 100;
  }

  get cashDifference(): number | null {
    const amount = this.cash_real_amount.value;
    if (this.cash_real_amount.invalid || typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    return Math.round((amount - this.availableCash) * 100) / 100;
  }

  get cash_out_amount(): FormControl {
    return this.cashForm.get('cash_out_amount') as FormControl;
  }

  get cash_real_amount(): FormControl {
    return this.cashForm.get('cash_real_amount') as FormControl;
  }

  // gestion des espèces en caisse
  //   choix du montant à retirer et création d'un mouvement de dépot

  create_cash_out_entry(amount: number): Promise<BookEntry> {
    if (amount <= 0 || isNaN(amount)) {
      throw new Error('create_cash_out_entry: amount must be greater than 0');
    }

    let cash_out: BookEntry = {
      season: this.season,
      date: new Date().toISOString().split('T')[0],
      transaction_id: TRANSACTION_ID.dépôt_caisse_espèces,
      amounts: {
        [FINANCIAL_ACCOUNT.CASHBOX_credit]: amount,
        [FINANCIAL_ACCOUNT.BANK_debit]: amount
      },
      operations: [],
      deposit_ref: 'retrait caisse du ' + new Date().toISOString().split('T')[0],
      id: ''
    }
    return this.bookService.create_book_entry(cash_out);
  }

  async cash_align(): Promise<void> {
    const correction = this.cashDifference;
    if (this.cashActionPending || correction === null || correction === 0) return;

    const amount = this.cash_real_amount.value;
    if (typeof amount !== 'number') return;
    const balance = this.availableCash;
    this.cashActionPending = true;
    try {
      const modal = this.modalService.open(GetConfirmationComponent, { centered: true });
      const format = (value: number) => value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      modal.componentInstance.title = 'Confirmer la correction de caisse';
      modal.componentInstance.subtitle = `Montant théorique : ${format(balance)} € · Total compté : ${format(amount)} €.`;
      modal.componentInstance.message = `Un écart de ${format(correction)} € sera enregistré en comptabilité. Ce n'est pas un retrait pour dépôt bancaire.`;
      modal.componentInstance.confirmLabel = 'Enregistrer la correction';
      modal.componentInstance.cancelLabel = 'Annuler';
      modal.componentInstance.cancelButtonClass = 'btn-secondary';
      modal.componentInstance.confirmFirst = false;
      const confirmed = await modal.result.then(
        (result: unknown) => result === true,
        (reason: unknown) => {
          if (reason === ModalDismissReasons.ESC || reason === ModalDismissReasons.BACKDROP_CLICK) return false;
          throw reason;
        },
      );
      if (!confirmed) return;
      if (this.availableCash !== balance || this.cash_real_amount.value !== amount || this.cashDifference !== correction) {
        this.toastService.showWarning('Correction de caisse', 'Le montant a changé. Vérifiez le nouvel écart avant de confirmer.');
        return;
      }
      await this.bookService.cashbox_alignment(correction);
      this.toastService.showSuccess('Correction de caisse consignée', `Montant : ${correction.toFixed(2)} €`);
      this.cash_real_amount.reset();
    } catch (error) {
      console.error('[CashBoxStatus] Cash correction failed', error);
      this.toastService.showError('Erreur lors de la correction de caisse', error instanceof Error ? error.message : String(error));
    } finally {
      this.cashActionPending = false;
    }
  }

  async cash_out(): Promise<void> {
    this.cash_out_amount.updateValueAndValidity({ emitEvent: false });
    const amount = this.cash_out_amount.value;
    if (this.cashActionPending || this.cash_out_amount.invalid || typeof amount !== 'number' || amount <= 0) return;
    this.cashActionPending = true;
    try {
      await this.create_cash_out_entry(amount);
      this.toastService.showSuccess('Retrait de caisse consigné', `Montant : ${amount.toFixed(2)} €`);
      this.cash_out_amount.reset();
    } catch (error) {
      console.error('[CashBoxStatus] Cash withdrawal failed', error);
      this.toastService.showError('Erreur lors du retrait de caisse', error instanceof Error ? error.message : String(error));
    } finally {
      this.cashActionPending = false;
    }
  }

  cash_out_validator = (control: AbstractControl): { [key: string]: boolean } | null => {
    if (control.value === null || control.value === '') { return null; }
    const cash_out_amount = control.value;
    if (typeof cash_out_amount !== 'number' || !Number.isFinite(cash_out_amount)
      || cash_out_amount > this.availableCash || cash_out_amount < 0) {
      return { out_of_bounds: true };
    }
    return null;
  }


  reconciliation_path() {
    return '/back/' + BACK_ROUTE_PATHS.BankReconciliation;
  }

}
