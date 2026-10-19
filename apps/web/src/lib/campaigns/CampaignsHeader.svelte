<script lang="ts">
  import type { Snippet } from 'svelte';
  import { PageTabs, type PageTab } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { CampaignsAccess, CampaignsPage } from './access';

  /**
   * The Campaigns workspace frame (customers-brief §5.6-5.7): title, one lead
   * line, the page's action on the right, then route tabs (Campaigns ·
   * Segments · Sending), as the role allows.
   */
  type Section = 'campaigns' | 'segments' | 'settings';
  interface Props {
    page: CampaignsPage;
    access: CampaignsAccess;
    current: Section;
    lead: string;
    actions?: Snippet;
  }
  let { page, access, current, lead, actions }: Props = $props();

  const tabs = $derived<PageTab[]>(
    [
      {
        id: 'campaigns' as const,
        href: `${page.tenant}/campaigns`,
        label: m.campaigns_title(),
        show: access.read,
      },
      {
        id: 'segments' as const,
        href: `${page.tenant}/campaigns/segments`,
        label: m.campaigns_tab_segments(),
        show: access.segments,
      },
      {
        id: 'settings' as const,
        href: `${page.tenant}/campaigns/settings`,
        label: m.campaigns_tab_sending(),
        show: access.settings,
      },
    ]
      .filter((t) => t.show || t.id === current)
      .map((t) => ({ href: t.href, label: t.label, current: t.id === current })),
  );
</script>

<div class="flex flex-col gap-4">
  <header class="flex items-start justify-between gap-4 sm:items-end">
    <div class="flex min-w-0 flex-1 flex-col gap-1">
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.campaigns_title()}
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">{lead}</p>
    </div>
    {#if actions}<div class="flex items-center gap-2">{@render actions()}</div>{/if}
  </header>
  {#if access.read && tabs.length > 1}
    <div class="border-b"><PageTabs label={m.campaigns_title()} {tabs} /></div>
  {/if}
</div>
