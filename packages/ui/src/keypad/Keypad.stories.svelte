<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Keypad from './Keypad.svelte';

  const { Story } = defineMeta({ title: 'Till/Keypad', tags: ['autodocs'] });
</script>

<script lang="ts">
  let typed = $state('');
</script>

<Story name="Cash keypad">
  {#snippet template()}
    <div class="flex max-w-xs flex-col gap-3">
      <p class="text-2xl font-semibold tabular-nums">{typed || '0'}</p>
      <Keypad
        label="Cash received"
        onKey={(k) => (typed = k === 'back' ? typed.slice(0, -1) : typed + k)}
      />
    </div>
  {/snippet}
</Story>

<Story name="PIN (no 00)">
  {#snippet template()}
    <div class="max-w-xs"><Keypad label="Manager PIN" pin onKey={() => {}} /></div>
  {/snippet}
</Story>

<!-- The keypad carries data-private="pause": session replay blocks it and pauses while it is on screen. -->
<Story name="Private in session recordings">
  {#snippet template()}
    <div class="flex max-w-xs flex-col gap-3">
      <p class="text-sm text-muted-foreground">
        Marked data-private="pause": session replay never records it and stops while it is shown.
      </p>
      <Keypad label="Device PIN" pin onKey={() => {}} />
    </div>
  {/snippet}
</Story>
