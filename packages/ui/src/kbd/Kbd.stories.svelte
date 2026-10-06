<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Kbd from './Kbd.svelte';

  const { Story } = defineMeta({ title: 'Data/Kbd', tags: ['autodocs'] });
</script>

<Story name="Shortcut hints">
  {#snippet template()}
    <p class="flex items-center gap-2 text-sm text-muted-foreground">
      Charge <Kbd>F10</Kbd> · Search <Kbd>F2</Kbd> · Close <Kbd>Esc</Kbd>
    </p>
  {/snippet}
</Story>
