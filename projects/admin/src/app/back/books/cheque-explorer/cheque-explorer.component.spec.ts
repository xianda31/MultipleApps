import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { BookEntry, FINANCIAL_ACCOUNT, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { SystemDataService } from '../../../common/services/system-data.service';
import { ToastService } from '../../../common/services/toast.service';
import { BackNavigationService } from '../../services/back-navigation.service';
import { BookService } from '../../services/book.service';
import { TransactionService } from '../../services/transaction.service';
import { ChequeExplorerComponent, buildChequeDeposits } from './cheque-explorer.component';

describe('buildChequeDeposits', () => {
  const banks = [{ key: 'BNP', name: 'BNP Paribas' }];

  function cheque(id: string, amount: number, depositRef: string): BookEntry {
    return {
      id,
      season: '2026/2027',
      date: '2026-10-01',
      transaction_id: TRANSACTION_ID.achat_adhérent_par_chèque,
      cheque_ref: `BNP${id}`,
      deposit_ref: depositRef,
      amounts: { [FINANCIAL_ACCOUNT.CASHBOX_debit]: amount },
      operations: [{ label: 'adhésion', member: 'TEST Jean', values: { ADH: amount } }],
    };
  }

  function deposit(reference: string, amount: number): BookEntry {
    return {
      id: `deposit-${reference}`,
      season: '2026/2027',
      date: '2026-10-03',
      transaction_id: TRANSACTION_ID.dépôt_caisse_chèques,
      deposit_ref: reference,
      bank_report: '26-10',
      amounts: {
        [FINANCIAL_ACCOUNT.CASHBOX_credit]: amount,
        [FINANCIAL_ACCOUNT.BANK_debit]: amount,
      },
      operations: [],
    };
  }

  it('groups cheque references under their balanced deposit', () => {
    const entries = [cheque('001', 30, 'REM-42'), cheque('002', 20, 'REM-42'), deposit('REM-42', 50)];

    const result = buildChequeDeposits(entries, banks, entry =>
      entry.transaction_id === TRANSACTION_ID.achat_adhérent_par_chèque
    );

    expect(result.length).toBe(1);
    expect(result[0].status).toBe('deposited');
    expect(result[0].amount).toBe(50);
    expect(result[0].cheques.map(item => item.number)).toEqual(['001', '002']);
    expect(result[0].cheques[0].bank).toBe('BNP Paribas');
  });

  it('reports a difference between the deposit and its associated cheques', () => {
    const entries = [cheque('003', 40, 'REM-43'), deposit('REM-43', 45)];

    const result = buildChequeDeposits(entries, banks, entry =>
      entry.transaction_id === TRANSACTION_ID.achat_adhérent_par_chèque
    );

    expect(result[0].status).toBe('anomaly');
    expect(result[0].difference).toBe(5);
  });

  it('keeps temporary and unassigned cheques visible', () => {
    const entries = [cheque('004', 10, 'TEMP_2026-10-03'), cheque('005', 15, '')];

    const result = buildChequeDeposits(entries, banks, () => true);

    expect(result.map(item => item.status)).toEqual(['pending_reference', 'in_cashbox']);
    expect(result.some(item => item.displayReference === 'Non déposés')).toBeTrue();
  });

  it('lists a direct cheque deposit without a deposit reference', () => {
    const directDeposit = {
      id: 'direct-99',
      season: '2026/2027',
      date: '2026-09-23',
      transaction_id: TRANSACTION_ID.dépôt_collecte_chèques,
      bank_report: '26-09',
      amounts: { [FINANCIAL_ACCOUNT.BANK_debit]: 99 },
      operations: [{ label: 'don hommage', values: { DON: 99 } }],
    } as BookEntry;

    const result = buildChequeDeposits([directDeposit], banks, () => false);

    expect(result.length).toBe(1);
    expect(result[0].displayReference).toBe('—');
    expect(result[0].date).toBe('2026-09-23');
    expect(result[0].bankReport).toBe('26-09');
    expect(result[0].amount).toBe(99);
    expect(result[0].depositedAmount).toBe(99);
    expect(result[0].difference).toBe(0);
    expect(result[0].status).toBe('deposited');
    expect(result[0].chequeCount).toBeNull();
    expect(result[0].depositEntry).toBe(directDeposit);
  });

  it('filters cheque rows by bank or member and keeps the complete deposit totals', () => {
    const first = cheque('101', 30, 'REM-42');
    const second = cheque('102', 20, 'REM-42');
    second.cheque_ref = 'CA102';
    second.operations[0].member = 'DUPONT Anne';
    const component = Object.create(ChequeExplorerComponent.prototype) as ChequeExplorerComponent;
    Object.assign(component, {
      deposits: buildChequeDeposits([first, second, deposit('REM-42', 50)],
        [...banks, { key: 'CA', name: 'Crédit Agricole' }],
        entry => entry.transaction_id === TRANSACTION_ID.achat_adhérent_par_chèque),
      search: 'crédit',
    });

    expect(component.visibleDeposits.length).toBe(1);
    const matched = component.visibleDeposits[0];
    expect(component.visibleCheques(matched).map(item => item.number)).toEqual(['102']);
    expect(matched.amount).toBe(50);
    expect(matched.chequeCount).toBe(2);
    component.search = 'test jean';
    expect(component.visibleCheques(matched).map(item => item.number)).toEqual(['101']);
    component.search = 'REM-42';
    expect(component.visibleCheques(matched).length).toBe(2);
  });

  it('searches cheques in every state, including deposits with discrepancies', () => {
    const component = Object.create(ChequeExplorerComponent.prototype) as ChequeExplorerComponent;
    Object.assign(component, {
      deposits: buildChequeDeposits([
        cheque('201', 10, ''),
        cheque('202', 20, 'TEMP_batch'),
        cheque('203', 30, 'REM-43'), deposit('REM-43', 30),
        cheque('204', 40, 'REM-44'), deposit('REM-44', 45),
      ], banks, entry => entry.transaction_id === TRANSACTION_ID.achat_adhérent_par_chèque),
      search: 'TEST Jean',
    });

    expect(component.visibleDeposits.map(item => item.status))
      .toEqual(['anomaly', 'pending_reference', 'in_cashbox', 'deposited']);
  });

  it('opens matching deposits and shows only matching cheque rows when searching', async () => {
    registerLocaleData(localeFr);
    const first = cheque('101', 30, 'REM-42');
    const second = cheque('102', 20, 'REM-42');
    second.cheque_ref = 'CA102';
    second.operations[0].member = 'DUPONT Anne';
    const available = cheque('103', 10, '');
    const pending = cheque('104', 15, 'TEMP_2026-10-03');
    await TestBed.configureTestingModule({
      imports: [ChequeExplorerComponent],
      providers: [
        provideRouter([]),
        { provide: SystemDataService, useValue: { get_configuration: () => of({
          season: '2026/2027', banks: [...banks, { key: 'CA', name: 'Crédit Agricole' }],
        }) } },
        { provide: BookService, useValue: { list_book_entries: () => of([first, second, available, pending, deposit('REM-42', 50)]) } },
        { provide: TransactionService, useValue: { get_transaction: (id: TRANSACTION_ID) => ({
          cheque: id === TRANSACTION_ID.achat_adhérent_par_chèque ? 'in' : 'out',
        }) } },
        { provide: BackNavigationService, useValue: {} },
        { provide: ToastService, useValue: {} },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ChequeExplorerComponent);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    document.body.appendChild(page);
    const action = page.querySelector<HTMLElement>('.cheque-pending__action')!;
    action.style.width = '260px';
    const input = action.querySelector<HTMLInputElement>('input')!;
    const button = action.querySelector<HTMLButtonElement>('button')!;
    expect(input.getBoundingClientRect().height).toBeLessThan(50);
    expect(button.getBoundingClientRect().height).toBeLessThan(50);
    page.remove();
    const search = page.querySelector<HTMLInputElement>('input[type=search]')!;
    expect(page.querySelector('.cheque-toolbar select')).toBeNull();
    const listSection = page.querySelector<HTMLElement>('section[aria-labelledby="deposit-list-title"]')!;
    expect(listSection.classList.contains('cheque-workflow')).toBeTrue();
    expect(listSection.contains(search)).toBeTrue();
    const cashboxSection = page.querySelector('#cashbox-cheques-title')!;
    expect(cashboxSection.textContent).toContain('Chèques en caisse (1)');
    expect(cashboxSection.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    search.value = 'dupont';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const details = page.querySelector<HTMLDetailsElement>('.deposit-row')!;
    expect(details.open).toBeTrue();
    expect(details.querySelectorAll('tbody tr').length).toBe(1);
    expect(details.querySelector('tbody')!.textContent).toContain('DUPONT Anne');
    expect(details.querySelector('tbody')!.textContent).not.toContain('TEST Jean');
    expect(page.querySelector('#cashbox-cheques-title')).not.toBeNull();

    search.value = 'bnp';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const deposited = Array.from(page.querySelectorAll<HTMLDetailsElement>('.deposit-row'))
      .find(row => row.querySelector('summary')?.textContent?.includes('REM-42'))!;
    expect(deposited.open).toBeTrue();
    expect(deposited.querySelector('tbody')!.textContent).toContain('TEST Jean');
    expect(deposited.querySelector('tbody')!.textContent).not.toContain('DUPONT Anne');
  });

  it('creates the accounting deposit only after every cheque reference is updated', async () => {
    const entries = [cheque('006', 30, 'TEMP_batch'), cheque('007', 20, 'TEMP_batch')];
    const component = Object.create(ChequeExplorerComponent.prototype) as ChequeExplorerComponent;
    const order: string[] = [];
    const bookService = jasmine.createSpyObj('BookService', ['update_book_entry', 'create_book_entry']);
    bookService.update_book_entry.and.callFake(async (entry: BookEntry) => {
      order.push(`update:${entry.id}:${entry.deposit_ref}`);
      return entry;
    });
    bookService.create_book_entry.and.callFake(async (entry: BookEntry) => {
      order.push('create-deposit');
      return entry;
    });
    Object.assign(component, {
      season: '2026/2027',
      deposits: buildChequeDeposits(entries, banks, () => true),
      pendingReferences: { TEMP_batch: 'REM-46' },
      processing: false,
      actionError: '',
      bookService,
      toastService: jasmine.createSpyObj('ToastService', ['showSuccess']),
    });

    await component.validateDeposit(component.pendingDeposits[0]);

    expect(order).toEqual([
      'update:006:REM-46',
      'update:007:REM-46',
      'create-deposit',
    ]);
    expect(bookService.create_book_entry.calls.mostRecent().args[0].amounts[FINANCIAL_ACCOUNT.BANK_debit]).toBe(50);
    expect(component.actionError).toBe('');
  });

  it('marks selected cheques for deposit only after all reference updates finish', async () => {
    const entries = [cheque('010', 12, ''), cheque('011', 18, '')];
    const component = Object.create(ChequeExplorerComponent.prototype) as ChequeExplorerComponent;
    const bookService = jasmine.createSpyObj('BookService', ['update_book_entry']);
    bookService.update_book_entry.and.resolveTo();
    Object.assign(component, {
      deposits: buildChequeDeposits(entries, banks, () => true),
      selectedChequeIds: new Set(entries.map(entry => entry.id)),
      processing: false,
      actionError: '',
      bookService,
      toastService: jasmine.createSpyObj('ToastService', ['showSuccess']),
    });

    await component.markSelectedForDeposit();

    expect(bookService.update_book_entry).toHaveBeenCalledTimes(2);
    expect(bookService.update_book_entry.calls.allArgs().map(([entry]: [BookEntry]) => entry.deposit_ref))
      .toEqual([jasmine.stringMatching(/^TEMP_/), jasmine.stringMatching(/^TEMP_/)]);
    expect(component.selectedChequeIds.size).toBe(0);
  });

  it('restores temporary references and does not create a deposit when an update fails', async () => {
    const entries = [cheque('008', 30, 'TEMP_batch'), cheque('009', 20, 'TEMP_batch')];
    const component = Object.create(ChequeExplorerComponent.prototype) as ChequeExplorerComponent;
    const bookService = jasmine.createSpyObj('BookService', ['update_book_entry', 'create_book_entry']);
    bookService.update_book_entry.and.returnValues(
      Promise.resolve(entries[0]),
      Promise.reject(new Error('offline')),
      Promise.resolve(entries[0]),
    );
    Object.assign(component, {
      season: '2026/2027',
      deposits: buildChequeDeposits(entries, banks, () => true),
      pendingReferences: { TEMP_batch: 'REM-47' },
      processing: false,
      actionError: '',
      bookService,
      toastService: jasmine.createSpyObj('ToastService', ['showSuccess']),
    });
    spyOn(console, 'error');

    await component.validateDeposit(component.pendingDeposits[0]);

    expect(bookService.create_book_entry).not.toHaveBeenCalled();
    expect(bookService.update_book_entry).toHaveBeenCalledTimes(3);
    expect(bookService.update_book_entry.calls.mostRecent().args[0].deposit_ref).toBe('TEMP_batch');
    expect(component.actionError).toContain('La validation a échoué');
  });
});