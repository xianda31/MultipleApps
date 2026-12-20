import { ComponentFixture, TestBed } from '@angular/core/testing';
import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { of } from 'rxjs';
import { SystemDataService } from '../../common/services/system-data.service';
import { ToastService } from '../../common/services/toast.service';
import { BookService } from '../services/book.service';
import { FinancialReportService } from '../services/financial_report.service';
import { BackNavigationService } from '../services/back-navigation.service';
import { TransactionService } from '../services/transaction.service';
import { BookEntry, CUSTOMER_ACCOUNT, FINANCIAL_ACCOUNT, TRANSACTION_ID, TRANSFER_PROMISE_REF_PREFIX } from '../../common/interfaces/accounting.interface';
import { BankReconciliationComponent } from './bank-reconciliation.component';

describe('BankReconciliationComponent', () => {
  let component: BankReconciliationComponent;
  let fixture: ComponentFixture<BankReconciliationComponent>;
  let bookService: jasmine.SpyObj<BookService>;

  beforeEach(async () => {
    registerLocaleData(localeFr);
    bookService = jasmine.createSpyObj('BookService', [
      'list_book_entries', 'create_book_entry', 'update_book_entry', 'highlight_book_entry', 'highlighted',
    ]);
    bookService.list_book_entries.and.returnValue(of([]));
    bookService.highlighted.and.returnValue(false);
    await TestBed.configureTestingModule({
      imports: [BankReconciliationComponent],
      providers: [
        { provide: BookService, useValue: bookService },
        { provide: SystemDataService, useValue: {
          get_configuration: () => of({ season: '2026/2027' }),
          previous_season: () => '2025/2026',
          last_date: () => '2027-06-30',
          get_season_months: () => ['26-10', '26-11'],
          get_season: () => '2026/2027',
        } },
        { provide: FinancialReportService, useValue: { read_balance_sheet: () => of({ bank: 100, savings: 200 }) } },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['showSuccess', 'showWarning']) },
        { provide: BackNavigationService, useValue: jasmine.createSpyObj('BackNavigationService', ['goToBooksEditorFull']) },
        { provide: TransactionService, useValue: {
          get_entry_label: (entry: BookEntry) => entry.transaction_id === TRANSACTION_ID.achat_adhérent_par_virement ? 'VIREMENT' : 'MOUVEMENT',
          get_transaction: () => ({ nominative: false, require_deposit_ref: false }),
        } },
      ],
    })
    .compileComponents();

    fixture = TestBed.createComponent(BankReconciliationComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('labels the initial balance with June of the season start year', () => {
    component.current_season = '2026/2027';

    expect(component.initialBankReport).toBe('26-06');
  });

  it('settles an announced transfer into bank and clears the member debt', async () => {
    const promise = {
      id: 'promise-1',
      season: '2026/2027',
      date: '2026-10-01',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_virement,
      amounts: { [CUSTOMER_ACCOUNT.DEBT_debit]: 30 },
      operations: [{
        label: 'vente',
        member: 'TEST Jean',
        values: { ADH: 30 },
      }],
    } as BookEntry;
    bookService.create_book_entry.and.resolveTo(promise);
    component.current_season = '2026/2027';
    component.transfer_receipt_dates[promise.id] = '2026-10-02';
    component.transfer_reports[promise.id] = '26-10';

    await component.settle_transfer(promise);

    expect(bookService.create_book_entry).toHaveBeenCalledWith(jasmine.objectContaining({
      date: '2026-10-02',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_virement,
      amounts: { [FINANCIAL_ACCOUNT.BANK_debit]: 30 },
      bank_report: '26-10',
      deposit_ref: `${TRANSFER_PROMISE_REF_PREFIX}${promise.id}`,
      operations: [{
        label: 'règlement du virement annoncé',
        member: 'TEST Jean',
        values: { [CUSTOMER_ACCOUNT.DEBT_credit]: 30 },
      }],
    }));

    const settlement = bookService.create_book_entry.calls.mostRecent().args[0] as BookEntry;
    expect(component.transaction_label(settlement)).toBe('VIREMENT');
  });

  it('settles the full announced amount when an overpayment was granted as a member asset', async () => {
    const promise = {
      id: 'promise-overpayment',
      season: '2026/2027',
      date: '2026-11-03',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_virement,
      amounts: { [CUSTOMER_ACCOUNT.DEBT_debit]: 60 },
      operations: [{
        label: 'vente',
        member: 'TEST Jean',
        values: {
          ADH: 30,
          [CUSTOMER_ACCOUNT.ASSET_credit]: 30,
        },
      }],
    } as BookEntry;
    bookService.create_book_entry.and.resolveTo(promise);
    component.current_season = '2026/2027';
    component.transfer_receipt_dates[promise.id] = '2026-11-03';
    component.transfer_reports[promise.id] = '26-11';

    await component.settle_transfer(promise);

    expect(bookService.create_book_entry).toHaveBeenCalledWith(jasmine.objectContaining({
      amounts: { [FINANCIAL_ACCOUNT.BANK_debit]: 60 },
      operations: [{
        label: 'règlement du virement annoncé',
        member: 'TEST Jean',
        values: { [CUSTOMER_ACCOUNT.DEBT_credit]: 60 },
      }],
    }));
  });

  it('keeps reconciling legacy transfers with operation-level debt', async () => {
    const promise = {
      id: 'legacy-promise',
      season: '2026/2027',
      date: '2026-11-03',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_virement,
      amounts: {},
      operations: [{
        label: 'vente',
        member: 'TEST Jean',
        values: { ADH: 30, [CUSTOMER_ACCOUNT.DEBT_debit]: 30 },
      }],
    } as BookEntry;
    bookService.create_book_entry.and.resolveTo(promise);
    component.current_season = '2026/2027';
    component.transfer_receipt_dates[promise.id] = '2026-11-03';
    component.transfer_reports[promise.id] = '26-11';

    await component.settle_transfer(promise);

    expect(component.transfer_amount(promise)).toBe(30);
    expect(component.transfer_member(promise)).toBe('TEST Jean');
    expect(bookService.create_book_entry).toHaveBeenCalledWith(jasmine.objectContaining({
      amounts: { [FINANCIAL_ACCOUNT.BANK_debit]: 30 },
      operations: [{
        label: 'règlement du virement annoncé',
        member: 'TEST Jean',
        values: { [CUSTOMER_ACCOUNT.DEBT_credit]: 30 },
      }],
    }));
  });

  it('switches account rows and amounts without changing entries or losing bank transfers', () => {
    const savings: BookEntry = {
      id: 'savings', season: '2026/2027', date: '2026-10-03',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_virement,
      bank_report: null, tag: 'Intérêts',
      amounts: { [FINANCIAL_ACCOUNT.SAVING_debit]: 12.34 },
      operations: [],
    };
    const bank: BookEntry = {
      ...savings, id: 'bank', tag: undefined,
      amounts: { [FINANCIAL_ACCOUNT.BANK_debit]: 45.67 },
      operations: [{ label: 'Recette bancaire', values: {} }],
    };
    const transfer: BookEntry = {
      ...bank, id: 'transfer', amounts: { [CUSTOMER_ACCOUNT.DEBT_debit]: 30 },
    };
    component.bank_book_entries = [savings, bank];
    component.pending_transfer_entries = [transfer];
    fixture.detectChanges();
    expect(component.unreconciledCount).toBe(2);
    expect(component.visibleBookEntries).toEqual([bank]);
    const page: HTMLElement = fixture.nativeElement;
    const selector = page.querySelector<HTMLSelectElement>('#bank-account')!;
    selector.value = 'savings';
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(component.visibleBookEntries).toEqual([savings]);
    expect(component.unreconciledCount).toBe(1);
    const pending = page.querySelector('.report-summary--pending')!.closest('.accordion-item')!;
    expect(pending.textContent).toContain('12,34');
    expect(pending.textContent).toContain('Intérêts');
    expect(pending.textContent).not.toContain('45,67');
    expect(page.textContent).not.toContain('virement annoncé');
    expect(page.querySelector('.report-summary--initial .report-balance')!.textContent).toContain('200,00');
    component.update_bank_report(savings);
    expect(bookService.update_book_entry).toHaveBeenCalledOnceWith(savings);

    selector.value = 'bank';
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(component.visibleBookEntries).toEqual([bank]);
    expect(component.pending_transfer_entries).toEqual([transfer]);
    expect(pending.textContent).toContain('45,67');
    expect(page.textContent).toContain('virement annoncé');
    expect(page.querySelector('.report-summary--initial .report-balance')!.textContent).toContain('100,00');
  });

  it('treats a bank report removed by GraphQL as an unreconciled entry', () => {
    const entry: BookEntry = {
      id: 'missing-report',
      season: '2026/2027',
      date: '2026-12-20',
      transaction_id: TRANSACTION_ID.dépôt_collecte_chèques,
      amounts: { [FINANCIAL_ACCOUNT.BANK_debit]: 38 },
      operations: [{ label: 'Billetterie : dépôt chèques', values: { DdT: 8, PAF: 30 } }],
    };
    component.bank_book_entries = [entry];
    fixture.detectChanges();

    expect(component.matchesReport(entry, null)).toBeTrue();
    expect(component.unreconciledCount).toBe(1);
    expect(component.movement_in(null).bank).toBe(38);
    expect(fixture.nativeElement.querySelector('.report-summary--pending').closest('.accordion-item').textContent)
      .toContain('Billetterie : dépôt chèques');
  });
});
