<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import type { Snippet } from 'svelte';
  import Button from '../button/Button.svelte';
  import { cn } from '../utils';

  /**
   * A section whose load failed (§6.1 `error`). Shows the message it is given
   * (server message for a 4xx, a status sentence for network/5xx) and Retry.
   * Never used for "no data": a failed load is not an empty one.
   */
  interface Props {
    title?: string;
    message: string;
    onRetry?: () => void;
    retryLabel?: string;
    retrying?: boolean;
    level?: 2 | 3 | 4;
    actions?: Snippet;
    class?: string;
  }

  let {
    title = "Couldn't load this",
    message,
    onRetry,
    retryLabel = 'Retry',
    retrying = false,
    level = 3,
    actions,
    class: className,
  }: Props = $props();
</script>

<div
  role="alert"
  class={cn(
    'flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive-soft/40 px-6 py-8 text-center',
    className,
  )}
>
  <CircleAlert class="size-6 text-destructive" aria-hidden="true" />
  <div class="flex max-w-md flex-col gap-1">
    <svelte:element this={`h${level}`} class="text-base font-semibold text-foreground">
      {title}
    </svelte:element>
    <p class="text-sm text-muted-foreground">{message}</p>
  </div>
  {#if onRetry || actions}
    <div class="mt-1 flex flex-wrap justify-center gap-2">
      {#if onRetry}
        <Button variant="outline" loading={retrying} onclick={onRetry}>{retryLabel}</Button>
      {/if}
      {@render actions?.()}
    </div>
  {/if}
</div>
