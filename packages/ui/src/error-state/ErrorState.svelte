<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import type { Snippet } from 'svelte';
  import Button from '../button/Button.svelte';
  import { cn } from '../utils';
  import { OFFLINE_NOT_SAVED, getOfflineView } from './offline-context';

  /**
   * A section whose load failed (§6.1 `error`). Shows the message it is given
   * (server message for a 4xx, a status sentence for network/5xx) and Retry.
   * Never used for "no data": a failed load is not an empty one.
   *
   * Offline (OFF-04b): when the app shell says the API can't be reached
   * (`setOfflineView`), the section hasn't failed, the device just hasn't
   * saved it: a neutral notice replaces the red error, without Retry (the
   * shell's banner has "Try again"). `ignoreOffline` keeps the error (a
   * write that failed, which the person must know about).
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
    ignoreOffline?: boolean;
  }

  let {
    title,
    message,
    onRetry,
    retryLabel,
    retrying = false,
    level = 3,
    actions,
    class: className,
    ignoreOffline = false,
  }: Props = $props();

  const offline = getOfflineView();
  const calm = $derived(!ignoreOffline && offline?.active === true);
</script>

{#if calm}
  <div
    role="status"
    data-offline-not-saved
    class={cn('flex flex-col items-center justify-center gap-3 px-6 py-8 text-center', className)}
  >
    <span
      class="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"
    >
      <Icon name="wifi-off" variant="duotone" size={24} />
    </span>
    <div class="flex max-w-md flex-col gap-1">
      <svelte:element this={`h${level}`} class="text-base font-semibold text-foreground">
        {OFFLINE_NOT_SAVED.title}
      </svelte:element>
      <p class="text-sm text-muted-foreground">{OFFLINE_NOT_SAVED.message}</p>
    </div>
  </div>
{:else}
  <div
    role="alert"
    class={cn(
      'flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive-soft/40 px-6 py-8 text-center',
      className,
    )}
  >
    <Icon name="error" class="size-6 text-destructive" />
    <div class="flex max-w-md flex-col gap-1">
      <svelte:element this={`h${level}`} class="text-base font-semibold text-foreground">
        {title ?? m.ui_error_title()}
      </svelte:element>
      <p class="text-sm text-muted-foreground">{message}</p>
    </div>
    {#if onRetry || actions}
      <div class="mt-1 flex flex-wrap justify-center gap-2">
        {#if onRetry}
          <Button variant="outline" loading={retrying} onclick={onRetry}
            >{retryLabel ?? m.common_retry()}</Button
          >
        {/if}
        {@render actions?.()}
      </div>
    {/if}
  </div>
{/if}
