<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Bell from '@lucide/svelte/icons/bell';
  import Tooltip from './Tooltip.svelte';
  import IconButton from '../icon-button/IconButton.svelte';

  const { Story } = defineMeta({ title: 'Overlays/Tooltip', tags: ['autodocs'] });
</script>

<Story name="On an icon button">
  {#snippet template()}
    <div class="p-10">
      <Tooltip content="Notifications" side="bottom">
        {#snippet trigger(props)}
          <IconButton {...props} label="Notifications" icon={Bell} variant="outline" />
        {/snippet}
      </Tooltip>
    </div>
  {/snippet}
</Story>
