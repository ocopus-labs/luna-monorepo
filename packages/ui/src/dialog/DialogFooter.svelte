<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { dialogFooter } from './surface';

  let { class: className, children }: { class?: string; children?: Snippet } = $props();
</script>

<div class={cn(dialogFooter, className)}>
  {@render children?.()}
</div>
