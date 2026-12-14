import { ExpenseAndRevenueDetailsComponent } from './expense-and-revenue-details.component';

describe('ExpenseAndRevenueDetailsComponent detail calculations', () => {
  let component: ExpenseAndRevenueDetailsComponent;

  beforeEach(() => {
    component = Object.create(ExpenseAndRevenueDetailsComponent.prototype);
    component.key = 'R01';
    component.rows = [
      { id: 'entry-1:0', book_entry_id: 'entry-1', date: '2026-01-10', label: 'Cotisation hiver', tag: 'PAF tournoi', amount: 20 },
      { id: 'entry-2:0', book_entry_id: 'entry-2', date: '2026-02-10', label: 'Cotisation été', member: 'DUPONT', amount: 30 },
      { id: 'entry-3:0', book_entry_id: 'entry-3', date: '2026-02-15', label: 'Remboursement', amount: -5 }
    ];
    component.selectedRowIds = new Set();
  });

  it('totals only selected rows', () => {
    component.toggleRow('entry-1:0');
    component.toggleRow('entry-3:0');

    expect(component.selectedAmount).toBe(15);
  });

  it('selects and deselects all rows', () => {
    component.toggleVisibleRows();
    expect(component.selectedRowIds).toEqual(new Set(['entry-1:0', 'entry-2:0', 'entry-3:0']));
    expect(component.allVisibleSelected).toBeTrue();

    component.toggleVisibleRows();
    expect(component.selectedRowIds.size).toBe(0);
  });
});
