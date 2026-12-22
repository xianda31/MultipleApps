import { ExpenseAndRevenueDetailsComponent } from './expense-and-revenue-details.component';

describe('ExpenseAndRevenueDetailsComponent detail calculations', () => {
  let component: ExpenseAndRevenueDetailsComponent;

  beforeEach(() => {
    component = Object.create(ExpenseAndRevenueDetailsComponent.prototype);
    component.key = 'R01';
    component.rows = [
      { id: 'entry-1:0', book_entry_id: 'entry-1', date: '2026-01-10', label: 'Cotisation hiver', tag: 'PAF tournoi', amount: 20 },
      { id: 'entry-2:0', book_entry_id: 'entry-2', date: '2026-02-10', label: 'Cotisation été', member: 'DUPONT', amount: 30 },
      { id: 'entry-3:0', book_entry_id: 'entry-3', date: '2026-02-15', label: 'Remboursement', productCodes: '#REMBOURSEMENT', amount: -5 }
    ];
    component.selectedRowIds = new Set();
    component.sortColumn = 'date';
    component.sortDirection = 1;
    component.filters = { date: '', label: '', productCodes: '', tag: '', amount: '' };
    component.mobileFilter = '';
  });

  it('totals only selected rows', () => {
    component.toggleRow('entry-1:0');
    component.toggleRow('entry-3:0');

    expect(component.selectedAmount).toBe(15);
  });

  it('totals only visible selections while preserving hidden checkboxes', () => {
    component.toggleRow('entry-1:0');
    component.toggleRow('entry-3:0');
    component.filters.label = 'Cotisation';

    expect(component.visibleAmount).toBe(20);
    expect(component.selectedAmount).toBe(20);
    expect(component.visibleSelectedCount).toBe(1);

    component.filters.label = 'DUPONT';

    expect(component.visibleAmount).toBe(30);
    expect(component.selectedAmount).toBe(0);
    expect(component.visibleSelectedCount).toBe(0);
    expect(component.allVisibleSelected).toBeFalse();

    component.filters.label = 'absent';
    expect(component.visibleAmount).toBe(0);
    expect(component.selectedAmount).toBe(0);

    component.clearFilters();
    expect(component.selectedAmount).toBe(15);
    expect(component.visibleSelectedCount).toBe(2);

    component.clearSelection();
    expect(component.selectedAmount).toBe(0);
  });

  it('selects and deselects all rows', () => {
    component.toggleVisibleRows();
    expect(component.selectedRowIds).toEqual(new Set(['entry-1:0', 'entry-2:0', 'entry-3:0']));
    expect(component.allVisibleSelected).toBeTrue();

    component.toggleVisibleRows();
    expect(component.selectedRowIds.size).toBe(0);
  });

  it('displays the member instead of a redundant operation label', () => {
    expect(component.displayLabel(component.rows[1])).toBe('DUPONT');
    expect(component.displayLabel(component.rows[0])).toBe('Cotisation hiver');
  });

  it('filters and sorts the visible rows by column', () => {
    component.sortBy('amount');
    component.sortBy('amount');

    expect(component.visibleRows.map(row => row.id)).toEqual(['entry-2:0', 'entry-1:0', 'entry-3:0']);

    component.filters.label = 'DUP';
    expect(component.visibleRows.map(row => row.id)).toEqual(['entry-2:0']);

    component.clearFilters();
    component.filters.productCodes = 'remb';
    expect(component.visibleRows.map(row => row.id)).toEqual(['entry-3:0']);
  });

  it('selects only the currently visible rows', () => {
    component.filters.label = 'DUPONT';
    component.toggleVisibleRows();

    expect(component.selectedRowIds).toEqual(new Set(['entry-2:0']));
    expect(component.selectedAmount).toBe(30);
  });
});
