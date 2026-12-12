import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { BehaviorSubject, of } from 'rxjs';
import { BookEntry, FINANCIAL_ACCOUNT, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { SystemDataService } from '../../../common/services/system-data.service';
import { ToastService } from '../../../common/services/toast.service';
import { BookService } from '../../services/book.service';
import { FinancialReportService } from '../../services/financial_report.service';
import { CashBoxStatusComponent } from './cash-box-status.component';

describe('CashBoxStatusComponent', () => {
  let fixture: ComponentFixture<CashBoxStatusComponent>;
  let component: CashBoxStatusComponent;
  let bookService: jasmine.SpyObj<BookService>;
  let toastService: jasmine.SpyObj<ToastService>;
  let modalService: jasmine.SpyObj<NgbModal>;
  let entries: BehaviorSubject<BookEntry[]>;

  const pendingDeposit: BookEntry = {
    id: 'cash-deposit',
    season: '2026/2027',
    date: '2026-10-03',
    transaction_id: TRANSACTION_ID.dépôt_caisse_espèces,
    deposit_ref: 'retrait caisse du 2026-10-03',
    amounts: { [FINANCIAL_ACCOUNT.CASHBOX_credit]: 20 },
    operations: [],
  };

  beforeEach(async () => {
    registerLocaleData(localeFr);
    entries = new BehaviorSubject<BookEntry[]>([pendingDeposit]);
    bookService = jasmine.createSpyObj('BookService', [
      'list_book_entries', 'get_cash_movements_amount', 'cashbox_alignment', 'create_book_entry',
    ]);
    toastService = jasmine.createSpyObj('ToastService', ['showSuccess', 'showError', 'showWarning']);
    modalService = jasmine.createSpyObj('NgbModal', ['open']);
    bookService.list_book_entries.and.returnValue(entries.asObservable());
    bookService.get_cash_movements_amount.and.returnValue(0);
    bookService.cashbox_alignment.and.resolveTo(pendingDeposit);
    bookService.create_book_entry.and.resolveTo(pendingDeposit);

    await TestBed.configureTestingModule({
      imports: [CashBoxStatusComponent],
      providers: [
        provideRouter([]),
        { provide: BookService, useValue: bookService },
        { provide: NgbModal, useValue: modalService },
        { provide: SystemDataService, useValue: {
          get_configuration: () => of({ season: '2026/2027' }),
          previous_season: () => '2025/2026',
        } },
        { provide: FinancialReportService, useValue: { read_balance_sheet: () => of({ cash: 120 }) } },
        { provide: ToastService, useValue: toastService },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CashBoxStatusComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('shows the withdrawal first and previews the remaining cash', async () => {
    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('.cash-summary')!.textContent).toContain('100,00');
    expect(page.querySelector('section')!.textContent).toContain('Retirer pour dépôt bancaire');
    expect(page.querySelector<HTMLDetailsElement>('details')!.open).toBeFalse();
    expect(page.querySelector('.cash-reconciliation')!.textContent).toContain(pendingDeposit.deposit_ref!);
    expect(page.querySelector('#reconciliation-title')!.closest('section')!.querySelector('a')).not.toBeNull();

    const outAmount = page.querySelector<HTMLInputElement>('#cash-out-amount')!;
    const outButton = outAmount.parentElement!.querySelector<HTMLButtonElement>('button')!;
    expect(outButton.disabled).toBeTrue();
    outAmount.value = '50';
    outAmount.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.querySelector('#cash-out-help')!.textContent).toContain('50,00');
    outButton.click();
    await fixture.whenStable();

    const entry: BookEntry = bookService.create_book_entry.calls.mostRecent().args[0];
    expect(entry.transaction_id).toBe(TRANSACTION_ID.dépôt_caisse_espèces);
    expect(entry.amounts[FINANCIAL_ACCOUNT.CASHBOX_credit]).toBe(50);
    expect(bookService.cashbox_alignment).not.toHaveBeenCalled();
  });

  it('rejects a withdrawal above the displayed available cash and revalidates when it changes', async () => {
    component.cash_out_amount.setValue(110);
    fixture.detectChanges();
    expect(component.cash_out_amount.invalid).toBeTrue();
    expect(fixture.nativeElement.querySelector('.cash-error').textContent).toContain('100,00');
    await component.cash_out();
    expect(bookService.create_book_entry).not.toHaveBeenCalled();

    component.cash_out_amount.setValue(100);
    expect(component.cash_out_amount.valid).toBeTrue();
    entries.next([{ ...pendingDeposit, amounts: { [FINANCIAL_ACCOUNT.CASHBOX_credit]: 30 } }]);
    expect(component.cash_out_amount.invalid).toBeTrue();
    await component.cash_out();
    expect(bookService.create_book_entry).not.toHaveBeenCalled();
  });

  it('shows the difference and records a correction only after confirmation', async () => {
    const cancelled = jasmine.createSpyObj<NgbModalRef>('NgbModalRef', ['close', 'dismiss'], {
      componentInstance: {}, result: Promise.resolve(false),
    });
    const confirmed = jasmine.createSpyObj<NgbModalRef>('NgbModalRef', ['close', 'dismiss'], {
      componentInstance: {}, result: Promise.resolve(true),
    });
    modalService.open.and.returnValues(cancelled, confirmed);
    const page: HTMLElement = fixture.nativeElement;
    const details = page.querySelector<HTMLDetailsElement>('details')!;
    details.querySelector('summary')!.click();
    expect(details.open).toBeTrue();
    const realAmount = page.querySelector<HTMLInputElement>('#cash-real-amount')!;
    const alignButton = realAmount.parentElement!.querySelector<HTMLButtonElement>('button')!;
    expect(alignButton.disabled).toBeTrue();
    realAmount.value = '90';
    realAmount.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.querySelector('.cash-workflow--correction')!.textContent).toContain('-10,00');
    alignButton.click();
    await fixture.whenStable();
    expect(bookService.cashbox_alignment).not.toHaveBeenCalled();
    expect(component.cash_real_amount.value).toBe(90);

    alignButton.click();
    await fixture.whenStable();
    expect(bookService.cashbox_alignment).toHaveBeenCalledOnceWith(-10);
    expect(bookService.create_book_entry).not.toHaveBeenCalled();
  });

  it('does not apply an outdated correction if the balance changes while confirming', async () => {
    let confirm!: (value: boolean) => void;
    const result = new Promise<boolean>(resolve => { confirm = resolve; });
    modalService.open.and.returnValue(jasmine.createSpyObj<NgbModalRef>('NgbModalRef', ['close', 'dismiss'], {
      componentInstance: {}, result,
    }));
    component.cash_real_amount.setValue(90);
    const pending = component.cash_align();
    entries.next([{ ...pendingDeposit, amounts: { [FINANCIAL_ACCOUNT.CASHBOX_credit]: 30 } }]);
    confirm(true);
    await pending;

    expect(bookService.cashbox_alignment).not.toHaveBeenCalled();
    expect(toastService.showWarning).toHaveBeenCalled();
  });

  it('keeps the entered withdrawal when saving fails', async () => {
    spyOn(console, 'error');
    bookService.create_book_entry.and.rejectWith(new Error('Échec réseau'));
    component.cash_out_amount.setValue(50);
    await component.cash_out();

    expect(component.cash_out_amount.value).toBe(50);
    expect(toastService.showError).toHaveBeenCalled();
    expect(component.cashActionPending).toBeFalse();
  });
});
