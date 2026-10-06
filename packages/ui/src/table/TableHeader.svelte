<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  let { class: className, children }: { class?: string; children: Snippet } = $props();
</script>

<thead class={cn('border-b', className)}>
  {@render children()}
</thead>
