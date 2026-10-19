<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface RowAction {
    readonly label: string;
    readonly onSelect: () => void;
    readonly icon?: IconName;
    readonly variant?: 'default' | 'destructive';
    readonly separatorBefore?: boolean;
  }
</script>

<script lang="ts">
  import { DropdownMenu } from '../dropdown-menu';
  import Icon from '../icons/Icon.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { m } from '@ocopus/i18n/messages';

  /** The row actions menu (`actionsColumn`): one labelled "more" button per row. */

  let { actions, label }: { actions: readonly RowAction[]; label: string } = $props();
</script>

{#if actions.length > 0}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton
          {...props}
          icon="more"
          size="sm"
          label={m.ui_datatable_actions_for({ label })}
        />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {#each actions as action (action.label)}
        {#if action.separatorBefore}<DropdownMenu.Separator />{/if}
        <DropdownMenu.Item variant={action.variant ?? 'default'} onSelect={action.onSelect}>
          {#if action.icon}<Icon name={action.icon} size={16} />{/if}
          {action.label}
        </DropdownMenu.Item>
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/if}
