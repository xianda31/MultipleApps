import { ComponentFixture, TestBed } from '@angular/core/testing';
import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { GroupService } from '../../../common/authentification/group.service';
import { Group_names, Group_priorities } from '../../../common/authentification/group.interface';
import { BookEntry, TRANSACTION_ID } from '../../../common/interfaces/accounting.interface';
import { SystemDataService } from '../../../common/services/system-data.service';
import { ToastService } from '../../../common/services/toast.service';
import { InvoiceService } from '../../../common/services/invoice.service';
import { BookService } from '../../services/book.service';
import { TransactionService } from '../../services/transaction.service';
import { BackNavigationService } from '../../services/back-navigation.service';
import { BooksExportExcelService } from '../books-export-excel.service';
import { BooksListComponent } from './books-list.component';

describe('BooksListComponent permissions', () => {
  let fixture: ComponentFixture<BooksListComponent>;
  let groupService: jasmine.SpyObj<GroupService>;
  let bookService: jasmine.SpyObj<BookService>;
  let modalService: jasmine.SpyObj<NgbModal>;
  const entry: BookEntry = {
    id: 'sale', season: '2026/2027', date: '2026-10-03',
    transaction_id: TRANSACTION_ID.achat_adhérent_par_virement,
    amounts: {}, operations: [{ label: 'Vente', values: { ADH: 30 } }],
  };

  beforeEach(async () => {
    registerLocaleData(localeFr);
    groupService = jasmine.createSpyObj('GroupService', ['getUserAccreditation']);
    bookService = jasmine.createSpyObj('BookService', [
      'get_slice_back', 'list_book_entries', 'get_criterias', 'get_sort_directions', 'get_total_amount', 'delete_book_entry',
    ]);
    bookService.get_slice_back.and.returnValue(-15);
    bookService.list_book_entries.and.returnValue(of([entry]));
    bookService.get_criterias.and.returnValue(new Set());
    bookService.get_total_amount.and.returnValue(30);
    modalService = jasmine.createSpyObj('NgbModal', ['open']);
    await TestBed.configureTestingModule({
      imports: [BooksListComponent],
      providers: [
        { provide: GroupService, useValue: groupService },
        { provide: BookService, useValue: bookService },
        { provide: NgbModal, useValue: modalService },
        { provide: SystemDataService, useValue: { get_configuration: () => of({ season: '2026/2027' }) } },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['showWarning', 'showError']) },
        { provide: TransactionService, useValue: {
          get_entry_label: () => 'VIREMENT',
          get_transaction: () => ({ class: 'vente', invoice_required: false }),
        } },
        { provide: BackNavigationService, useValue: { takeBooksListScrollPosition: () => null } },
        { provide: BooksExportExcelService, useValue: {} },
        { provide: InvoiceService, useValue: {} },
      ],
    }).compileComponents();
  });

  async function render(group: Group_names) {
    groupService.getUserAccreditation.and.resolveTo({ group_name: group, level: Group_priorities[group], icon: 'bi bi-person' });
    fixture = TestBed.createComponent(BooksListComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('lets Administrators consult the journal but blocks deletion even through a direct call', async () => {
    await render(Group_names.Admin);
    expect(fixture.nativeElement.textContent).toContain('Vente');
    expect(fixture.nativeElement.querySelector('.bi-eye')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.bi-trash3')).toBeNull();
    await fixture.componentInstance.delete_book_entry(entry);
    expect(modalService.open).not.toHaveBeenCalled();
    expect(bookService.delete_book_entry).not.toHaveBeenCalled();
  });

  it('preserves confirmed deletion for System users', async () => {
    await render(Group_names.System);
    expect(fixture.nativeElement.querySelector('.bi-trash3')).not.toBeNull();
    modalService.open.and.returnValue(jasmine.createSpyObj<NgbModalRef>('NgbModalRef', ['close', 'dismiss'], {
      componentInstance: {}, result: Promise.resolve(true),
    }));
    await fixture.componentInstance.delete_book_entry(entry);
    await fixture.whenStable();
    expect(bookService.delete_book_entry).toHaveBeenCalledOnceWith(entry);
  });
});
