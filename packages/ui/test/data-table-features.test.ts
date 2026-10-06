import { render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  csvField,
  searchParamsToTableState,
  tableStateToSearchParams,
  toCsv,
  type TableUrlOptions,
} from '../src';
import DataTableFixture, { type Dish } from './fixtures/DataTableFixture.svelte';
import { expectAccessible } from './axe';

const dish = (
  id: string,
  name: string,
  category: string,
  price: string,
  available = true,
): Dish => ({
  id,
  name,
  category,
  price,
  available,
  added: '2026-10-01',
});

const ROWS: Dish[] = [
  dish('idli', 'Idli', 'Breakfast', '60.00'),
  dish('dosa', 'Masala dosa', 'Breakfast', '120.00'),
  dish('coffee', 'Filter coffee', 'Drinks', '35.00', false),
  dish('vada', 'Medu vada', 'Breakfast', '70.00'),
  dish('lassi', 'Sweet lassi', 'Drinks', '90.00'),
];

/** Bits UI opens menus and selects on pointerdown. */
async function press(target: Element) {
  // A menu that just closed releases Bits UI's body pointer lock asynchronously.
  document.body.style.removeProperty('pointer-events');
  await userEvent.setup().pointer({ keys: '[MouseLeft>]', target });
}

/**
 * jsdom has no layout, so Floating UI leaves the menu positioner hidden and
 * accessible names inside it compute empty: match items by their text.
 */
async function item(role: string, text: string): Promise<HTMLElement> {
  return waitFor(() => {
    const match = screen
      .queryAllByRole(role, { hidden: true })
      .find((el) => el.textContent?.trim() === text);
    if (!match) throw new Error(`No ${role} "${text}"`);
    return match;
  });
}

const bodyRows = () =>
  within(screen.getByRole('table', { name: 'Dishes' }))
    .getAllByRole('row')
    .filter((r) => r.closest('tbody'));

describe('url state', () => {
  const options: TableUrlOptions = {
    filters: {
      categoryId: 'select',
      tags: 'multi-select',
      price: 'number-range',
      added: 'date-range',
      isAvailable: 'boolean',
      name: 'text',
    },
    filterKeys: { categoryId: 'categoryId' },
    defaultPageSize: 50,
  };

  it('round-trips every part of a view', () => {
    const state = {
      globalFilter: 'dosa',
      sorting: [
        { id: 'price', desc: true },
        { id: 'name', desc: false },
      ],
      pagination: { pageIndex: 2, pageSize: 100 },
      columnVisibility: { category: false },
      columnFilters: [
        { id: 'categoryId', value: 'cat-1' },
        { id: 'tags', value: ['veg', 'a,b'] },
        { id: 'price', value: [10, undefined] },
        { id: 'added', value: ['2026-10-01', '2026-10-07'] },
        { id: 'isAvailable', value: false },
        { id: 'name', value: 'chai' },
      ],
    };
    const params = tableStateToSearchParams(state, options);
    expect(params.get('q')).toBe('dosa');
    expect(params.get('sort')).toBe('-price,name');
    expect(params.get('page')).toBe('3');
    expect(params.get('size')).toBe('100');
    expect(params.get('hide')).toBe('category');
    expect(params.get('categoryId')).toBe('cat-1');
    expect(params.get('f.price')).toBe('10..');
    expect(searchParamsToTableState(params, options)).toEqual(state);
  });

  it('leaves defaults out and keeps unrelated params', () => {
    const base = new URLSearchParams('tab=menu&page=4');
    const params = tableStateToSearchParams(
      {
        globalFilter: '',
        sorting: [],
        pagination: { pageIndex: 0, pageSize: 50 },
        columnVisibility: {},
        columnFilters: [],
      },
      options,
      base,
    );
    expect(params.toString()).toBe('tab=menu');
  });

  it('ignores malformed values and supports a prefix', () => {
    const prefixed = { ...options, prefix: 'm.' };
    const state = searchParamsToTableState(
      new URLSearchParams(
        'm.page=-3&m.size=abc&m.f.added=yesterday..2026-10-07&m.f.isAvailable=maybe',
      ),
      prefixed,
    );
    expect(state.pagination).toEqual({ pageIndex: 0, pageSize: 50 });
    expect(state.columnFilters).toEqual([{ id: 'added', value: [undefined, '2026-10-07'] }]);
  });
});

