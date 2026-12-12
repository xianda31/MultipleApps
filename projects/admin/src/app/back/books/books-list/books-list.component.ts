import { CommonModule } from '@angular/common';
import { Component, ElementRef, HostListener, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BackNavigationService } from '../../services/back-navigation.service';
import { BookEntry } from '../../../common/interfaces/accounting.interface';
import { SystemDataService } from '../../../common/services/system-data.service';
import { BookService, Fields } from '../../services/book.service';
import { of } from 'rxjs';
import { BooksExportExcelService } from '../books-export-excel.service';
import { TransactionService } from '../../services/transaction.service';
import { NgbModal, NgbTooltipModule } from '@ng-bootstrap/ng-bootstrap';
import { GetConfirmationComponent } from '../../../common/modals/get-confirmation.component';
import { InvoiceSelectComponent } from '../invoice-select/invoice-select';
import { InvoiceService } from '../../../common/services/invoice.service';
import { ToastService } from '../../../common/services/toast.service';
import { GroupService } from '../../../common/authentification/group.service';
import { Group_names, Group_priorities } from '../../../common/authentification/group.interface';

@Component({
  selector: 'app-books-list',
  standalone: true,
  imports: [CommonModule, FormsModule, NgbTooltipModule],
  templateUrl: './books-list.component.html',
  styleUrl: './books-list.component.scss'
})
export class BooksListComponent {
  @ViewChild('tableScroll') tableScroll?: ElementRef<HTMLElement>;

  slice_start!: number; // pour le slice des opérations

  loaded: boolean = false;
  season: string = '';
  book_entries!: BookEntry[];
  truncature = '1.2-2';  // '1.0-0';// '1.2-2';  //
  isMobilePortrait: boolean = false;
  canDeleteEntries = false;
  private scrollPositionToRestore: number | null = null;
  constructor(
    private bookService: BookService,
    private transactionService: TransactionService,
    private systemDataService: SystemDataService,
    private exportExcelService: BooksExportExcelService,
    private backNavigationService: BackNavigationService,
    private modalService: NgbModal,
    private invoiceService: InvoiceService,
    private toastService: ToastService,
    private groupService: GroupService,

  ) {
  }

  @HostListener('window:resize')
  onResize() {
    this.checkMobilePortrait();
  }

  checkMobilePortrait() {
    this.isMobilePortrait = window.innerWidth < 600 || window.innerHeight > window.innerWidth;
  }

  ngOnInit() {
    this.groupService.getUserAccreditation().then(
      accreditation => this.canDeleteEntries = accreditation.level >= Group_priorities[Group_names.System],
    ).catch(error => {
      console.error('[BooksList] Unable to load deletion permission', error);
      this.toastService.showError('Droits comptables', 'Impossible de vérifier le droit de suppression.');
    });
    this.scrollPositionToRestore = this.backNavigationService.takeBooksListScrollPosition();
    this.slice_start = this.bookService.get_slice_back();
    this.loaded = false;
    this.checkMobilePortrait();
    this.systemDataService.get_configuration().subscribe(
      (conf) => { this.season = conf.season!; }
    );


    this.bookService.list_book_entries()
      .subscribe(
        (book_entries) => {
          this.book_entries = [...book_entries];
          this.apply_sorts();
          this.loaded = true;
          this.restoreScrollPosition();
        }),
      (err: any) => {
        console.error('Error loading book entries:', err);
        this.loaded = true; // still loaded, but no entries
        return of([]);
      }

  }

  exportExcel() {
    this.exportExcelService.downloadToExcel();
  }

  total_amount(entry: BookEntry): number {
    return this.bookService.get_total_amount(entry);
  }


  get criterias(): Set<Fields> { return this.bookService.get_criterias(); }
  get sort_directions(): { [key in Fields]: number } { return this.bookService.get_sort_directions(); }
  
  sort_clear() {
    this.bookService.clear_criterias();
    this.book_entries = this.bookService.get_book_entries();
  }

  sort_by(selected: Fields) {
    this.bookService.add_criteria(selected);
    this.bookService.set_sort_direction(selected, -this.sort_directions[selected]);
    this.apply_sorts();
  }

