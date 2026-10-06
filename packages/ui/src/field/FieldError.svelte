<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { getFieldContext } from './context';

  interface Props {
    /** The message; when empty or absent nothing renders and the field is valid. */
    message?: string | null;
    class?: string;
    children?: Snippet;
  }

  let { message, class: className, children }: Props = $props();
  const field = getFieldContext();
  const visible = $derived(!!message || !!children);

  // While shown, the error marks the control invalid and joins its describedby.
  $effect(() => {
    if (visible) return field?.registerError();
  });
</script>

{#if visible}
  <p id={field?.errorId} class={cn('text-sm font-medium text-destructive', className)}>
    {#if children}{@render children()}{:else}{message}{/if}
  </p>
{/if}
