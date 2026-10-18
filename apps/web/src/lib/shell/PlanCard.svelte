<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { BillingBanner } from '@ocopus/client-core';
  import { Icon } from '@ocopus/ui';

  /**
   * The account rail's plan card (pa24): the worst plan state across the
   * businesses the user owns, only when one needs attention, linking to the
   * billing list.
   */
  interface Props {
    banner: BillingBanner;
    /** Which business it is about. */
    businessName: string;
    href?: string;
  }

  let { banner, businessName, href = '/dashboard/billing' }: Props = $props();
</script>

<a
  {href}
  class="flex gap-3 rounded-xl border p-3 text-sm transition-colors hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring {banner.tone ===
  'destructive'
    ? 'border-destructive/40 bg-destructive-soft text-destructive-soft-foreground'
    : banner.tone === 'warning'
      ? 'border-warning/50 bg-warning-soft text-warning-soft-foreground'
      : 'border-info/40 bg-info-soft text-info-soft-foreground'}"
>
  <Icon name={banner.tone === 'info' ? 'info' : 'warning'} class="mt-0.5 size-4 shrink-0" />
  <span class="flex min-w-0 flex-col gap-0.5" data-rail-text>
    <span class="truncate text-xs font-medium opacity-80">{businessName}</span>
    <span class="font-semibold">{banner.title}</span>
    <span class="font-medium underline underline-offset-4">{m.shell_plan_manage_billing()}</span>
  </span>
</a>
