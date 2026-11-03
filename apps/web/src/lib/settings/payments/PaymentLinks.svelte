<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Icon, SettingsGroup } from '@ocopus/ui';
  import { paymentsLabel } from '$lib/settings/access';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';

  /**
   * Payments are set up on three pages (the till's methods, UPI and table QR,
   * the online gateways). Each page ends with this group linking the other
   * two the caller can open, so the split reads as one area (UI-0: "payment
   * config split over three nav items").
   */
  interface Props {
    ws: SettingsWorkspace;
    current: 'payment-methods' | 'payments' | 'credentials';
  }

  let { ws, current }: Props = $props();

  const links = $derived(
    [
      {
        id: 'payment-methods' as const,
        href: `${ws.base}/payment-methods`,
        label: m.settings_rail_payment_methods(),
        description: m.settings_u4m_links_methods(),
      },
      {
        id: 'payments' as const,
        href: `${ws.base}/payments`,
        label: paymentsLabel(ws.access),
        description: ws.access.qrOrdering.read
          ? m.settings_u4m_links_upi_qr()
          : m.settings_u4m_links_upi(),
      },
      {
        id: 'credentials' as const,
        href: `${ws.base}/payments/credentials`,
        label: m.settings_rail_credentials(),
        description: m.settings_u4m_links_gateways(),
      },
    ].filter((l) => l.id !== current && ws.access.sections[l.id].read),
  );
</script>

{#if links.length > 0}
  <SettingsGroup
    id="payment-links"
    title={m.settings_u4m_links_title()}
    description={m.settings_u4m_links_desc()}
  >
    {#each links as link (link.id)}
      <a
        href={link.href}
        class="group flex min-h-12 items-center justify-between gap-6 py-4 first:pt-0 last:pb-0"
        data-payment-link={link.id}
      >
        <span class="flex min-w-0 flex-col gap-1">
          <span class="text-sm font-medium text-foreground group-hover:text-primary"
            >{link.label}</span
          >
          <span class="text-[0.8125rem] leading-5 text-pretty text-muted-foreground"
            >{link.description}</span
          >
        </span>
        <Icon name="chevron-right" size={16} class="shrink-0 text-muted-foreground" />
      </a>
    {/each}
  </SettingsGroup>
{/if}
