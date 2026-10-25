<script lang="ts">
  import { Field, Input, MoneyInput, SegmentedControl } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * A goods receipt's paperwork (RX-04): the supplier's invoice number and
   * date, and (cost roles) the freight and other charges with how they are
   * spread over the lines. The server spreads them to the paisa before the
   * average cost learns them; nothing here is a total the server trusts.
   */
  interface Props {
    invoiceNo: string;
    invoiceDate: string;
    freight: string;
    other: string;
    basis: 'value' | 'qty';
    /** Today in the business's zone: the invoice can't be later. */
    today: string;
    currency: string;
    /** Cost roles enter charges. */
    showCharges: boolean;
    invoiceDateError?: string | null;
    chargeError?: string | null;
  }
  let {
    invoiceNo = $bindable(''),
    invoiceDate = $bindable(''),
    freight = $bindable(''),
    other = $bindable(''),
    basis = $bindable('value'),
    today,
    currency,
    showCharges,
    invoiceDateError = null,
    chargeError = null,
  }: Props = $props();
</script>

<div class="grid gap-4 sm:grid-cols-2">
  <Field.Root>
    <Field.Label>{m.inv_grn_invoice_no()}</Field.Label>
    <Input bind:value={invoiceNo} maxlength={40} autocomplete="off" class="h-12" />
  </Field.Root>
  <Field.Root invalid={!!invoiceDateError}>
    <Field.Label>{m.inv_grn_invoice_date()}</Field.Label>
    <Input type="date" bind:value={invoiceDate} max={today} class="h-12" />
    <Field.Error message={invoiceDateError ?? undefined} />
  </Field.Root>
</div>

{#if showCharges}
  <div class="flex flex-col gap-3">
    <div class="flex flex-col gap-1">
      <h3 class="text-sm font-medium text-foreground">{m.inv_grn_charges()}</h3>
      <p class="text-sm text-muted-foreground">{m.inv_grn_charges_desc()}</p>
    </div>
    <div class="grid gap-4 sm:grid-cols-2">
      <Field.Root invalid={!!chargeError}>
        <Field.Label>{m.inv_grn_freight_label()}</Field.Label>
        <MoneyInput bind:value={freight} {currency} class="h-12" />
        <Field.Error message={chargeError ?? undefined} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.inv_grn_other_label()}</Field.Label>
        <MoneyInput bind:value={other} {currency} class="h-12" />
      </Field.Root>
    </div>
    <SegmentedControl
      aria-label={m.inv_grn_spread()}
      size="touch"
      value={basis}
      options={[
        { value: 'value', label: m.inv_grn_by_value() },
        { value: 'qty', label: m.inv_grn_by_qty() },
      ]}
      onValueChange={(v) => (basis = v === 'qty' ? 'qty' : 'value')}
      class="self-start"
    />
  </div>
{/if}
