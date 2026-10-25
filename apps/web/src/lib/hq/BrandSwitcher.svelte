<script lang="ts">
  import type { BrandSummary } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, DropdownMenu, Icon } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';

  /**
   * The HQ rail's identity (franchise-plan §5): the brand and the caller's
   * HQ role; the menu lists the caller's other brands, the brand list and
   * the way back to their businesses.
   */
  interface Props {
    current: { id: string; name: string; logo: string | null };
    roleLabel: string;
    /** `null` = the list failed to load. */
    brands: readonly BrandSummary[] | null;
    onSwitch?: () => void;
    replaceState?: boolean;
  }

  let { current, roleLabel, brands, onSwitch, replaceState = false }: Props = $props();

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
