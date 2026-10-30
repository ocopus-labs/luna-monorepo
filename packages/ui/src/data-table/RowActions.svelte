<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface RowAction {
    readonly label: string;
    /** What the item does; or give `href` and the item navigates there. */
    readonly onSelect?: () => void;
    /** A link item ("Open purchase orders"): navigates through the app's router. */
    readonly href?: string;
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

  /**
   * Follow a link item. A real anchor click, so SvelteKit's router (which
   * listens for anchor clicks on the document) navigates without a reload.
   */
  function follow(href: string) {
    const a = document.createElement('a');
    a.href = href;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
  }

  function select(action: RowAction) {
    if (action.href) follow(action.href);
    else action.onSelect?.();
  }
</script>

{#if actions.length > 0}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton
          {...props}
          icon="more"
          size="sm"
          class="size-10"
          label={m.ui_datatable_actions_for({ label })}
        />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {#each actions as action (action.label)}
        {#if action.separatorBefore}<DropdownMenu.Separator />{/if}
        <DropdownMenu.Item variant={action.variant ?? 'default'} onSelect={() => select(action)}>
          {#if action.icon}<Icon name={action.icon} size={16} />{/if}
          {action.label}
        </DropdownMenu.Item>
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/if}
