<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Bell from '@lucide/svelte/icons/bell';
  import Trash from '@lucide/svelte/icons/trash-2';
  import IconButton from './IconButton.svelte';

  const { Story } = defineMeta({
    title: 'Actions/IconButton',
    component: IconButton,
    tags: ['autodocs'],
  });
</script>

<Story name="Sizes and variants">
  {#snippet template()}
    <div class="flex items-center gap-3">
      <IconButton label="Notifications" icon={Bell} size="sm" />
      <IconButton label="Notifications" icon={Bell} />
      <IconButton label="Notifications" icon={Bell} variant="outline" />
      <IconButton label="Delete" icon={Trash} variant="destructive" size="touch" />
    </div>
  {/snippet}
</Story>
