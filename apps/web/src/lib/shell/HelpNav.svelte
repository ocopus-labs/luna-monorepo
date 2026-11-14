<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { BrandSummary } from '@ocopus/client-core';
  import { Sidebar } from '@ocopus/ui';
  import { currentHelpLinks, helpIcon, helpLabel } from './help-links';

  /**
   * The More sheet's tail (CQ-10, RE-11): Brand HQ for brand members (it is
   * otherwise only inside the business switcher), "Turn on the Assistant"
   * for an owner whose business has it off, then Help & support. In-app rows
   * go through `onNavigate` like the nav above; web pages open in a new tab.
   */
  interface Props {
    brands?: readonly BrandSummary[] | null;
    /** Settings › Features, when the Assistant is off and this person can turn it on. */
    assistantHref?: string | null;
    onNavigate?: (event: MouseEvent) => void;
  }

  let { brands = null, assistantHref = null, onNavigate }: Props = $props();
  const links = currentHelpLinks();
  const brandList = $derived(brands ?? []);
</script>

{#if brandList.length > 0}
  <Sidebar.Nav label={m.hq_brand_hq()}>
    <Sidebar.Group label={m.hq_brand_hq()}>
      {#each brandList as brand (brand.id)}
        <Sidebar.Item
          href="/franchise/{encodeURIComponent(brand.slug)}"
          label={brand.incomplete ? `${brand.name} · ${m.hq_badge_draft()}` : brand.name}
          icon="branch"
          onclick={onNavigate}
        />
      {/each}
    </Sidebar.Group>
  </Sidebar.Nav>
{/if}

<Sidebar.Nav label={m.shell_help_title()}>
  <Sidebar.Group label={m.shell_help_title()}>
    {#if assistantHref}
      <Sidebar.Item
        href={assistantHref}
        label={m.shell_help_assistant_off()}
        icon="assistant"
        onclick={onNavigate}
      />
    {/if}
    {#each links as link (link.id)}
      <Sidebar.Item
        href={link.href}
        label={helpLabel(link.id)}
        icon={helpIcon(link.id)}
        external={link.external}
      />
    {/each}
  </Sidebar.Group>
</Sidebar.Nav>
