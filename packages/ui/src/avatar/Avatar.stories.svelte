<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Avatar from './Avatar.svelte';

  const { Story } = defineMeta({ title: 'Data/Avatar', component: Avatar, tags: ['autodocs'] });
</script>

<Story name="Sizes">
  {#snippet template()}
    <div class="flex items-center gap-3">
      <Avatar name="Asha Rao" size="sm" />
      <Avatar name="Asha Rao" size="md" />
      <Avatar name="Asha Rao" size="lg" />
      <Avatar name="Asha Rao" size="xl" alt="Asha Rao" />
    </div>
  {/snippet}
</Story>

<Story
  name="Broken photo falls back"
  args={{ name: 'Chandra', src: '/missing.webp', size: 'lg' }}
/>
