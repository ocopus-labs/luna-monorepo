<script lang="ts">
  import { toPresentedError, type LedgerOverview } from '@ocopus/client-core';
  import { Button, Icon, Select, toast } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { saveFile } from '$lib/files/save';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { BooksAccess } from '../access';

  /**
   * The Books header actions (UI-4c): the report currency when the books
   * hold more than one (each report is one currency, never summed
   * together), and the CSV export for whoever may export (audited on the
   * API). Nothing is drawn while the books are empty.
   */
  interface Props {
    access: BooksAccess;
    overview: LedgerOverview | undefined;
    currency: string | null;
    exportCsv?: (() => Promise<Blob>) | null;
    exportName?: string;
  }
  let { access, overview, currency, exportCsv = null, exportName = 'books.csv' }: Props = $props();

  const currencies = $derived(overview?.currencies ?? []);
  const options = $derived(
    currencies.map((c) => ({
      value: c.currency,
      label: c.currency,
      hint: m.finance_books_currency_entries({ count: c.entries }),
    })),
  );

  let exporting = $state(false);
  async function download() {
    if (!exportCsv || exporting) return;
    exporting = true;
    try {
      const blob = await exportCsv();
      await saveFile(blob, exportName);
      toast.success(m.finance_books_export_ready(), { description: exportName });
    } catch (e) {
      toast.error(m.finance_books_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }
</script>

{#if currencies.length > 1 && currency}
  <Select
    aria-label={m.finance_books_currency_value({ value: currency })}
    value={currency}
    {options}
    onValueChange={(v) => setQuery(page.url, { currency: v })}
    class="w-32"
  />
{/if}
{#if exportCsv && access.exportCsv && currencies.length > 0}
  <Button variant="outline" onclick={download} disabled={exporting || !currency}>
    <Icon name="download" size={16} />{exporting
      ? m.finance_books_exporting()
      : m.finance_export_csv()}
  </Button>
{/if}
