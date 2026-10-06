<script lang="ts">
  import type { Snippet } from 'svelte';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';

  // Split layout (design ref R15): the form on the left, a product panel on
  // the right that is hidden on small screens. Sign-in, 2FA, verify-email and
  // reset all reuse this frame.
  let { children }: { children: Snippet } = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<div class="grid min-h-dvh bg-background lg:grid-cols-2">
  <div class="flex flex-col px-6 py-8 sm:px-10">
    <a href="/" class="self-start rounded-lg" aria-label="{appName} home">
      <Brand name={appName} />
    </a>
    <main class="flex flex-1 items-center justify-center py-10">
      <div class="w-full max-w-sm">
        {@render children()}
      </div>
    </main>
  </div>

  <aside
    class="relative hidden overflow-hidden bg-primary p-12 text-primary-foreground lg:flex lg:flex-col"
    aria-label="About {appName}"
  >
    <div class="max-w-md">
      <p class="text-3xl leading-tight font-semibold">
        Every order, table and payment in one place
      </p>
      <p class="mt-4 text-lg text-primary-foreground/80">
        Take orders at the counter, send them to the kitchen and settle the bill in rupees with GST
        worked out for you.
      </p>
    </div>
    <div
      class="mt-12 flex-1 translate-x-12 rounded-tl-2xl border border-primary-foreground/20 bg-background/95 p-6 text-foreground shadow-2xl"
      aria-hidden="true"
    >
      <div class="flex items-center justify-between">
        <span class="text-sm font-medium text-muted-foreground">Today's sales</span>
        <span
          class="rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-soft-foreground"
        >
          +6.4%
        </span>
      </div>
      <p class="mt-2 text-3xl font-semibold tabular-nums">₹1,24,500.00</p>
      <div class="mt-6 grid grid-cols-3 gap-3">
        {#each [['Orders', '182'], ['Avg. bill', '₹684'], ['Tables', '14/20']] as [label, value] (label)}
          <div class="rounded-xl border bg-card p-3">
            <p class="text-xs text-muted-foreground">{label}</p>
            <p class="mt-1 font-semibold tabular-nums">{value}</p>
          </div>
        {/each}
      </div>
      <div class="mt-6 flex h-32 items-end gap-2">
        {#each [40, 65, 50, 80, 72, 95, 60] as height, i (i)}
          <div class="flex-1 rounded-t-md bg-chart-1/80" style="height: {height}%"></div>
        {/each}
      </div>
    </div>
  </aside>
</div>
