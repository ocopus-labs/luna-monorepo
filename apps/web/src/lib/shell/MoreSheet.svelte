<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { BrandSummary, BusinessSummary } from '@ocopus/client-core';
  import { Sheet } from '@ocopus/ui';
  import type { ShellNavGroup } from '$lib/nav/tenant-nav';
  import BusinessSwitcher from './BusinessSwitcher.svelte';
  import HelpNav from './HelpNav.svelte';
  import NavGroups from './NavGroups.svelte';

  /**
   * The mobile "More" sheet (design ref R06, FND-FR-119): identity, the
   * business switcher, the full nav from the same list as the sidebar, then
   * Brand HQ and Help & support (CQ-10).
   * It is a modal Sheet (focus trapped, Escape closes); the shell owns `open`
   * so the back gesture closes it too.
   */
  interface Props {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Choosing an item: navigate replacing the sheet's history entry. */
    onNavigate: (href: string) => void;
    returnFocusTo: HTMLElement | null;
    user: { name: string; email: string };
    roleLabel: string;
    business: { id: string; name: string; logo?: string | null };
    businesses: readonly BusinessSummary[] | null;
    brands?: readonly BrandSummary[] | null;
    groups: readonly ShellNavGroup[];
    activeHref: string | null;
    /** Per item, before navigating (the assistant opens its panel). */
    onItem?: (id: string, event: MouseEvent) => void;
    /** Settings › Features when the Assistant is off and this person can turn it on (RE-11). */
    assistantHref?: string | null;
  }

  let {
    open,
    onOpenChange,
    onNavigate,
    returnFocusTo,
    user,
    roleLabel,
    business,
    businesses,
    brands = null,
    groups,
    activeHref,
    onItem,
    assistantHref = null,
  }: Props = $props();

  function interceptNav(event: MouseEvent) {
    const anchor = (event.currentTarget as HTMLElement | null)?.closest('a');
    if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(anchor.getAttribute('href') ?? '/');
  }
</script>

<Sheet.Root bind:open={() => open, onOpenChange}>
  <Sheet.Content
    side="bottom"
    class="h-[calc(100dvh-0.5rem)] gap-5 px-3 pt-4"
    onCloseAutoFocus={(event: Event) => {
      event.preventDefault();
      returnFocusTo?.focus();
    }}
  >
    <Sheet.Header class="px-2 pr-12">
      <Sheet.Title>{user.name || user.email}</Sheet.Title>
      <Sheet.Description>{user.email} · {roleLabel}</Sheet.Description>
    </Sheet.Header>

    <BusinessSwitcher current={business} {roleLabel} {businesses} {brands} replaceState />

    <NavGroups
      {groups}
      {activeHref}
      label={m.shell_nav_all_sections()}
      onNavigate={interceptNav}
      {onItem}
    />

    <HelpNav {brands} {assistantHref} onNavigate={interceptNav} />
  </Sheet.Content>
</Sheet.Root>
