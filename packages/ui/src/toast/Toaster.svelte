<script lang="ts">
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Info from '@lucide/svelte/icons/info';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import X from '@lucide/svelte/icons/x';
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

  let { label = 'Notifications', dismissLabel = 'Dismiss', class: className }: Props = $props();

  const icons = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert };
  const iconTone: Record<ToastTone, string> = {
    info: 'text-info',
    success: 'text-success',
    warning: 'text-warning-soft-foreground',
    error: 'text-destructive',
  };
</script>

<!-- Two live regions: errors interrupt (assertive), everything else waits (polite). -->
<section
  aria-label={label}
  class={cn(
    'pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-60 flex flex-col items-center gap-2 px-4',
    'md:inset-x-auto md:right-4 md:bottom-4 md:items-end',
    className,
  )}
>
  {#each ['polite', 'assertive'] as const as politeness (politeness)}
    <ol aria-live={politeness} class="flex w-full flex-col items-center gap-2 md:items-end">
      {#each toastStore.items.filter((t) => (t.tone === 'error') === (politeness === 'assertive')) as item (item.id)}
        {@const Icon = icons[item.tone]}
        <li
          class="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border bg-popover p-3 pl-4 text-popover-foreground shadow-lg motion-safe:animate-toast-in"
        >
          <Icon class={cn('mt-0.5 size-5 shrink-0', iconTone[item.tone])} aria-hidden="true" />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
            <p class="text-sm font-medium">{item.title}</p>
            {#if item.description}<p class="text-sm text-muted-foreground">
                {item.description}
              </p>{/if}
            {#if item.action}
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
            label={dismissLabel}
            icon={X}
            size="sm"
            class="-my-1 -mr-1 shrink-0 text-muted-foreground"
            onclick={() => toastStore.dismiss(item.id)}
          />
        </li>
      {/each}
    </ol>
  {/each}
</section>
