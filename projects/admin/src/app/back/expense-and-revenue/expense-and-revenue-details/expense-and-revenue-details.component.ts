import { Component } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Revenue_and_expense_definition } from '../../../common/interfaces/system-conf.interface';
import { CommonModule, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SystemDataService } from '../../../common/services/system-data.service';
import { BookService } from '../../services/book.service';
import { Revenue, Expense } from '../../../common/interfaces/accounting.interface';
import { combineLatest, tap, switchMap } from 'rxjs';
import { BackNavigationService } from '../../services/back-navigation.service';
import { BackComponent } from '../../../common/loc-back/loc-back.component';
import { ExcelService } from '../../services/excel.service';

interface AccountDetailRow {
  id: string;
  book_entry_id: string;
  date: string;
  label: string;
  tag?: string;
  member?: string;
  productCodes?: string;
  amount: number;
}

type SortColumn = 'date' | 'label' | 'productCodes' | 'tag' | 'amount';

@Component({
  selector: 'app-expense-and-revenue-details',
  standalone: true,
  imports: [CommonModule, FormsModule, BackComponent],
  templateUrl: './expense-and-revenue-details.component.html',
  styleUrl: './expense-and-revenue-details.component.scss'
})
export class ExpenseAndRevenueDetailsComponent {
  key: string = '';
  type: string = '';
  title: string = '';

  revenue_definitions: Revenue_and_expense_definition[] = [];
  expense_definitions: Revenue_and_expense_definition[] = [];
  total_amount = 0;

  revenues: Revenue[] = [];
  expenses: Expense[] = [];
  rows: AccountDetailRow[] = [];
  selectedRowIds = new Set<string>();
  sortColumn: SortColumn = 'date';
  sortDirection: 1 | -1 = 1;
  filters: Record<SortColumn, string> = {
    date: '',
    label: '',
    productCodes: '',
    tag: '',
    amount: ''
  };
  mobileFilter = '';

  truncature = '1.2-2';

  constructor(
    private route: ActivatedRoute,
    private bookService: BookService,
    private systemDataService: SystemDataService,
    private location: Location,
    private backNavigationService: BackNavigationService,
    private excelService: ExcelService
  ) { }

  ngOnInit(): void {

    this.systemDataService.get_configuration().pipe(
      tap((conf) => {
        this.revenue_definitions = conf.revenue_and_expense_tree.revenues;
        this.expense_definitions = conf.revenue_and_expense_tree.expenses;
      }),
      switchMap(() => combineLatest([this.route.queryParams, this.bookService.list_book_entries()]))
    )
      .subscribe(([params, book_entries]) => {
        this.type = params['type'];
        this.key = params['key'];
        this.clearSelection();

        if (this.type === 'revenue') {
          this.title = this.revenue_definitions.find(c => c.key === this.key)?.description || '';
          this.revenues = this.bookService.get_revenues().filter(revenue => Object.keys(revenue.values).includes(this.key));
          this.total_amount = this.revenues.reduce((acc, revenue) => acc + (revenue.values[this.key] || 0), 0);
          this.rows = this.createRows(this.revenues);
        } else if (this.type === 'expense') {
          this.title = this.expense_definitions.find(c => c.key === this.key)?.description || '';
          this.expenses = this.bookService.get_expenses().filter(expense => Object.keys(expense.values).includes(this.key));
          this.total_amount = this.expenses.reduce((acc, expense) => acc + (expense.values[this.key] || 0), 0);
          this.rows = this.createRows(this.expenses);
        }
      });
  }

  get selectedAmount(): number {
    return this.visibleRows.reduce(
      (total, row) => this.selectedRowIds.has(row.id) ? total + row.amount : total,
      0
    );
  }

  get visibleAmount(): number {
    return this.visibleRows.reduce((total, row) => total + row.amount, 0);
  }

  get visibleSelectedCount(): number {
    return this.visibleRows.filter(row => this.selectedRowIds.has(row.id)).length;
  }

  get allVisibleSelected(): boolean {
    const visibleRows = this.visibleRows;
    return visibleRows.length > 0 && visibleRows.every(row => this.selectedRowIds.has(row.id));
  }