describe('csv', () => {
  it('quotes per RFC 4180 and keeps money text exact', () => {
    expect(csvField('Idli, 2 pcs')).toBe('"Idli, 2 pcs"');
    expect(csvField('He said "hot"')).toBe('"He said ""hot"""');
    expect(
      toCsv([
        ['Name', 'Price'],
        ['Filter coffee', '1234567.89'],
      ]),
    ).toBe('Name,Price\r\nFilter coffee,1234567.89');
  });
});

describe('DataTable', () => {
  it('renders a plain table with numeric columns right-aligned, and is accessible', async () => {
    render(DataTableFixture, { props: { rows: ROWS } });
    const table = screen.getByRole('table', { name: 'Dishes' });
    expect(bodyRows()).toHaveLength(5);
    const priceHeader = within(table).getByRole('columnheader', { name: 'Price' });
    expect(priceHeader).toHaveClass('text-right');
    expect(within(table).getByText('₹120.00').closest('td')).toHaveClass('tabular-nums');
    expect(screen.queryByRole('button', { name: /next page/i })).toBeNull();
    await expectAccessible();
  });

  it('sorts with aria-sort and announces it', async () => {
    render(DataTableFixture, { props: { rows: ROWS, features: { sorting: true } } });
    const header = screen.getByRole('columnheader', { name: /Price/ });
    expect(header).toHaveAttribute('aria-sort', 'none');
    await userEvent.click(within(header).getByRole('button', { name: /Price/ }));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(bodyRows()[0]).toHaveAccessibleName('Filter coffee');
    await userEvent.click(within(header).getByRole('button', { name: /Price/ }));
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(bodyRows()[0]).toHaveAccessibleName('Masala dosa');
    expect(screen.getByText('Sorted by Price, descending.')).toBeInTheDocument();
  });

  it('filters by column and global search, then clears from the no-results state', async () => {
    render(DataTableFixture, {
      props: { rows: ROWS, features: { columnFilters: true, globalFilter: true } },
    });
    await press(screen.getByLabelText('Category'));
    await userEvent.click(await item('option', 'Drinks'));
    expect(bodyRows()).toHaveLength(2);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), 'zzz');
    await waitFor(() =>
      expect(screen.getByText('Nothing matches these filters')).toBeInTheDocument(),
    );
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' }).at(-1)!);
    await waitFor(() => expect(bodyRows()).toHaveLength(5));
  });

  it('pages on the client with a readout and first/last', async () => {
    render(DataTableFixture, {
      props: { rows: ROWS, features: { pagination: { pageSizes: [2, 5] } } },
    });
    expect(bodyRows()).toHaveLength(2);
    expect(screen.getByText('1–2 of 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'First page' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Last page' }));
    expect(screen.getByText('5–5 of 5')).toBeInTheDocument();
    expect(screen.getByText('Page 3 of 3')).toBeInTheDocument();
    await expectAccessible();
  });

  it('server mode: reports state changes and keeps the selection across pages', async () => {
    const onChange = vi.fn();
    render(DataTableFixture, {
      props: {
        rows: ROWS,
        mode: 'server',
        features: { pagination: { pageSizes: [2] }, selection: true },
        onChange,
      },
    });
    expect(screen.getByText('1–2 of 5')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Idli' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ pagination: { pageIndex: 1, pageSize: 2 } }),
    );
    expect(bodyRows().map((r) => r.getAttribute('aria-label'))).toEqual([
      'Filter coffee',
      'Medu vada',
    ]);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Medu vada' }));
    expect(screen.getByTestId('bar')).toHaveTextContent('2:idli,vada');
    await userEvent.click(screen.getByRole('button', { name: 'Select all 5' }));
    expect(screen.getByTestId('bar')).toHaveTextContent('5:');
    await userEvent.click(
      within(screen.getByRole('region', { name: 'Selected rows' })).getByRole('button', {
        name: 'Clear',
      }),
    );
    expect(screen.queryByRole('region', { name: 'Selected rows' })).toBeNull();
  });

  it('Space on a focused row toggles its selection; PageDown moves focus', async () => {
    render(DataTableFixture, { props: { rows: ROWS, features: { selection: true } } });
    const first = bodyRows()[0]!;
    first.focus();
    await userEvent.keyboard(' ');
    expect(screen.getByRole('checkbox', { name: 'Select Idli' })).toBeChecked();
    await userEvent.keyboard('{PageDown}');
    expect(bodyRows().at(-1)).toHaveFocus();
  });

  it('row href gives one primary link per row, opened with Enter', async () => {
    render(DataTableFixture, { props: { rows: ROWS, href: true } });
    const link = screen.getByRole('link', { name: 'Masala dosa' });
    expect(link).toHaveAttribute('href', '/dishes/dosa');
    expect(link).toHaveAttribute('data-row-primary');
    await expectAccessible();
  });

  it('columns: hide from the menu, pin and resize by keyboard', async () => {
    render(DataTableFixture, {
      props: { rows: ROWS, features: { columnVisibility: true, pinning: true, resizing: true } },
    });
    await press(screen.getByRole('button', { name: 'Columns' }));
    await userEvent.click(await item('menuitemcheckbox', 'Category'));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('columnheader', { name: /Category/ })).toBeNull();

    await press(screen.getByRole('button', { name: 'Name column options' }));
    await userEvent.click(await item('menuitem', 'Pin to the left'));
    const name = screen.getByRole('columnheader', { name: /Name/ });
    expect(name).toHaveStyle({ position: 'sticky' });

    const handle = screen.getByRole('separator', { name: 'Resize Price' });
    const before = Number(handle.getAttribute('aria-valuenow'));
    handle.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(Number(handle.getAttribute('aria-valuenow'))).toBe(before + 10);
  });

  it('expands a detail panel and sub-rows', async () => {
    const first = render(DataTableFixture, {
      props: { rows: ROWS, expandable: true, features: { expanding: true } },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Expand Idli' }));
    expect(screen.getByTestId('detail')).toHaveTextContent('Details for Idli');
    expect(screen.getByRole('button', { name: 'Collapse Idli' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    first.unmount();
    const nested = [
      {
        ...dish('combo', 'Breakfast combo', 'Breakfast', '150.00'),
        children: [ROWS[0]!, ROWS[1]!],
      },
    ];
    render(DataTableFixture, {
      props: { rows: nested, subRows: true, features: { expanding: true } },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Expand Breakfast combo' }));
    expect(screen.getAllByRole('row', { name: 'Masala dosa' })[0]).toHaveAttribute(
      'data-depth',
      '1',
    );
  });

  it('groups rows with an aggregate', async () => {
    render(DataTableFixture, {
      props: { rows: ROWS, features: { grouping: true }, initialState: { grouping: ['category'] } },
    });
    expect(screen.getByRole('button', { name: 'Expand group Breakfast' })).toBeInTheDocument();
    expect(screen.getByText('3 items')).toBeInTheDocument();
  });

  it('row actions menu', async () => {
    const onRemove = vi.fn();
    render(DataTableFixture, { props: { rows: ROWS, actions: true, onRemove } });
    await press(screen.getByRole('button', { name: 'Actions for Medu vada' }));
    await userEvent.click(await item('menuitem', 'Remove'));
    expect(onRemove).toHaveBeenCalledWith('vada');
  });

  it('states: loading skeleton, error with retry, teaching empty', async () => {
    const onRetry = vi.fn();
    const { unmount } = render(DataTableFixture, { props: { rows: ROWS, status: 'loading' } });
    expect(screen.getByText('Loading Dishes…')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(8);
    unmount();
    const second = render(DataTableFixture, { props: { rows: ROWS, status: 'error', onRetry } });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
    second.unmount();
    render(DataTableFixture, { props: { rows: [] } });
    expect(screen.getByText('No dishes yet')).toBeInTheDocument();
    await expectAccessible();
  });

  it('virtual rows keep table semantics with a row count', () => {
    const many = Array.from({ length: 500 }, (_, i) =>
      dish(`d${i}`, `Dish ${i}`, 'Drinks', `${i}.00`),
    );
    render(DataTableFixture, { props: { rows: many, virtual: true } });
    const table = screen.getByRole('table', { name: 'Dishes' });
    expect(table).toHaveAttribute('aria-rowcount', '501');
    expect(bodyRows().filter((r) => r.getAttribute('aria-hidden') !== 'true').length).toBeLessThan(
      60,
    );
  });
});
