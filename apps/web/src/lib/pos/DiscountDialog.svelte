<script lang="ts">
  import type { CartDiscount } from '@ocopus/client-core';
  import { Button, Dialog, Field, Input, MoneyInput, SegmentedControl } from '@ocopus/ui';
  import {
    STAFF_MAX_DISCOUNT_PERCENT,
    exceedsStaffCap,
    posDiscountSchema,
  } from '@ocopus/validation';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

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
    /**
     * RX-20: a discount on one line instead of the sale ("Discount on Linen
     * blazer"): no reason field, and it comes off before the bill's discount.
     */
    lineName?: string | null;
    /** CQ-17a: the bill carries a service charge, so the note names it (`quoteHasServiceCharge`). */
    serviceCharge?: boolean;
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
    lineName = null,
    serviceCharge = false,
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
      <Dialog.Title
        >{lineName != null
          ? m.pos_line_discount_title({ item: lineName })
          : m.pos_discount_title()}</Dialog.Title
      >
      <Dialog.Description
        >{lineName != null
          ? m.pos_line_discount_before_bill()
          : serviceCharge
            ? m.pos_discount_before_tax()
            : m.pos_discount_before_gst()}</Dialog.Description
      >
    </Dialog.Header>
    {#if lockedByCoupon}
      <p class="border-y py-3 text-sm text-foreground" role="status" data-discount-locked>
        <RichText text={m.pos_discount_coupon_locked({ code: slot('code') })}>
          {#snippet part()}<span class="font-mono font-semibold">{lockedByCoupon}</span>{/snippet}
        </RichText>
      </p>
      <Dialog.Footer>
        <Button size="touch" onclick={() => onOpenChange(false)}>{m.common_ok()}</Button>
      </Dialog.Footer>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={apply} novalidate>
        <SegmentedControl
          aria-label={m.pos_discount_type()}
          block
          size="touch"
          bind:value={type}
          options={[
            { value: 'percentage', label: m.pos_discount_percent(), icon: 'percent' },
            { value: 'fixed', label: m.pos_discount_amount(), icon: 'cash' },
          ]}
        />
        <Field.Root invalid={!!error} required>
          <Field.Label
            >{type === 'percentage'
              ? m.pos_discount_percent_off()
              : m.pos_discount_amount_off()}</Field.Label
          >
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
              {m.pos_discount_over_cap({ percent: STAFF_MAX_DISCOUNT_PERCENT })}
              {canAskManager ? m.pos_discount_manager_pin() : m.pos_discount_ask_manager()}
            </Field.Description>
          {:else if staffCap && type === 'percentage'}
            <Field.Description
              >{m.pos_discount_up_to({ percent: STAFF_MAX_DISCOUNT_PERCENT })}</Field.Description
            >
          {/if}
        </Field.Root>
        {#if type === 'percentage'}
          <div class="flex flex-wrap gap-2" aria-label={m.pos_discount_common()} role="group">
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
        {#if lineName == null}
          <Field.Root>
            <Field.Label>{m.common_reason()}</Field.Label>
            <Input
              bind:value={reason}
              maxlength={255}
              autocomplete="off"
              placeholder={m.pos_discount_reason_placeholder()}
            />
          </Field.Root>
        {/if}
        <Dialog.Footer>
          {#if current}
            <Button
              variant="ghost"
              class="sm:mr-auto"
              onclick={() => {
                onApply(null);
                onOpenChange(false);
              }}>{m.pos_discount_remove()}</Button
            >
          {/if}
          <Button type="submit" size="touch">{m.common_apply()}</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
