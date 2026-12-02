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
import { BACK_ROUTE_PATHS } from '../../routes/back-route-paths';
import { Balance_sheet } from '../../../common/interfaces/balance.interface';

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

  constructor(
    private bookService: BookService,
    private systemDataService: SystemDataService,
    private financialService: FinancialReportService,
    private toastService: ToastService,
    private fb: FormBuilder,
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
      });
  }

  get cash_out_amount(): FormControl {
    return this.cashForm.get('cash_out_amount') as FormControl;
  }

  get cash_real_amount(): FormControl {
    return this.cashForm.get('cash_real_amount') as FormControl;
  }

  // gestion des espèces en caisse
  //   choix du montant à retirer et création d'un mouvement de dépot

  create_cash_out_entry(amount: number) {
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
    this.bookService.create_book_entry(cash_out).then(() => {
      this.toastService.showSuccess('Retrait de caisse consigné', `Montant : ${amount.toFixed(2)} €`);
    });
  }

  // calls HTML

  cash_align() {
    if (this.cashForm.get('cash_real_amount')?.value !== null) {
      let correction = this.cashForm.get('cash_real_amount')?.value - (this.current_cash_amount - this.cash_for_deposit_amount);
      correction = Math.round(correction * 100) / 100;
      if (correction !== 0) {
        this.bookService.cashbox_alignment(correction).then(() => {
          this.toastService.showSuccess('Alignement caisse consigné', `Montant : ${correction.toFixed(2)} €`);
        })
          .catch((err) => {
            this.toastService.showError('Erreur lors de l\'alignement de la caisse', `Erreur : ${err.message}`);
          })
          .finally(() => {
            this.cashForm.get('cash_real_amount')?.reset();
          });
      }
    }
  }

  cash_out() {
    if (this.cash_out_amount.value !== 0) {
      this.create_cash_out_entry(this.cash_out_amount.value);
      this.cashForm.get('cash_out_amount')?.reset();
    }
  }

  cash_out_validator = (control: AbstractControl): { [key: string]: boolean } | null => {
    if (!control.value) { return null };
    const cash_out_amount = control.value;
    if (cash_out_amount > this.current_cash_amount || cash_out_amount < 0) {
      return { out_of_bounds: true };
    }
    return null;
  }


  reconciliation_path() {
    return '/back/' + BACK_ROUTE_PATHS.BankReconciliation;
  }

}
