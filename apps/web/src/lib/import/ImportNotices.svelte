<script lang="ts">
  import type { ImportNotice } from '@ocopus/client-core';
  import { formatDayKey } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button } from '@ocopus/ui';

  /** RX-16: what an import does beyond its rows, in plain words. */
  interface Props {
    notices: readonly ImportNotice[];
    tenant: string;
  }

  let { notices, tenant }: Props = $props();
</script>

{#each notices as n (n.code)}
  {#if n.code === 'balances_to_draft'}
    <Alert tone="info" role="none">
      {m.import_notice_balances({ date: n.goLiveDate ? formatDayKey(n.goLiveDate) : '' })}
      {#snippet actions()}
        <Button size="sm" variant="outline" href="{tenant}/books/opening"
          >{m.import_open_opening()}</Button
        >
      {/snippet}
    </Alert>
  {:else if n.code === 'plain_items_no_stock'}
    <Alert tone="info" role="none">{m.import_notice_plain_items()}</Alert>
  {:else if n.code === 'stock_dated'}
    <Alert tone="info" role="none">
      {m.import_notice_stock_dated({ date: n.goLiveDate ? formatDayKey(n.goLiveDate) : '' })}
    </Alert>
  {:else if n.code === 'stock_after_opening'}
    <Alert tone="warning" role="none">{m.import_notice_stock_after_opening()}</Alert>
  {/if}
{/each}