  get visibleRows(): AccountDetailRow[] {
    const mobileNeedle = this.normalize(this.mobileFilter);
    const filteredRows = this.rows.filter(row => {
      if (!this.matchesFilter(this.displayedDate(row), this.filters.date)
        || !this.matchesFilter(this.displayLabel(row), this.filters.label)
        || !this.matchesFilter(row.productCodes, this.filters.productCodes)
        || !this.matchesFilter(row.tag, this.filters.tag)
        || !this.matchesFilter(this.displayedAmount(row), this.filters.amount)) {
        return false;
      }

      return !mobileNeedle || this.normalize([
        this.displayedDate(row),
        this.displayLabel(row),
        row.productCodes ?? '',
        row.tag ?? '',
        this.displayedAmount(row)
      ].join(' ')).includes(mobileNeedle);
    });

    return filteredRows.sort((left, right) => {
      let comparison = 0;
      switch (this.sortColumn) {
        case 'amount':
          comparison = left.amount - right.amount;
          break;
        case 'date':
          comparison = left.date.localeCompare(right.date);
          break;
        case 'label':
          comparison = this.displayLabel(left).localeCompare(this.displayLabel(right), 'fr', { sensitivity: 'base' });
          break;
        case 'productCodes':
          comparison = (left.productCodes ?? '').localeCompare(right.productCodes ?? '', 'fr', { sensitivity: 'base' });
          break;
        case 'tag':
          comparison = (left.tag ?? '').localeCompare(right.tag ?? '', 'fr', { sensitivity: 'base' });
          break;
      }
      return comparison * this.sortDirection;
    });
  }

  get hasFilters(): boolean {
    return Boolean(this.mobileFilter) || Object.values(this.filters).some(Boolean);
  }

  displayLabel(row: AccountDetailRow): string {
    return row.member?.trim() || row.label?.trim() || '—';
  }

  toggleRow(rowId: string): void {
    if (this.selectedRowIds.has(rowId)) {
      this.selectedRowIds.delete(rowId);
    } else {
      this.selectedRowIds.add(rowId);
    }
    this.selectedRowIds = new Set(this.selectedRowIds);
  }

  toggleVisibleRows(): void {
    const selected = !this.allVisibleSelected;
    for (const row of this.visibleRows) {
      if (selected) {
        this.selectedRowIds.add(row.id);
      } else {
        this.selectedRowIds.delete(row.id);
      }
    }
    this.selectedRowIds = new Set(this.selectedRowIds);
  }

  clearSelection(): void {
    this.selectedRowIds = new Set();
  }

  sortBy(column: SortColumn): void {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 1 ? -1 : 1;
    } else {
      this.sortColumn = column;
      this.sortDirection = 1;
    }
  }

  sortIcon(column: SortColumn): string {
    if (this.sortColumn !== column) return 'bi-arrow-down-up';
    return this.sortDirection === 1 ? 'bi-sort-up' : 'bi-sort-down';
  }

  clearFilters(): void {
    this.filters = { date: '', label: '', productCodes: '', tag: '', amount: '' };
    this.mobileFilter = '';
  }

  exportVisibleRows(): void {
    const headers = ['Date', 'Bénéficiaire / Libellé', 'Codes produit', 'Commentaire', `Montant ${this.key}`];
    const data = this.visibleRows.map(row => ({
      Date: this.displayedDate(row),
      'Bénéficiaire / Libellé': this.displayLabel(row),
      'Codes produit': row.productCodes ?? '',
      Commentaire: row.tag ?? '',
      [`Montant ${this.key}`]: row.amount
    }));

    this.excelService.generateExcel_withHeader(
      headers,
      data,
      `compte-${this.key}-${this.type}`
    );
  }

  show_book_entry(book_entry_id: string) {
    this.backNavigationService.goToBooksEditorFull(book_entry_id);
  }

  back_to_parent_page() {
    this.location.back();
  }

  private createRows(entries: Array<Revenue | Expense>): AccountDetailRow[] {
    return entries.map((entry, index) => ({
      id: `${entry.book_entry_id}:${index}`,
      book_entry_id: entry.book_entry_id,
      date: entry.date,
      label: entry.label,
      tag: entry.tag,
      member: entry.member,
      productCodes: entry.productCodes,
      amount: entry.values[this.key] || 0
    })).sort((left, right) => left.date.localeCompare(right.date));
  }

  private matchesFilter(value: string | undefined, filter: string): boolean {
    return !filter || this.normalize(value).includes(this.normalize(filter));
  }

  private normalize(value: string | undefined): string {
    return (value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('fr');
  }

  private displayedDate(row: AccountDetailRow): string {
    const [year, month, day] = row.date.split('-');
    return year && month && day ? `${day}/${month}/${year}` : row.date;
  }

  private displayedAmount(row: AccountDetailRow): string {
    return row.amount.toLocaleString('fr-FR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }
}
