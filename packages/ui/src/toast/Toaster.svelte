<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import Button from '../button/Button.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { cn } from '../utils';
  import { toastStore, type ToastTone } from './toast.svelte';

  interface Props {
    /** Accessible name of the region. */
    label?: string;
    dismissLabel?: string;
    class?: string;
  }

  let { label, dismissLabel, class: className }: Props = $props();

  const icons = {
    info: 'info',
    success: 'check-circle',
    warning: 'warning',
    error: 'error',
  } as const;
  // A `top` toast lifts the whole stack to the top (top-right on desktop),
  // clear of every bottom action bar (QA ONB-8).
  const top = $derived(toastStore.items.some((t) => t.placement === 'top'));
  const iconTone: Record<ToastTone, string> = {
    info: 'text-info',
    success: 'text-success',
    warning: 'text-warning-soft-foreground',
    error: 'text-destructive',
  };
</script>

<!-- Two live regions: errors interrupt (assertive), everything else waits (polite). -->
<section
  aria-label={label ?? m.ui_toaster_label()}
  class={cn(
    'pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-[1100] flex flex-col items-center gap-2 px-4',
    'md:inset-x-auto md:right-4 md:bottom-4 md:items-end',
    top && 'top-[calc(0.75rem+env(safe-area-inset-top))] bottom-auto md:top-4 md:bottom-auto',
    className,
  )}
>
  {#each ['polite', 'assertive'] as const as politeness (politeness)}
    <ol aria-live={politeness} class="flex w-full flex-col items-center gap-2 md:items-end">
      {#each toastStore.items.filter((t) => (t.tone === 'error') === (politeness === 'assertive')) as item (item.id)}
        <li
          class="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border bg-popover p-3 pl-4 text-popover-foreground shadow-lg motion-safe:animate-toast-in"
        >
          <Icon name={icons[item.tone]} class={cn('mt-0.5', iconTone[item.tone])} />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
            <p class="text-sm font-medium">{item.title}</p>
            {#if item.description}<p class="text-sm text-muted-foreground">
                {item.description}
              </p>{/if}
            {#if item.action?.style === 'button'}
              <div class="mt-1.5 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onclick={() => {
                    item.action?.onClick();
                    toastStore.dismiss(item.id);
                  }}
                >
                  {item.action.label}
                </Button>
                {#if item.dismissLabel}
                  <!-- A named dismissal ("Later") is a visible choice, not only the X. -->
                  <Button
                    size="sm"
                    variant="ghost"
                    onclick={() => {
                      item.onDismiss?.();
                      toastStore.dismiss(item.id);
                    }}
                  >
                    {item.dismissLabel}
                  </Button>
                {/if}
              </div>
            {:else if item.action}
              <Button
                variant="link"
                size="sm"
                class="h-auto self-start px-0"
                onclick={() => {
                  item.action?.onClick();
                  toastStore.dismiss(item.id);
                }}
              >
                {item.action.label}
              </Button>
            {/if}
          </div>
          <IconButton
            label={dismissLabel ?? m.ui_toast_dismiss()}
            icon="close"
            size="sm"
            class="-my-1 -mr-1 shrink-0 text-muted-foreground"
            onclick={() => {
              item.onDismiss?.();
              toastStore.dismiss(item.id);
            }}
          />
        </li>
      {/each}
    </ol>
  {/each}
</section>
