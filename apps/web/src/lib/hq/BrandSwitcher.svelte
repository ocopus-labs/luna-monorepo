<script lang="ts">
  import {
    fetchBrandOutlets,
    hqAdminKeys,
    type BrandRole,
    type BrandSummary,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, DropdownMenu, Icon } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { browserStaffClient } from '$lib/session/staff';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import { outletOpenable } from './page';

  /**
   * The HQ rail's identity (franchise-plan §5): the brand and the caller's
   * HQ role; the menu lists the brand's outlets (CQ-25: an outlet HQ
   * manages opens its own pages, any other goes to HQ › Outlets), the
   * caller's other brands, the brand list and the way back to their
   * businesses. The outlet list is the Outlets page's query (one cache);
   * its failure only leaves the group out.
   */
  interface Props {
    current: { id: string; name: string; logo: string | null; slug: string; role: BrandRole };
    roleLabel: string;
    /** `null` = the list failed to load. */
    brands: readonly BrandSummary[] | null;
    onSwitch?: () => void;
    replaceState?: boolean;
  }

  let { current, roleLabel, brands, onSwitch, replaceState = false }: Props = $props();

  const client = browserStaffClient();
  const outlets = createQuery(() => ({
    queryKey: hqAdminKeys.outlets(current.id),
    queryFn: () => fetchBrandOutlets(client, current.id),
    gcTime: 60_000,
  }));
  const OUTLETS_SHOWN = 8;
  const hqOutlets = $derived(`/franchise/${encodeURIComponent(current.slug)}/outlets`);

  async function go(href: string) {
    onSwitch?.();
    await goto(href, { replaceState });
  }
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        data-rail-item
        variant="ghost"
        block
        class="h-auto min-h-14 justify-start gap-3 bg-sidebar-accent/60 px-2 text-left hover:bg-sidebar-accent"
      >
        <span class="sr-only">{m.hq_switcher_current()}</span>
        <BusinessMark name={current.name} logo={current.logo} />
        <span class="min-w-0 flex-1" data-rail-text>
          <span class="block truncate text-sm font-medium text-foreground">{current.name}</span>
          <span class="block truncate text-xs text-muted-foreground"
            >{m.hq_brand_hq()} · {roleLabel}</span
          >
        </span>
        <span data-rail-hide class="contents"
          ><Icon name="chevrons-up-down" class="text-muted-foreground" /></span
        >
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content
    side="bottom"
    align="start"
    class="w-(--bits-dropdown-menu-anchor-width) min-w-60"
  >
    {#if outlets.data?.length}
      <DropdownMenu.Group data-testid="hq-switcher-outlets">
        <DropdownMenu.GroupHeading>{m.hq_switcher_outlets()}</DropdownMenu.GroupHeading>
        {#each outlets.data.slice(0, OUTLETS_SHOWN) as o (o.id)}
          <DropdownMenu.Item
            onSelect={() =>
              go(outletOpenable(current.role, o) ? tenantBase(o.type, o.slug) : hqOutlets)}
          >
            <BusinessMark name={o.name} size="sm" />
            <span class="min-w-0 flex-1 truncate">{o.name}</span>
          </DropdownMenu.Item>
        {/each}
        {#if outlets.data.length > OUTLETS_SHOWN}
          <DropdownMenu.Item onSelect={() => go(hqOutlets)}>
            <Icon name="store" />
            {m.hq_switcher_outlets_more()}
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Group>
      <DropdownMenu.Separator />
    {/if}
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading>{m.shell_switcher_brands()}</DropdownMenu.GroupHeading>
      {#if brands === null}
        <DropdownMenu.Item disabled>{m.hq_switcher_failed()}</DropdownMenu.Item>
      {:else}
        {#each brands.filter((b) => !b.incomplete) as brand (brand.id)}
          <DropdownMenu.Item onSelect={() => go(`/franchise/${encodeURIComponent(brand.slug)}`)}>
            <BusinessMark name={brand.name} logo={brand.logo} size="sm" />
            <span class="min-w-0 flex-1 truncate">{brand.name}</span>
            {#if brand.id === current.id}<Icon name="check" label={m.hq_switcher_current()} />{/if}
          </DropdownMenu.Item>
        {/each}
      {/if}
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Item onSelect={() => go('/franchise')}>
      <Icon name="branch" />
      {m.hq_all_brands()}
    </DropdownMenu.Item>
    <DropdownMenu.Item onSelect={() => go('/dashboard')}>
      <Icon name="businesses" />
      {m.shell_all_businesses()}
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>
