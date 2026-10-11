<script lang="ts">
  import { Button, EmptyState, Icon, type IconName } from '@ocopus/ui';
  import type { AdminList } from './list-state.svelte';

  /**
   * An admin table with no rows: with filters in force it says so and
   * offers Reset; without, it's the list's own "nothing yet" line.
   */
  interface Props {
    list: AdminList;
    icon: IconName;
    /** "No businesses yet". */
    title: string;
    description?: string;
  }

  let { list, icon, title, description }: Props = $props();
  const filtered = $derived(list.view.activeFilters > 0);
</script>

{#if filtered}
  <EmptyState
    align="start"
    level={2}
    icon="filter"
    title="No results for these filters"
    description="Nothing matches. Widen the dates, change a filter or reset them all."
  >
    {#snippet actions()}
      <Button variant="outline" onclick={() => list.reset()}
        ><Icon name="close" size={16} /> Reset filters</Button
      >
    {/snippet}
  </EmptyState>
{:else}
  <EmptyState align="start" level={2} {icon} {title} {description} />
{/if}
