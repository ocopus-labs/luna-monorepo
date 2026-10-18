<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Icon } from '@ocopus/ui';
  import type { BusinessSummary } from '@ocopus/client-core';
  import { Button, DropdownMenu } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { tenantBase } from '$lib/tenant/paths';
  import BusinessMark from './BusinessMark.svelte';

  /**
   * Business switcher (design ref R14, FND-FR-08): current business and the
   * caller's role; the menu lists every business they can open. Switching is
   * a navigation to the other tenant, whose layout loads its own context; the
   * old business's queries are released by the shell (FND-FR-09).
   */
  interface Props {
    current: { id: string; name: string; logo?: string | null };
    roleLabel: string;
    /** `null` = the list failed to load (shown as such, never as empty). */
    businesses: readonly BusinessSummary[] | null;
    onSwitch?: () => void;
    /** Replace the current history entry (used from the More sheet). */
    replaceState?: boolean;
    /** Where the menu opens: below the switcher at the top of the rail. */
    side?: 'top' | 'bottom';
    class?: string;
  }

  let {
    current,
    roleLabel,
    businesses,
    onSwitch,
    replaceState = false,
    side = 'bottom',
    class: className,
  }: Props = $props();

  async function open(business: BusinessSummary) {
    onSwitch?.();
    if (business.id !== current.id) {
      await goto(`${tenantBase(business.type, business.slug)}/dashboard`, { replaceState });
    }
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
        class="h-auto min-h-14 justify-start gap-3 bg-sidebar-accent/60 px-2 text-left hover:bg-sidebar-accent {className ??
          ''}"
      >
        <span class="sr-only">{m.shell_switcher_current()}</span>
        <BusinessMark name={current.name} logo={current.logo} />
        <span class="min-w-0 flex-1" data-rail-text>
          <span class="block truncate text-sm font-medium text-foreground">{current.name}</span>
          <span class="block truncate text-xs text-muted-foreground">{roleLabel}</span>
        </span>
        <span data-rail-hide class="contents"
          ><Icon name="chevrons-up-down" class="text-muted-foreground" /></span
        >
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content {side} align="start" class="w-(--bits-dropdown-menu-anchor-width) min-w-60">
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading>{m.shell_switcher_heading()}</DropdownMenu.GroupHeading>
      {#if businesses === null}
        <DropdownMenu.Item disabled>{m.shell_switcher_failed()}</DropdownMenu.Item>
      {:else}
        {#each businesses as business (business.id)}
          <DropdownMenu.Item onSelect={() => open(business)}>
            <BusinessMark name={business.name} logo={business.logo} size="sm" />
            <span class="min-w-0 flex-1 truncate">{business.name}</span>
            {#if business.id === current.id}<Icon
                name="check"
                label={m.shell_switcher_current_business()}
              />{/if}
          </DropdownMenu.Item>
        {/each}
      {/if}
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Item
      onSelect={() => {
        onSwitch?.();
        goto('/dashboard', { replaceState });
      }}
    >
      <Icon name="businesses" />
      {m.shell_all_businesses()}
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>
