<script lang="ts">
  import type { Snippet } from 'svelte';
  import { billingStatusView, type BusinessBilling, type Plan } from '@ocopus/client-core';
  import { gstSuffix } from './copy';
  import { summaryFacts, summaryPrice, type GstFlags } from './summary';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';

  /**
   * This business's plan (PRD 18 BIL-FR-01, platform-admin §4), the billing
   * page's one filled accent panel: the plan it is entitled to now, its price
   * as the API sent it, the status pill, and beside it the facts that matter
   * in this state (`summaryFacts`).
   */
  interface Props {
    billing: BusinessBilling;
    plans?: readonly Plan[] | null;
    catalog?: GstFlags;
    businessType?: string;
    actions?: Snippet;
  }

  let {
    billing,
    plans = null,
    catalog = null,
    businessType = 'restaurant',
    actions,
  }: Props = $props();

  const status = $derived(billingStatusView(billing));
  const gst = $derived(gstSuffix(catalog));
  const price = $derived(summaryPrice(billing, plans ?? []));
  const facts = $derived(summaryFacts(billing, plans ?? [], catalog, businessType));
</script>

<section
  aria-labelledby="plan-summary-title"
  class="grid gap-8 rounded-2xl bg-accent-panel p-6 text-accent-panel-foreground sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:gap-12"
>
  <div class="flex flex-col gap-6">
    <div class="flex flex-col gap-1.5">
      <div class="flex flex-wrap items-center gap-2.5">
        <h2 id="plan-summary-title" class="text-xs font-medium text-accent-panel-foreground/75">
          {m.billing_current_plan()}
        </h2>
        <span
          class="inline-flex h-6 items-center gap-1.5 rounded-full bg-accent-panel-foreground/15 px-2.5 text-xs font-medium"
          data-tone={status.tone}
        >
          <span
            class="size-1.5 rounded-full {status.tone === 'destructive'
              ? 'bg-destructive'
              : status.tone === 'warning'
                ? 'bg-warning'
                : 'bg-current'}"
            aria-hidden="true"
          ></span>
          {status.label}
        </span>
      </div>
      <p class="text-[2.75rem] leading-none font-semibold tracking-[-0.04em]">
        {billing.plan.displayName}
      </p>
      <p class="pt-1 text-base text-accent-panel-foreground/80 tabular-nums">
        {#if price}
          <RichText text={m.billing_price_a_month({ price: slot('price') })}
            >{#snippet part()}<span class="font-medium text-accent-panel-foreground">{price}</span
              >{/snippet}</RichText
          >
          {#if gst}<span class="block text-sm text-accent-panel-foreground/70">{gst}</span>{/if}
        {:else if billing.entitled === 'trial' || billing.entitled === 'comp'}
          {m.billing_no_charge_now()}
        {:else}
          {m.billing_no_charge()}
        {/if}
      </p>
    </div>
    {#if actions}<div class="mt-auto flex flex-wrap items-center gap-2">
        {@render actions()}
      </div>{/if}
  </div>

  <dl
    class="flex flex-col divide-y divide-accent-panel-foreground/15 border-y border-accent-panel-foreground/15 lg:self-start"
  >
    {#each facts as fact (fact.label)}
      <div class="grid gap-1 py-3 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-4">
        <dt class="text-sm text-accent-panel-foreground/70">{fact.label}</dt>
        <dd class="text-sm font-medium text-pretty tabular-nums">{fact.value}</dd>
      </div>
    {/each}
  </dl>
</section>
