<script lang="ts">
  import { Button, Icon, Table } from '@ocopus/ui';
  import type { AdminList } from './list-state.svelte';
  import type { SortOrder } from './list-url';

  /**
   * A sortable column header: the server sorts (the list's allowlist), the
   * header shows the direction and carries `aria-sort`. A new column starts
   * at `first`: newest or largest first for times and amounts, A→Z for text.
   */
  interface Props {
    list: AdminList;
    key: string;
    label: string;
    first?: SortOrder;
    numeric?: boolean;
    class?: string;
  }

  let { list, key, label, first = 'desc', numeric = false, class: className }: Props = $props();

  const active = $derived(list.view.sortBy === key);
  const order = $derived(list.view.sortOrder);
  const ariaSort = $derived(
    active ? (order === 'asc' ? 'ascending' : 'descending') : ('none' as const),
  );
  const next = $derived(
    active
      ? order === 'asc'
        ? 'descending'
        : 'ascending'
      : first === 'asc'
        ? 'ascending'
        : 'descending',
  );
</script>

<Table.Head {numeric} class={className} aria-sort={ariaSort}>
  <Button
    variant="ghost"
    size="sm"
    class="-mx-2 gap-1.5 px-2 text-xs font-medium {active
      ? 'text-foreground'
      : 'text-muted-foreground'} hover:text-foreground"
    aria-label="{label}, sort {next}"
    onclick={() => list.sort(key, first)}
  >
    {label}
    <Icon
      name={active ? (order === 'asc' ? 'sort-asc' : 'sort-desc') : 'chevrons-up-down'}
      size={16}
      class={active ? '' : 'opacity-50'}
    />
  </Button>
</Table.Head>
