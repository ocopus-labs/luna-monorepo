<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button, Icon, PageTabs, type PageTab } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { LoyaltyAccess, LoyaltyPage } from './access';

  /**
   * The Loyalty workspace frame (customers-brief §5.4): title and one lead
   * line, the page's action on the right, then route tabs (Overview · Tiers ·
   * Promotions, as the role allows). The programme rules stay in Settings →
   * Loyalty, linked from here.
   */
  type Section = 'overview' | 'tiers' | 'promotions';
  interface Props {
    page: LoyaltyPage;
    access: LoyaltyAccess;
    current: Section;
    lead: string;
    actions?: Snippet;
  }
  let { page, access, current, lead, actions }: Props = $props();

  const tabs = $derived<PageTab[]>(
    [
      {
        id: 'overview' as const,
        href: `${page.tenant}/loyalty`,
        label: m.loyalty_tab_overview(),
        show: access.overview,
      },
      {
        id: 'tiers' as const,
        href: `${page.tenant}/loyalty/tiers`,
        label: m.loyalty_tab_tiers(),
        show: access.tiers,
      },
      {
        id: 'promotions' as const,
        href: `${page.tenant}/loyalty/promotions`,
        label: m.loyalty_tab_promotions(),
        show: access.promotions,
      },
    ]
      .filter((t) => t.show || t.id === current)
      .map((t) => ({ href: t.href, label: t.label, current: t.id === current })),
  );
</script>

<div class="flex flex-col gap-4">
  <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
    <div class="flex min-w-0 flex-col gap-1">
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.loyalty_title()}
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">{lead}</p>
    </div>
    <div class="flex items-center gap-2">
      {#if access.settings}
        <Button variant="ghost" href={`${page.tenant}/settings/loyalty`}
          ><Icon name="settings" size={16} />{m.loyalty_programme_rules()}</Button
        >
      {/if}
      {#if actions}{@render actions()}{/if}
    </div>
  </header>
  {#if access.featureOn && tabs.length > 1}
    <div class="border-b"><PageTabs label={m.loyalty_title()} {tabs} /></div>
  {/if}
</div>
