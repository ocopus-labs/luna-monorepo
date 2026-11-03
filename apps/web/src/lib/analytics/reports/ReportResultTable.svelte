<script lang="ts">
  import type { ReportResult } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    DataTable,
    countColumn,
    createDataTable,
    moneyColumn,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';

  /**
   * The report builder's answer on the shared `DataTable` (UI-4h): one text
   * column per dimension (the first is the row's name), one figure column per
   * metric (money in the result's currency, else a count), sortable on the
   * raw figures. The columns come from the result, so the parent re-creates
   * this table per run (`{#key}`). The server's TOTAL row is not a table
   * row: the parent says it in a footnote.
   */
  interface Props {
    result: ReportResult;
    label: string;
  }
  let { result, label }: Props = $props();

  type Row = ReportResult['rows'][number];
  // Columns are read once: the parent keys this component per result.
  // svelte-ignore state_referenced_locally
  const res = result;
  const currency = res.meta.currency;
  const dims = res.columns.filter((c) => c.kind === 'dimension');
  const mets = res.columns.filter((c) => c.kind === 'metric');
  const columns: ColumnDef<Row>[] = [
    ...dims.map((c, j) =>
      textColumn<Row>({
        id: `d-${c.key}`,
        header: c.label,
        value: (r) => r.labels[j] ?? '',
        primary: j === 0,
        def: {
          size: j === 0 ? 240 : 200,
          sortingFn: (a, b) =>
            (a.original.keys[j] ?? '').localeCompare(b.original.keys[j] ?? '', 'en', {
              numeric: true,
            }),
        },
      }),
    ),
    ...mets.map((c) =>
      c.format === 'currency'
        ? moneyColumn<Row>({
            id: `m-${c.key}`,
            header: c.label,
            amount: (r) => r.metrics[c.key] ?? null,
            currency: () => currency,
          })
        : countColumn<Row>({
            id: `m-${c.key}`,
            header: c.label,
            count: (r) => r.metrics[c.key] ?? null,
          }),
    ),
  ];
  const model = createDataTable<Row>({
    get data() {
      return result.rows;
    },
    getRowId: (r, i) => r.keys.join('|') || String(i),
    features: { sorting: true },
    columns,
  });
</script>

<DataTable {model} {label} stickyFirstColumn>
  {#snippet empty()}
    <p class="border-y py-8 text-center text-sm text-muted-foreground">{m.dash_bld_no_rows()}</p>
  {/snippet}
</DataTable>
