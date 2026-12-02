import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { BookEntry, FINANCIAL_ACCOUNT, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { SystemDataService } from '../../../common/services/system-data.service';
import { ToastService } from '../../../common/services/toast.service';
import { BookService } from '../../services/book.service';
import { FinancialReportService } from '../../services/financial_report.service';
import { CashBoxStatusComponent } from './cash-box-status.component';

describe('CashBoxStatusComponent', () => {
  it('keeps cash alignment, withdrawal and reconciliation available in the reorganized page', async () => {
    registerLocaleData(localeFr);
    const pendingDeposit: BookEntry = {
      id: 'cash-deposit',
      season: '2026/2027',
      date: '2026-10-03',
      transaction_id: TRANSACTION_ID.dépôt_caisse_espèces,
      deposit_ref: 'retrait caisse du 2026-10-03',
      amounts: { [FINANCIAL_ACCOUNT.CASHBOX_credit]: 20 },
      operations: [],
    };
    const bookService = jasmine.createSpyObj('BookService', [
      'list_book_entries', 'get_cash_movements_amount', 'cashbox_alignment', 'create_book_entry',
    ]);
    bookService.list_book_entries.and.returnValue(of([pendingDeposit]));
    bookService.get_cash_movements_amount.and.returnValue(0);
    bookService.cashbox_alignment.and.resolveTo();
    bookService.create_book_entry.and.resolveTo();

    await TestBed.configureTestingModule({
      imports: [CashBoxStatusComponent],
      providers: [
        provideRouter([]),
        { provide: BookService, useValue: bookService },
        { provide: SystemDataService, useValue: {
          get_configuration: () => of({ season: '2026/2027' }),
          previous_season: () => '2025/2026',
        } },
        { provide: FinancialReportService, useValue: { read_balance_sheet: () => of({ cash: 120 }) } },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['showSuccess', 'showError']) },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CashBoxStatusComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('.cash-summary')!.textContent).toContain('100,00');
    expect(page.querySelector('.cash-reconciliation')!.textContent).toContain(pendingDeposit.deposit_ref!);
    expect(page.querySelector('#reconciliation-title')!.closest('section')!.querySelector('a')).not.toBeNull();

    const realAmount = page.querySelector<HTMLInputElement>('#cash-real-amount')!;
    const alignButton = realAmount.parentElement!.querySelector<HTMLButtonElement>('button')!;
    expect(alignButton.disabled).toBeTrue();
    realAmount.value = '90';
    realAmount.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    alignButton.click();
    expect(bookService.cashbox_alignment).toHaveBeenCalledOnceWith(-10);

    const outAmount = page.querySelector<HTMLInputElement>('#cash-out-amount')!;
    const outButton = outAmount.parentElement!.querySelector<HTMLButtonElement>('button')!;
    expect(outButton.disabled).toBeTrue();
    outAmount.value = '25';
    outAmount.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    outButton.click();
    const entry: BookEntry = bookService.create_book_entry.calls.mostRecent().args[0];
    expect(entry.transaction_id).toBe(TRANSACTION_ID.dépôt_caisse_espèces);
    expect(entry.amounts[FINANCIAL_ACCOUNT.CASHBOX_credit]).toBe(25);
    await fixture.whenStable();
  });
});
