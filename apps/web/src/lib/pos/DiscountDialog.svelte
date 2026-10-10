<script lang="ts">
  import type { CartDiscount } from '@ocopus/client-core';
  import { Button, Dialog, Field, Input, MoneyInput, SegmentedControl } from '@ocopus/ui';
  import {
    STAFF_MAX_DISCOUNT_PERCENT,
    exceedsStaffCap,
    posDiscountSchema,
  } from '@ocopus/validation';

  /**
   * A manual discount on the sale (PRD 03 POS-FR-21): a percentage or an
   * amount, with a reason. The resulting amount is the quote's, shown on the
   * bill. A cashier sees the manager limit before applying, not after.
   */
  interface Props {
    open: boolean;
    current: CartDiscount | null;
    currency: string;
    staffCap: boolean;
    /** A manager can approve over the cap by PIN on this till. */
    canAskManager: boolean;
    /** The coupon on the bill: a manual discount can't go with it (D6, `COUPON_DISCOUNT_LOCKED`). */
    lockedByCoupon?: string | null;
    onApply: (discount: CartDiscount | null) => void;
    onOpenChange: (open: boolean) => void;
  }

  let {
    open,
    current,
    currency,
    staffCap,
    canAskManager,
    lockedByCoupon = null,
    onApply,
    onOpenChange,
  }: Props = $props();

  let type = $derived<'percentage' | 'fixed'>(current?.type ?? 'percentage');
  let value = $derived(current ? String(Number(current.value)) : '');
  let reason = $derived(current?.reason ?? '');
  let tried = $state(false);

  const parsed = $derived(
    posDiscountSchema.safeParse({ type, value, reason: reason.trim() || undefined }),
  );
  const error = $derived(
    tried && !parsed.success ? (parsed.error.issues[0]?.message ?? null) : null,
  );
  const overCap = $derived(staffCap && exceedsStaffCap(type, value));

  function apply(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    if (!parsed.success || lockedByCoupon) return;
    onApply({
      type: parsed.data.type,
      value: parsed.data.value,
      ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
    });
    tried = false;
    onOpenChange(false);
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(o) => {
    if (!o) tried = false;
    onOpenChange(o);
  }}
>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Discount</Dialog.Title>
      <Dialog.Description>Taken off before service charge and GST.</Dialog.Description>
    </Dialog.Header>
    {#if lockedByCoupon}
      <p class="border-y py-3 text-sm text-foreground" role="status" data-discount-locked>
        Remove the coupon first. <span class="font-mono font-semibold">{lockedByCoupon}</span> is on the
        bill, and a coupon and a manual discount can't be combined.
      </p>
      <Dialog.Footer>
        <Button size="touch" onclick={() => onOpenChange(false)}>OK</Button>
      </Dialog.Footer>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={apply} novalidate>
        <SegmentedControl
          aria-label="Discount type"
          block
          size="touch"
          bind:value={type}
          options={[
            { value: 'percentage', label: 'Percent', icon: 'percent' },
            { value: 'fixed', label: 'Amount', icon: 'cash' },
          ]}
        />
        <Field.Root invalid={!!error} required>
          <Field.Label>{type === 'percentage' ? 'Percent off' : 'Amount off'}</Field.Label>
          {#if type === 'percentage'}
            <Input
              inputmode="decimal"
              autocomplete="off"
              bind:value
              placeholder="10"
              class="h-12 text-base"
              oninput={(e) => (value = e.currentTarget.value.replace(/[^\d.]/g, ''))}
            />
          {:else}
            <MoneyInput bind:value {currency} class="[&_input]:h-12" />
          {/if}
          {#if error}
            <Field.Error message={error} />
          {:else if overCap}
            <Field.Description>
              Over {STAFF_MAX_DISCOUNT_PERCENT}% needs a manager.
              {canAskManager
                ? 'A manager can approve it with their PIN on this till.'
                : 'Ask a manager to apply it from the order page.'}
            </Field.Description>
          {:else if staffCap && type === 'percentage'}
            <Field.Description
              >Up to {STAFF_MAX_DISCOUNT_PERCENT}% without a manager.</Field.Description
            >
          {/if}
        </Field.Root>
        {#if type === 'percentage'}
          <div class="flex flex-wrap gap-2" aria-label="Common percentages" role="group">
            {#each [5, 10, 15, 20] as p (p)}
              <Button
                variant="outline"
                size="sm"
                aria-pressed={value === String(p)}
                onclick={() => (value = String(p))}>{p}%</Button
              >
            {/each}
          </div>
        {/if}
        <Field.Root>
          <Field.Label>Reason</Field.Label>
          <Input
            bind:value={reason}
            maxlength={255}
            autocomplete="off"
            placeholder="Regular, staff meal…"
          />
        </Field.Root>
        <Dialog.Footer>
          {#if current}
            <Button
              variant="ghost"
              class="sm:mr-auto"
              onclick={() => {
                onApply(null);
                onOpenChange(false);
              }}>Remove discount</Button
            >
          {/if}
          <Button type="submit" size="touch">Apply</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
