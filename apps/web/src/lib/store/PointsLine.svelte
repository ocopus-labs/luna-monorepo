<script lang="ts">
  import { untrack } from 'svelte';
  import { Icon, cn } from '@ocopus/ui';
  import { fetchLoyalty, type LoyaltyBalance } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { customer, storeClient } from './customer.svelte';
  import { pointsLine } from './rewards';
  import { storePath } from '$lib/guest-host';

  /**
   * "You have 120 pts · ₹12 to spend" under a business's name (CX13,
   * consumer-pages-plan v2 §9) for a signed-in guest, linking to their
   * rewards there. The server decides whether it shows (the owner's "Show
   * points on guest pages", a running programme, the guest's own account);
   * signed out, before the notice, with no points or on any error it renders
   * nothing, so the page never waits on it or shows a broken row.
   */
  interface Props {
    slug: string;
    name: string;
    class?: string;
  }

  let { slug, name, class: className }: Props = $props();

  let balance = $state<LoyaltyBalance | null>(null);

  $effect(() => {
    const user = customer.user;
    const noticeRequired = customer.noticeRequired;
    const key = slug;
    balance = null;
    if (!user || noticeRequired || !key) return;
    let live = true;
    untrack(() => {
      fetchLoyalty(storeClient(), { business: key })
        .then((list) => {
          if (live) balance = list.find((p) => p.slug === key) ?? null;
        })
        .catch(() => {
          // Never in the guest's way: no line.
        });
    });
    return () => {
      live = false;
    };
  });

  const text = $derived(pointsLine(balance));
</script>

{#if text}
  <a
    href={storePath(`/account/rewards/${encodeURIComponent(slug)}`)}
    class={cn(
      'inline-flex min-h-11 max-w-full items-center gap-2.5 rounded-full text-[0.9375rem] font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring motion-safe:animate-fade-in',
      className,
    )}
    aria-label={`${m.store_rewards_line_label({ name })}: ${text}`}
    data-testid="points-line"
  >
    <Icon name="loyalty" variant="duotone" size={20} class="shrink-0 text-primary" />
    <span class="min-w-0 truncate tabular-nums">{text}</span>
    <Icon name="chevron-right" size={16} class="shrink-0 text-muted-foreground" />
  </a>
{/if}
