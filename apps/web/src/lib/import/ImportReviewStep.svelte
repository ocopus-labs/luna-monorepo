<script lang="ts">
  import type { ImportDryRun, ImportRow } from '@ocopus/client-core';
  import type { ImportEntity } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Cell,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    Section,
    countText,
    createDataTable,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import ImportNotices from './ImportNotices.svelte';
  import { resultLabel, rowDetails } from './labels';

  /**
   * RX-16 step 3: the dry run. Nothing is saved yet: the summary counts what
   * the file will create, change and leave alone, and the money it brings in
   * (opening stock at cost, opening balances); the rows that need fixing
   * come first in the table and download as a file to fix.
   */
  interface Props {
    entity: ImportEntity;
    dry: ImportDryRun;
    tenant: string;
    busy: boolean;
    onBack: () => void;
    onStart: () => void;
    onDownloadErrors: () => void;
  }

  let { entity, dry, tenant, busy, onBack, onStart, onDownloadErrors }: Props = $props();

  const writes = $derived(dry.counts.create + dry.counts.update);
  const money = $derived(
    entity === 'stock'
      ? { label: m.import_stock_value(), amount: dry.totals.stockValue }
      : entity === 'suppliers'
        ? { label: m.import_balance_payable(), amount: dry.totals.balance }
        : entity === 'customers'
          ? { label: m.import_balance_receivable(), amount: dry.totals.balance }
          : null,
  );

  type Row = ImportRow & { key: string };
  const rows = $derived<Row[]>(dry.rows.map((r) => ({ ...r, key: String(r.line) })));
  const columns: ColumnDef<Row>[] = [
    textColumn<Row>({
      id: 'line',
      header: m.import_col_row(),
      value: (r) => String(r.line),
    }),
    // What the row does, in words, wraps on a second line under the product
    // (a cell's own value never wraps), so the table fits its card at any width.
    textColumn<Row>({
      id: 'what',
      header: m.import_col_what(),
      value: (r) => r.label || null,
      sub: (r) => rowDetails(entity, r) || null,
      primary: true,
    }),
    {
      id: 'result',
      header: m.import_col_result(),
      enableSorting: false,
      meta: { label: m.import_col_result() },
      cell: ({ row }) => renderSnippet(resultCell, row.original),
    },
  ];
  const table = createDataTable<Row>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (r) => r.key,
    // Rows to fix come first; the rest a page at a time.
    features: { pagination: { pageSizes: [25, 50, 100] } },
  });
</script>

{#snippet resultCell(r: Row)}
  <Cell
    value={resultLabel(r.action)}
    tone={r.action === 'error' ? 'warning' : r.action === 'create' ? 'success' : 'default'}
  />
{/snippet}

<div class="flex flex-col gap-10">
  <KpiGrid label={m.import_summary_label()}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.import_count_create()}
        value={countText(dry.counts.create)}
        sub={[
          dry.totals.categoriesCreated
            ? m.import_categories_new({ count: countText(dry.totals.categoriesCreated) })
            : null,
          dry.totals.images ? m.import_images_queued({ count: countText(dry.totals.images) }) : null,
        ]
          .filter(Boolean)
          .join(' · ') || null}
      />
    {/snippet}
    <Kpi label={m.import_count_update()} value={countText(dry.counts.update)} />
    <Kpi label={m.import_count_skip()} value={countText(dry.counts.skip)} />
    <Kpi
      label={m.import_count_error()}
      value={countText(dry.counts.error)}
      tone={dry.counts.error ? 'warning' : 'default'}
    />
    {#if money && money.amount !== undefined}
      <Kpi label={money.label} amount={money.amount} currency={dry.currency} />
    {/if}
  </KpiGrid>

  <ImportNotices notices={dry.notices} {tenant} />

  <Section
    title={m.import_rows_title()}
    count={dry.totalRows}
    description={dry.rows.length < dry.totalRows
      ? m.import_rows_shown({ shown: countText(dry.rows.length), total: countText(dry.totalRows) })
      : m.import_review_lead()}
  >
    {#snippet actions()}
      {#if dry.counts.error}
        <Button variant="outline" onclick={onDownloadErrors}>
          <Icon name="download" size={16} />{m.import_errors_download()}
        </Button>
      {/if}
    {/snippet}
    <DataTable model={table} label={m.import_rows_title()} stickyFirstColumn exportFilename={null} />
    {#snippet footnote()}
      {#if dry.counts.error}<p>{m.import_errors_hint()}</p>{/if}
      <p class="tabular-nums">
        {m.import_checked_in({
          count: countText(dry.totalRows),
          seconds: (dry.tookMs / 1000).toFixed(1),
        })}
      </p>
    {/snippet}
  </Section>

  {#if !writes}
    <Alert tone="info" role="none">{m.import_nothing()}</Alert>
  {/if}

  <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-6">
    <Button variant="ghost" onclick={onBack}>{m.import_back()}</Button>
    <Button onclick={onStart} disabled={busy || !writes}>
      {m.import_start({ count: countText(writes) })}
    </Button>
  </div>
</div>