  private apply_sorts() {
    Array.from(this.criterias).reverse().forEach((criteria) => {

      switch (criteria) {
        case 'date':
          this.book_entries.sort((a, b) => {
            if (a.date < b.date) return -this.sort_directions[criteria];
            if (a.date > b.date) return this.sort_directions[criteria];
            return 0;
          });
          break;
        case 'classe':
          this.book_entries.sort((a, b) => {
            if (this.class_label(a) < this.class_label(b)) return -this.sort_directions[criteria];
            if (this.class_label(a) > this.class_label(b)) return this.sort_directions[criteria];
            return 0;
          });
          break;
        case 'transaction':
          this.book_entries.sort((a, b) => {
            if (this.transaction_label(a) < this.transaction_label(b)) return -this.sort_directions[criteria];
            if (this.transaction_label(a) > this.transaction_label(b)) return this.sort_directions[criteria];
            return 0;
          });
          break;
        case 'montant':
          this.book_entries.sort((a, b) => {
            if (this.bookService.get_total_amount(a) < this.bookService.get_total_amount(b)) return -this.sort_directions[criteria];
            if (this.bookService.get_total_amount(a) > this.bookService.get_total_amount(b)) return this.sort_directions[criteria];
            return 0;
          });
          break;
        case 'tag':
          this.book_entries.sort((a, b) => {
            if ((a.tag ?? '') < (b.tag ?? '')) return -this.sort_directions[criteria];
            if ((a.tag ?? '') > (b.tag ?? '')) return this.sort_directions[criteria];
            return 0;
          });
          break;
        case 'invoice':
          this.book_entries = this.book_entries.filter(entry => this.invoice_required(entry));
          break;
      }
    });
  }



  transaction_label(book_entry: BookEntry): string {
    return this.transactionService.get_entry_label(book_entry);
  }

  class_label(book_entry: BookEntry): string {
    let transaction = this.transactionService.get_transaction(book_entry.transaction_id);
    if (transaction === undefined) {
      console.log('oops , there is a problem', book_entry);
      return '???';
    }
    return transaction.class;
  }


  show_book_entry(book_entry_id: string) {
    this.backNavigationService.rememberBooksListScrollPosition(
      this.tableScroll?.nativeElement.scrollTop ?? 0
    );
    this.backNavigationService.goToBooksEditorFull(book_entry_id);
  }

  private restoreScrollPosition(): void {
    if (this.scrollPositionToRestore === null) return;

    const scrollTop = this.scrollPositionToRestore;
    this.scrollPositionToRestore = null;
    setTimeout(() => {
      if (this.tableScroll) {
        this.tableScroll.nativeElement.scrollTop = scrollTop;
      }
    });
  }

  async delete_book_entry(book_entry: BookEntry) {
    if (!this.canDeleteEntries) {
      this.toastService.showWarning('Suppression non autorisée', 'La suppression des écritures est réservée au Système.');
      return;
    }

    const modalRef = this.modalService.open(GetConfirmationComponent, { centered: true });
    modalRef.componentInstance.title = 'Confirmer la suppression';
    modalRef.componentInstance.subtitle = `Êtes-vous sûr de vouloir supprimer cette écriture comptable du ${book_entry.date} d'un montant de ${this.total_amount(book_entry).toFixed(2)} € ? Cette action est irréversible.`;
    modalRef.componentInstance.message = '';
    modalRef.componentInstance.confirmLabel = 'Supprimer';
    modalRef.componentInstance.cancelLabel = 'Annuler';
    modalRef.componentInstance.confirmButtonClass = 'btn-danger';
    modalRef.componentInstance.cancelButtonClass = 'btn-secondary';
    modalRef.result.then(async (answer: boolean) => {
      if (answer) {
        await this.bookService.delete_book_entry(book_entry);
      }
    });
  }

  toggle_slice() {
    this.slice_start = this.bookService.toggle_slice();
  }

  backward_slice() {
    this.slice_start = this.bookService.backward_slice();
  }


  download_invoice_pdf(filename: string) {
    this.invoiceService.download_invoice(filename, this.season);
   }

  invoice_required(entry: BookEntry): boolean {
    return this.transactionService.get_transaction(entry.transaction_id)?.invoice_required ?? false;
  }

  add_invoice_ref(entry: BookEntry) {
    const modalRef = this.modalService.open(InvoiceSelectComponent, { size: 'lg' });
    modalRef.componentInstance.directory = this.season;
    modalRef.componentInstance.invoiceSelected.subscribe(async (filename: string) => {
      try {
        modalRef.close();
        await this.bookService.update_book_entry_documentation({ ...entry, invoice_ref: filename });
        this.toastService.showSuccess('Référence facture', 'la référence de la facture a été ajoutée à l\'écriture');
      } catch (err) {
        console.error('Error updating book entry with invoice ref:', err);
        this.toastService.showError('Référence facture', 'Une erreur est survenue lors de l\'ajout de la référence de la facture à l\'écriture');
      }
    });
  }

}
