<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { Snippet } from 'svelte';
  import { BRAND } from '@ocopus/brand';
  import { formatMoney } from '@ocopus/client-core';
  import { Alert } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';
  import type { LayoutProps } from './$types';

  // Split frame (design ref R15): the form on the left, a product panel on
  // the right from `lg` up. Sign-in, register, 2FA, verify-email and reset
  // all render inside it, so moving between them never shifts the frame.
  let { children, data }: LayoutProps & { children: Snippet } = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  // RX-41: the lead names tag scanning while retail is offered (kill switch off hides it).
  const retailOffered = publicEnv().PUBLIC_LAUNCH_RETAIL !== 'off';

  // A real-looking counter bill: what the product produces, with GST split
  // the way an Indian bill shows it. Illustration only (aria-hidden). Neutral
  // on purpose (CQ-17a, V-28): before sign-in the business type is unknown,
  // so no dishes, tables or guests, nothing a shop or a salon would not print.
  const lines = [
    { name: 'Assam tea, 250 g', qty: 2, amount: 240 },
    { name: 'Wild honey, 500 g', qty: 1, amount: 280 },
    { name: 'Jute gift bag', qty: 2, amount: 120 },
  ];
  const subtotal = lines.reduce((sum, l) => sum + l.amount, 0);
  const halfGst = subtotal * 0.025;
  const total = subtotal + 2 * halfGst;
  const money = (n: number) => formatMoney(n, 'INR');
</script>

<div class="grid min-h-dvh bg-canvas sm:p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-3">
  <div
    class="flex min-w-0 flex-col bg-background px-6 pt-6 pb-8 sm:rounded-[1.25rem] sm:px-10 sm:pt-8 sm:shadow-xs"
  >
    <a
      href="/"
      class="-m-1 self-start rounded-lg p-1"
      aria-label={m.auth_layout_home({ app: appName })}
    >
      <Brand name={appName} />
    </a>
    <main class="flex flex-1 items-start justify-center pt-12 pb-10 sm:items-center sm:pt-10">
      <div class="flex w-full max-w-[400px] flex-col gap-6">
        {#if data.apiDown}
          <Alert tone="warning" title={m.auth_layout_api_down_title()}>
            {m.auth_layout_api_down_body()}
          </Alert>
        {/if}
        {@render children()}
      </div>
    </main>
    <p class="text-xs text-muted-foreground">
      <span>{m.auth_layout_byline({ app: appName, company: BRAND.company })}</span>
      <span aria-hidden="true" class="mx-1.5">·</span>
      <a href="/terms" class="rounded-sm hover:text-foreground hover:underline">{m.auth_terms()}</a>
      <span aria-hidden="true" class="mx-1.5">·</span>
      <a href="/privacy" class="rounded-sm hover:text-foreground hover:underline"
        >{m.auth_privacy()}</a
      >
      <span aria-hidden="true" class="mx-1.5">·</span>
      <a href="/credits" class="rounded-sm hover:text-foreground hover:underline"
        >{m.auth_credits()}</a
      >
    </p>
  </div>

  <aside
    class="relative hidden overflow-hidden rounded-[1.25rem] bg-accent-panel text-accent-panel-foreground lg:flex lg:flex-col lg:justify-center lg:px-14 lg:py-16 xl:px-20"
    aria-label={m.auth_layout_about({ app: appName })}
  >
    <div class="max-w-md">
      <p class="text-[2.25rem] leading-[1.1] font-semibold tracking-[-0.035em] text-balance">
        {m.auth_layout_headline()}
      </p>
      <p class="mt-5 text-base leading-7 text-pretty text-accent-panel-foreground/75">
        {retailOffered ? m.auth_layout_lead_retail() : m.auth_layout_lead()}
      </p>
    </div>

    <!-- A sample bill: bills print in English (i18n D1), so the illustration stays English. -->
    <!-- i18n-ignore-start -->
    <div class="relative mt-12 w-full max-w-sm self-start" aria-hidden="true">
      <div
        class="absolute -right-12 -bottom-8 h-44 w-60 rounded-3xl hatch text-accent-panel-foreground/20"
      ></div>
      <div class="relative rounded-2xl bg-accent-panel-raised p-6 text-foreground shadow-lg">
        <div class="flex items-baseline justify-between">
          <p class="text-sm font-semibold text-foreground">Counter 1</p>
          <p class="text-xs text-muted-foreground tabular-nums">Bill 0142 · 21:14</p>
        </div>
        <p class="mt-0.5 text-xs text-muted-foreground">Walk-in · 5 items</p>
        <div class="my-4 border-t border-dashed"></div>
        <ul class="flex flex-col gap-2.5 text-sm">
          {#each lines as line (line.name)}
            <li class="flex justify-between gap-4">
              <span class="text-foreground">
                {line.name}
                <span class="text-muted-foreground tabular-nums">× {line.qty}</span>
              </span>
              <span class="text-foreground tabular-nums">{money(line.amount)}</span>
            </li>
          {/each}
        </ul>
        <div class="my-4 border-t border-dashed"></div>
        <dl class="flex flex-col gap-1.5 text-sm">
          <div class="flex justify-between">
            <dt class="text-muted-foreground">Subtotal</dt>
            <dd class="tabular-nums">{money(subtotal)}</dd>
          </div>
          <div class="flex justify-between">
            <dt class="text-muted-foreground">CGST 2.5%</dt>
            <dd class="tabular-nums">{money(halfGst)}</dd>
          </div>
          <div class="flex justify-between">
            <dt class="text-muted-foreground">SGST 2.5%</dt>
            <dd class="tabular-nums">{money(halfGst)}</dd>
          </div>
          <div class="mt-2 flex justify-between border-t pt-3 text-base font-semibold">
            <dt>Total</dt>
            <dd class="tabular-nums">{money(total)}</dd>
          </div>
        </dl>
        <p
          class="mt-4 inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-xs font-medium text-success-soft-foreground"
        >
          <span class="size-1.5 rounded-full bg-success"></span>
          Paid by UPI
        </p>
      </div>
    </div>
    <!-- i18n-ignore-end -->
  </aside>
</div>
