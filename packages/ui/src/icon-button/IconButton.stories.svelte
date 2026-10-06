<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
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
      <IconButton label="Notifications" icon="bell" size="sm" />
      <IconButton label="Notifications" icon="bell" />
      <IconButton label="Notifications" icon="bell" variant="outline" />
      <IconButton label="Delete" icon="trash" variant="destructive" size="touch" />
    </div>
  {/snippet}
</Story>
