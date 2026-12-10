import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type Column } from './data-table';
import { TablePagination } from './table-pagination';
import { TooltipProvider } from './tooltip';

interface Row {
  id: string;
  name: string;
  count: number;
}
const rows: Row[] = [
  { id: '1', name: 'Alpha', count: 3 },
  { id: '2', name: 'Beta', count: 5 },
];
const columns: Column<Row>[] = [
  { key: 'name', header: 'Name', sortKey: 'name', cell: (r) => r.name },
  { key: 'count', header: 'Count', align: 'right', cell: (r) => r.count },
];

describe('DataTable', () => {
  it('renders rows and a caption', () => {
    render(<DataTable caption="Things" rows={rows} rowKey={(r) => r.id} columns={columns} />);
    const table = screen.getByRole('table', { name: 'Things' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('Beta')).toBeInTheDocument();
  });

  it('shows skeleton rows while loading and the empty state when there are no rows', () => {
    const { rerender, container } = render(<DataTable rows={undefined} loading rowKey={(r: Row) => r.id} columns={columns} empty={<p>Nothing here</p>} />);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(screen.queryByText('Nothing here')).not.toBeInTheDocument();
    rerender(<DataTable rows={[]} rowKey={(r: Row) => r.id} columns={columns} empty={<p>Nothing here</p>} />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('toggles server-side sorting and exposes aria-sort', async () => {
    const onSortChange = vi.fn();
    const { rerender } = render(<DataTable rows={rows} rowKey={(r) => r.id} columns={columns} sort={{ sortBy: 'name', sortOrder: 'asc' }} onSortChange={onSortChange} />);
    expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute('aria-sort', 'ascending');
    await userEvent.setup().click(screen.getByRole('button', { name: /Name/ }));
    expect(onSortChange).toHaveBeenCalledWith({ sortBy: 'name', sortOrder: 'desc' });
    rerender(<DataTable rows={rows} rowKey={(r) => r.id} columns={columns} sort={{ sortBy: 'name', sortOrder: 'desc' }} onSortChange={onSortChange} />);
    expect(screen.getByRole('columnheader', { name: /Name/ })).toHaveAttribute('aria-sort', 'descending');
    expect(screen.queryByRole('button', { name: /Count/ })).not.toBeInTheDocument();
  });

  it('activates rows with click and Enter', async () => {
    const onRowClick = vi.fn();
    render(<DataTable rows={rows} rowKey={(r) => r.id} columns={columns} onRowClick={onRowClick} />);
    const user = userEvent.setup();
    await user.click(screen.getByText('Alpha'));
    screen.getByText('Beta').closest('tr')!.focus();
    await user.keyboard('{Enter}');
    expect(onRowClick.mock.calls.map((c) => (c[0] as Row).id)).toEqual(['1', '2']);
  });
});

describe('TablePagination', () => {
  const renderPager = (page: number, onPageChange = vi.fn()) =>
    render(
      <TooltipProvider>
        <TablePagination meta={{ page, pageSize: 20, total: 45, totalPages: 3 }} onPageChange={onPageChange} />
      </TooltipProvider>,
    );

  it('shows the range and disables previous on the first page', async () => {
    const onPageChange = vi.fn();
    renderPager(1, onPageChange);
    expect(screen.getByText('1–20 of 45')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('disables next on the last page and clamps the range', () => {
    renderPager(3);
    expect(screen.getByText('41–45 of 45')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('renders nothing for an empty result', () => {
    const { container } = render(<TablePagination meta={{ page: 1, pageSize: 20, total: 0, totalPages: 0 }} onPageChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
