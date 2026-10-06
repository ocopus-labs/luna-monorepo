<script lang="ts">
  import { Alert } from '@ocopus/ui';
  import type { Snippet } from 'svelte';

  /**
   * The one form-level message slot above the fields. Keeps a polite live
   * region mounted so notices that arrive later are still announced.
   */
  interface Props {
    tone?: 'info' | 'success' | 'warning' | 'destructive';
    title?: string;
    message?: string | null;
    children?: Snippet;
  }

  let { tone = 'destructive', title, message = null, children }: Props = $props();
</script>

{#if message || children}
  <Alert {tone} {title}>
    {#if children}{@render children()}{:else}{message}{/if}
  </Alert>
{/if}
