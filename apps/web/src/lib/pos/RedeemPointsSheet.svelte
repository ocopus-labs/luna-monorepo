<script lang="ts">
  import { formatPoints, pointsValueMinor, type PosQuoteLoyalty } from '@ocopus/client-core';
  import { Button, Field, PointsStepper, Sheet } from '@ocopus/ui';
  import { money } from './money';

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
    onOpenChange: (open: boolean) => void;
  }

  let { open, currency, offer, current, customerName, onConfirm, onRemove, onOpenChange }: Props =
    $props();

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
    if (!offer) return 'Points are not on offer for this bill.';
    if (!offer.enabled) return 'Paying with points is switched off for this business.';
    if (offer.balance <= 0) return `${customerName} has no points yet.`;
    if (offer.balance < offer.minimumRedemption) {
      return `${customerName} needs at least ${formatPoints(offer.minimumRedemption)} to redeem.`;
    }
    if (offer.maxPoints <= 0) return 'Nothing can be redeemed on this bill.';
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
      <Sheet.Title>Redeem points</Sheet.Title>
      <Sheet.Description>
        {#if offer}{customerName} has {formatPoints(offer.balance)}.{/if} Points come off before service
        charge and GST.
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
            }}>Remove points</Button
          >
        {/if}
        <Button variant="ghost" size="touch" onclick={() => onOpenChange(false)}>Close</Button>
      </Sheet.Footer>
    {:else if offer}
      <form class="flex flex-col gap-5" onsubmit={confirm} novalidate>
        <Field.Root invalid={!!error}>
          <Field.Label>Points to redeem</Field.Label>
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
            <dt class="text-muted-foreground">Most on this bill</dt>
            <dd class="text-right text-foreground tabular-nums">
              {formatPoints(offer.maxPoints)} · {money(offer.maxValueMinor, currency)}
            </dd>
          </div>
          <div class="flex justify-between gap-3 py-2.5">
            <dt class="text-muted-foreground">Cap</dt>
            <dd class="text-right text-foreground">{offer.maxPctOfBill} % of the bill</dd>
          </div>
          {#if offer.minimumRedemption > 1}
            <div class="flex justify-between gap-3 py-2.5">
              <dt class="text-muted-foreground">Minimum</dt>
              <dd class="text-right text-foreground tabular-nums">
                {formatPoints(offer.minimumRedemption)}
              </dd>
            </div>
          {/if}
          {#if offer.oncePerDay}
            <div class="flex justify-between gap-3 py-2.5">
              <dt class="text-muted-foreground">How often</dt>
              <dd class="text-right text-foreground">Once a day</dd>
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
              }}>Remove points</Button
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
              }}>Use {formatPoints(max)}</Button
            >
          {/if}
          <Button type="submit" size="touch" disabled={busy || points <= 0}>
            {busy ? 'Checking…' : 'Confirm'}
          </Button>
        </Sheet.Footer>
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>
