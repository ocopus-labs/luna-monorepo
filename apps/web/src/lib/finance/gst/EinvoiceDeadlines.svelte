<script lang="ts">
  import {
    formatDateKey,
    type EinvoiceDeadlineInvoice,
    type EinvoiceDeadlines,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Badge, Button } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RecordIrnDialog from './RecordIrnDialog.svelte';

  /**
   * TAX-3: B2B invoices with no IRN yet, near or past the e-invoice portal's
   * reporting limit (30 days at AATO ₹10 crore or more). Shown only when the
   * limit applies and something is in the warning window or missed. Rows
   * carry the invoice number and dates only: no buyer, GSTIN or amount.
   */
  interface Props {
    deadlines: EinvoiceDeadlines;
    businessId: string;
    tenant: string;
    client: PolicyClient;
    onRecorded: () => void;
    /** RX-24: report them in bulk on the e-invoice screen (when allowed). */
    filesHref?: string | null;
  }
  let { deadlines, businessId, tenant, client, onRecorded, filesHref = null }: Props = $props();

  const urgent = $derived(deadlines.invoices.filter((i) => i.stage !== 'ok'));
  const notDue = $derived(deadlines.pending - deadlines.warn - deadlines.expired);

  let recording = $state<EinvoiceDeadlineInvoice | null>(null);
  let dialogOpen = $state(false);

  function open(invoice: EinvoiceDeadlineInvoice) {
    recording = invoice;
    dialogOpen = true;
  }

  const when = (i: EinvoiceDeadlineInvoice) =>
    i.stage === 'expired'
      ? m.finance_einvoice_missed({ date: formatDateKey(i.lastDay) })
      : i.daysLeft === 0
        ? m.finance_einvoice_due_today()
        : m.finance_einvoice_due({ date: formatDateKey(i.lastDay) });
</script>

<section class="flex flex-col gap-3" aria-labelledby="einvoice-deadlines-title">
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
    <h2 id="einvoice-deadlines-title" class="text-base font-semibold text-foreground">
      {m.finance_einvoice_title()}
    </h2>
    <Badge tone={deadlines.expired > 0 ? 'destructive' : 'warning'}>
      {m.finance_einvoice_badge({ count: deadlines.warn + deadlines.expired })}
    </Badge>
  </div>
  <p class="text-sm text-muted-foreground">
    {m.finance_einvoice_lead({ days: deadlines.reportingDeadlineDays })}
  </p>
  {#if filesHref}
    <Button href={filesHref} variant="outline" size="sm" class="w-fit"
      >{m.finance_einvoice_open_files()}</Button
    >
  {/if}
  <ul class="divide-y border-y">
    {#each urgent as invoice (invoice.orderId)}
      <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
        <div class="flex min-w-0 flex-col gap-0.5">
          <a
            href={`${tenant}/orders/${encodeURIComponent(invoice.orderId)}`}
            class="-my-2 inline-flex min-h-11 items-center truncate py-2 text-sm font-medium text-foreground tabular-nums hover:underline"
            >{invoice.invoiceNumber ?? invoice.orderNumber}</a
          >
          <span
            class={invoice.stage === 'expired'
              ? 'text-xs text-destructive'
              : 'text-xs text-muted-foreground'}>{when(invoice)}</span
          >
        </div>
        <Button variant="outline" size="sm" onclick={() => open(invoice)}
          >{m.finance_einvoice_record()}</Button
        >
      </li>
    {/each}
  </ul>
  {#if notDue > 0}
    <p class="text-xs text-muted-foreground">{m.finance_einvoice_more({ count: notDue })}</p>
  {/if}
</section>

<RecordIrnDialog
  bind:open={dialogOpen}
  invoice={recording}
  {businessId}
  {client}
  onSaved={onRecorded}
/>
