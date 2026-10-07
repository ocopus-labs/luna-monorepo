<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import Spinner from '../spinner/Spinner.svelte';
  import { cn } from '../utils';

  /**
   * A kitchen line's state as a glyph (orders-kds-brief §9.2): queued is an
   * empty ring, preparing a half-filled ring in the brand colour, ready a
   * check, served a plate, cancelled a cross; in flight is a spinner. The
   * glyph is decoration: the row always says the state in words too.
   */
  interface Props {
    status: string;
    busy?: boolean;
    class?: string;
  }

  let { status, busy = false, class: className }: Props = $props();
</script>

<span
  class={cn('inline-flex size-6 shrink-0 items-center justify-center', className)}
  aria-hidden="true"
>
  {#if busy}
    <Spinner class="size-5 text-muted-foreground" />
  {:else if status === 'pending'}
    <span class="size-5 rounded-full border-2 border-muted-foreground/70"></span>
  {:else if status === 'preparing'}
    <svg viewBox="0 0 20 20" class="size-5 text-primary">
      <circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" stroke-width="2" />
      <path d="M10 3.5 A6.5 6.5 0 0 1 10 16.5 Z" fill="currentColor" />
    </svg>
  {:else if status === 'ready'}
    <Icon name="check-circle" variant="duotone" class="size-6 text-success" />
  {:else if status === 'served'}
    <Icon name="served" class="size-5 text-muted-foreground" />
  {:else if status === 'cancelled'}
    <Icon name="x-circle" class="size-5 text-destructive" />
  {/if}
</span>
