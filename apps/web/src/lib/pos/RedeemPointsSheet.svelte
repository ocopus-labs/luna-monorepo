<script lang="ts">
  import { formatPoints, pointsValueMinor, type PosQuoteLoyalty } from '@ocopus/client-core';
  import { Button, Field, PointsStepper, Sheet } from '@ocopus/ui';
  import { money } from './money';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Pay part of the bill with the customer's points (customers-brief §5.3,
   * POS only, D5). The stepper starts at the most this bill takes, which is
   * the server's figure (balance, the % cap, the programme maximum). Confirm
   * re-quotes the cart with the points; a refusal is shown under the
   * stepper in words and nothing changes on the bill.
   */
  interface Props {
    open: boolean;
    currency: string;
    /** The quote's offer for this customer and bill. */
    offer: PosQuoteLoyalty | null;
    /** Points already on the bill. */
    current: number | null;
    customerName: string;
    /** Re-quote with these points: `null` when the server took them, else the words for why not. */
    onConfirm: (points: number) => Promise<string | null>;
    onRemove: () => void;
    /** CQ-17a: the bill carries a service charge, so the note names it (`quoteHasServiceCharge`). */
    serviceCharge?: boolean;
    onOpenChange: (open: boolean) => void;
  }

  let {
    open,
    currency,
    offer,
    current,
    customerName,
    onConfirm,
    onRemove,
    serviceCharge = false,
    onOpenChange,
  }: Props = $props();

  const max = $derived(offer?.maxPoints ?? 0);
  const min = $derived(Math.min(max, Math.max(1, offer?.minimumRedemption ?? 1)));
  let points = $state(0);
  let busy = $state(false);
  let error = $state<string | null>(null);

  // Preset each time the sheet opens: what is on the bill, else the server max.
  $effect.pre(() => {
    if (open) {
      points = Math.min(max, current && current > 0 ? current : max);
      error = null;
    }
  });

  const step = $derived(max >= 2000 ? 100 : max >= 200 ? 50 : 10);
  const valueMinor = $derived(
    !offer
      ? 0n
      : points === offer.maxPoints
        ? offer.maxValueMinor
        : pointsValueMinor(points, offer.rate, currency),
  );
  const why = $derived.by(() => {
    if (!offer) return m.pos_points_not_offered();
    if (!offer.enabled) return m.pos_points_switched_off();
    if (offer.balance <= 0) return m.pos_points_none_yet({ name: customerName });
    if (offer.balance < offer.minimumRedemption) {
      return m.pos_points_needs_minimum({
        name: customerName,
        points: formatPoints(offer.minimumRedemption),
      });
    }
    if (offer.maxPoints <= 0) return m.pos_points_nothing_redeemable();
    return null;
  });

  async function confirm(event: SubmitEvent) {
    event.preventDefault();
    if (busy || why || points <= 0) return;
    busy = true;
    error = null;
    try {
      const refusal = await onConfirm(points);
      if (refusal) error = refusal;
      else onOpenChange(false);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root {open} {onOpenChange}>
  <Sheet.Content side="right" class="w-[min(26rem,100%-2rem)]">
    <Sheet.Header class="pr-12">
      <Sheet.Title>{m.pos_points_title()}</Sheet.Title>
      <Sheet.Description>
        {#if offer}{m.pos_points_has_balance({
            name: customerName,
            points: formatPoints(offer.balance),
          })}{/if}
        {serviceCharge ? m.pos_points_before_tax() : m.pos_points_before_gst()}
      </Sheet.Description>
    </Sheet.Header>

    {#if why}
      <p class="border-y py-3 text-sm text-muted-foreground" role="status">{why}</p>
      <Sheet.Footer>
        {#if current}
          <Button
            variant="outline"
            size="touch"
            onclick={() => {
              onRemove();
              onOpenChange(false);
            }}>{m.pos_points_remove()}</Button
          >
        {/if}
        <Button variant="ghost" size="touch" onclick={() => onOpenChange(false)}
          >{m.common_close()}</Button
        >
      </Sheet.Footer>
    {:else if offer}
      <form class="flex flex-col gap-5" onsubmit={confirm} novalidate>
        <Field.Root invalid={!!error}>
          <Field.Label>{m.pos_points_to_redeem()}</Field.Label>
          <PointsStepper
            value={points}
            {min}
            {max}
            {step}
            class="w-full"
            disabled={busy}
            onValueChange={(v) => {
              points = v;
              error = null;
            }}
          />
          {#if error}
            <Field.Error message={error} />
          {:else}
            <Field.Description>
              <span class="font-semibold text-foreground tabular-nums" data-points-value
                >{formatPoints(points)} = {money(valueMinor, currency)}</span
              >
            </Field.Description>
          {/if}
        </Field.Root>

        <dl class="flex flex-col divide-y border-y text-sm">
          <div class="flex justify-between gap-3 py-2.5">
            <dt class="text-muted-foreground">{m.pos_points_most_on_bill()}</dt>
            <dd class="text-right text-foreground tabular-nums">
              {formatPoints(offer.maxPoints)} · {money(offer.maxValueMinor, currency)}
            </dd>
          </div>
          <div class="flex justify-between gap-3 py-2.5">
            <dt class="text-muted-foreground">{m.pos_points_cap()}</dt>
            <dd class="text-right text-foreground">
              {m.pos_points_cap_value({ percent: offer.maxPctOfBill })}
            </dd>
          </div>
          {#if offer.minimumRedemption > 1}
            <div class="flex justify-between gap-3 py-2.5">
              <dt class="text-muted-foreground">{m.pos_points_minimum()}</dt>
              <dd class="text-right text-foreground tabular-nums">
                {formatPoints(offer.minimumRedemption)}
              </dd>
            </div>
          {/if}
          {#if offer.oncePerDay}
            <div class="flex justify-between gap-3 py-2.5">
              <dt class="text-muted-foreground">{m.pos_points_how_often()}</dt>
              <dd class="text-right text-foreground">{m.pos_points_once_a_day()}</dd>
            </div>
          {/if}
        </dl>

        <Sheet.Footer class="gap-2">
          {#if current}
            <Button
              variant="outline"
              size="touch"
              class="sm:mr-auto"
              disabled={busy}
              onclick={() => {
                onRemove();
                onOpenChange(false);
              }}>{m.pos_points_remove()}</Button
            >
          {/if}
          {#if points !== max}
            <Button
              variant="ghost"
              size="touch"
              disabled={busy}
              onclick={() => {
                points = max;
                error = null;
              }}>{m.pos_points_use({ points: formatPoints(max) })}</Button
            >
          {/if}
          <Button type="submit" size="touch" disabled={busy || points <= 0}>
            {busy ? m.common_checking() : m.common_confirm()}
          </Button>
        </Sheet.Footer>
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>
