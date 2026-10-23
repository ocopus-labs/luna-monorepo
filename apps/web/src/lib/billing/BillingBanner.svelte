<script lang="ts">
  import type { BillingBanner } from '@ocopus/client-core';
  import { Button, Icon, IconButton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * pa24: the plan banner across the top of the business shell. A labelled
   * region, not a live alert: it is on every page, so it shouldn't
   * interrupt. Owners get the action into the billing page; everyone else
   * reads the state only.
   */
  interface Props {
    banner: BillingBanner;
    href: string | null;
    /** The grant notice only (pricing v3 P3): the owner may hide it. */
    ondismiss?: () => void;
  }

  let { banner, href, ondismiss }: Props = $props();

  const tone = $derived(
    banner.tone === 'destructive'
      ? 'border-destructive/30 bg-destructive-soft text-destructive-soft-foreground'
      : banner.tone === 'warning'
        ? 'border-warning/40 bg-warning-soft text-warning-soft-foreground'
        : 'border-info/30 bg-info-soft text-info-soft-foreground',
  );
</script>

<section
  aria-label={m.billing_banner_aria()}
  data-banner={banner.kind}
  class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 text-sm sm:px-8 lg:px-12 {tone}"
>
  <Icon
    name={banner.tone === 'info' ? 'info' : 'warning'}
    size={16}
    class="shrink-0 self-start sm:self-center"
  />
  <p class="min-w-0 flex-1 text-pretty">
    <span class="font-medium">{banner.title}.</span>
    {banner.body}
  </p>
  {#if href}
    <Button size="sm" variant="outline" {href}>{banner.action}</Button>
  {/if}
  {#if ondismiss}
    <IconButton
      label={m.billing_grant_banner_dismiss()}
      icon="close"
      size="sm"
      class="shrink-0"
      onclick={ondismiss}
    />
  {/if}
</section>
