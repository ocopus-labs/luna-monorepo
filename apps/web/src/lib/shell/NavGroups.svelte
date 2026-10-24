<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Sidebar } from '@ocopus/ui';
  import { navIcon } from '$lib/nav/icons';
  import type { ShellNavGroup } from '$lib/nav/tenant-nav';
  import { approvals } from '$lib/orders/approvals.svelte';
  import { navGroupLabel, navItemLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The grouped, capability-filtered nav. The sidebar and the More sheet both
   * render this component from the same list, so their items and group order
   * are identical by construction (FND-FR-14, -119).
   */
  interface Props {
    groups: readonly ShellNavGroup[];
    activeHref: string | null;
    label: string;
    /** Owners' plan-locked items link to billing (§4.3). */
    upgradeHref?: string;
    onNavigate?: (event: MouseEvent) => void;
    /** Per item, before navigating; `preventDefault()` keeps the page. */
    onItem?: (id: string, event: MouseEvent) => void;
  }

  let {
    groups,
    activeHref,
    label,
    upgradeHref = '/dashboard/billing',
    onNavigate,
    onItem,
  }: Props = $props();
  const vertical = $derived(businessVertical());
</script>

<Sidebar.Nav {label}>
  {#each groups as group (group.id)}
    <Sidebar.Group label={group.id === 'overview' ? undefined : navGroupLabel(group, vertical)}>
      {#each group.items as item (item.id)}
        <Sidebar.Item
          href={item.visibility === 'locked' ? upgradeHref : item.href}
          label={navItemLabel(item, vertical)}
          icon={navIcon(item.icon)}
          active={item.href === activeHref}
          locked={item.visibility === 'locked'}
          count={item.badge === 'pendingApprovals' ? approvals.count : null}
          countLabel={m.shell_nav_waiting_approval()}
          onclick={(event: MouseEvent) => {
            onItem?.(item.id, event);
            if (!event.defaultPrevented) onNavigate?.(event);
          }}
        />
      {/each}
    </Sidebar.Group>
  {/each}
</Sidebar.Nav>
