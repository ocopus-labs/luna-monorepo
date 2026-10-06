<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  let { class: className, children }: { class?: string; children: Snippet } = $props();
</script>

<tbody class={cn('[&>tr:last-child]:border-b-0', className)}>
  {@render children()}
</tbody>
