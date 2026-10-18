<script lang="ts">
  import type { Snippet } from 'svelte';
  import { richParts } from './rich';

  /** A translated sentence with `slot()` placeholders; `part` renders each slot by name. */
  let { text, part }: { text: string; part: Snippet<[string]> } = $props();
  const pieces = $derived(richParts(text));
</script>

{#each pieces as piece, i (i)}{#if 'slot' in piece}{@render part(
      piece.slot,
    )}{:else}{piece.text}{/if}{/each}
