<script lang="ts">
  import { formatMoney, type ApplicableCoupon } from '@ocopus/client-core';
  import { Button, Field, Icon, Input, Sheet, Skeleton } from '@ocopus/ui';
  import { cleanCode, ruleInWords } from '$lib/coupons/format';

  /**
   * A coupon on the bill (customers-brief §5.3, §9): type a code or pick one
   * of the coupons the till accepts today. Apply re-quotes the cart with the
   * code; the server validates and prices it, and a refusal (expired, below
   * the minimum, needs a customer…) is shown under the field in words.
   */
  interface Props {
    open: boolean;
    currency: string;
    current: string | null;
    /** A manual discount is on the bill: the two don't combine (D6). */
    lockedByDiscount: boolean;
    coupons: readonly ApplicableCoupon[] | null;
    couponsLoading: boolean;
    couponsFailed: boolean;
    /** Re-quote with this code: `null` when the server took it, else the words for why not. */
    onApply: (code: string, coupon: ApplicableCoupon | null) => Promise<string | null>;
    onRemove: () => void;
    onOpenChange: (open: boolean) => void;
  }

  let {
    open,
    currency,
    current,
    lockedByDiscount,
    coupons,
    couponsLoading,
    couponsFailed,
    onApply,
    onRemove,
    onOpenChange,
  }: Props = $props();

  let code = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect.pre(() => {
    if (open) {
      code = current ?? '';
      error = null;
    }
  });

  // What matches the typed code; every coupon when nothing does (a refused
  // code shouldn't hide the ones that would work).
  const suggestions = $derived.by(() => {
    const all = coupons ?? [];
    const matched = code ? all.filter((c) => c.code.includes(code)) : all;
    return (matched.length ? matched : all).slice(0, 8);
  });

  function terms(c: ApplicableCoupon): string {
    const rule = ruleInWords(c, currency);
    return c.minOrderValue > 0 ? `${rule} · over ${formatMoney(c.minOrderValue, currency)}` : rule;
  }

  async function apply(value: string) {
    const clean = cleanCode(value);
    if (!clean) {
      error = 'Enter a coupon code.';
      return;
    }
    if (busy) return;
    code = clean;
    busy = true;
    error = null;
    try {
      const refusal = await onApply(clean, coupons?.find((c) => c.code === clean) ?? null);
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
      <Sheet.Title>Coupon</Sheet.Title>
      <Sheet.Description>Taken off before service charge and GST.</Sheet.Description>
    </Sheet.Header>

    {#if lockedByDiscount}
      <p class="border-y py-3 text-sm text-muted-foreground" role="status">
        Remove the discount first. A coupon and a manual discount can't be combined.
      </p>
    {:else}
      <form
        class="flex flex-col gap-4"
        onsubmit={(e) => {
          e.preventDefault();
          void apply(code);
        }}
        novalidate
      >
        <Field.Root invalid={!!error} required>
          <Field.Label>Coupon code</Field.Label>
          <div class="flex gap-2">
            <Input
              value={code}
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              placeholder="WELCOME10"
              class="h-12 font-mono text-base uppercase"
              oninput={(e) => {
                const clean = cleanCode(e.currentTarget.value);
                if (clean !== e.currentTarget.value) e.currentTarget.value = clean;
                code = clean;
                error = null;
              }}
            />
            <Button type="submit" size="touch" disabled={busy}>
              {busy ? 'Checking…' : 'Apply'}
            </Button>
          </div>
          {#if error}<Field.Error message={error} />{/if}
        </Field.Root>
      </form>

      <section class="flex flex-col gap-1" aria-labelledby="coupon-suggestions">
        <h3 id="coupon-suggestions" class="text-sm font-medium text-muted-foreground">
          Accepted at the till today
        </h3>
        {#if couponsLoading && !coupons}
          <div class="flex flex-col divide-y" aria-busy="true">
            {#each [0, 1, 2] as i (i)}
              <div class="flex min-h-14 items-center justify-between gap-3 py-2">
                <div class="flex flex-col gap-1.5">
                  <Skeleton class="h-4 w-24" />
                  <Skeleton class="h-3.5 w-40" />
                </div>
              </div>
            {/each}
          </div>
        {:else if couponsFailed && !coupons}
          <p class="py-2 text-sm text-muted-foreground">
            Couldn't load the coupons. You can still type a code.
          </p>
        {:else if suggestions.length === 0}
          <p class="py-2 text-sm text-muted-foreground">
            No coupons are on for the till right now.
          </p>
        {:else}
          <ul class="flex flex-col divide-y">
            {#each suggestions as c (c.id)}
              <li>
                <Button
                  variant="ghost"
                  class="h-auto min-h-14 w-full justify-between gap-3 rounded-none px-1 py-2 text-left"
                  disabled={busy}
                  aria-current={c.code === current || undefined}
                  onclick={() => void apply(c.code)}
                >
                  <span class="flex min-w-0 flex-col">
                    <span class="font-mono text-sm font-semibold text-foreground">{c.code}</span>
                    <span class="truncate text-sm font-normal text-muted-foreground">
                      {terms(c)}{c.requiresCustomer ? ' · needs a customer' : ''}
                    </span>
                  </span>
                  {#if c.code === current}
                    <Icon name="check" size={20} class="text-success" />
                  {:else}
                    <Icon name="chevron-right" size={16} class="text-muted-foreground" />
                  {/if}
                </Button>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    {#if current}
      <Sheet.Footer>
        <Button
          variant="outline"
          size="touch"
          onclick={() => {
            onRemove();
            onOpenChange(false);
          }}>Remove coupon</Button
        >
      </Sheet.Footer>
    {/if}
  </Sheet.Content>
</Sheet.Root>
