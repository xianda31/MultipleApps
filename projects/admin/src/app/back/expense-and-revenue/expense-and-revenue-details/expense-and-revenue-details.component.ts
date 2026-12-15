import { Component } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Revenue_and_expense_definition } from '../../../common/interfaces/system-conf.interface';
import { CommonModule, Location } from '@angular/common';
import { SystemDataService } from '../../../common/services/system-data.service';
import { BookService } from '../../services/book.service';
import { Revenue, Expense } from '../../../common/interfaces/accounting.interface';
import { combineLatest, tap, switchMap } from 'rxjs';
import { BackNavigationService } from '../../services/back-navigation.service';
import { BackComponent } from '../../../common/loc-back/loc-back.component';

interface AccountDetailRow {
  id: string;
  book_entry_id: string;
  date: string;
  label: string;
  tag?: string;
  member?: string;
  amount: number;
}

@Component({
  selector: 'app-expense-and-revenue-details',
  standalone: true,
  imports: [CommonModule, BackComponent],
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

  truncature = '1.2-2';

  constructor(
    private route: ActivatedRoute,
    private bookService: BookService,
    private systemDataService: SystemDataService,
    private location: Location,
    private backNavigationService: BackNavigationService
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
    return this.rows.reduce(
      (total, row) => this.selectedRowIds.has(row.id) ? total + row.amount : total,
      0
    );
  }

  get allVisibleSelected(): boolean {
    return this.rows.length > 0 && this.rows.every(row => this.selectedRowIds.has(row.id));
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
    for (const row of this.rows) {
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
      amount: entry.values[this.key] || 0
    })).sort((left, right) => left.date.localeCompare(right.date));
  }
}
