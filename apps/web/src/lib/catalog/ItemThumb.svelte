<script lang="ts">
  import { cn } from '@ocopus/ui';

  /**
   * An item's photo at list size, or its initial on a quiet tile when there is
   * none (or it fails to load). Decorative: the row's name says what it is.
   */
  interface Props {
    name: string;
    src: string | null;
    class?: string;
  }

  let { name, src, class: className }: Props = $props();
  let failed = $state(false);
  const initial = $derived(name.trim().charAt(0).toUpperCase() || '·');
</script>

<span
  class={cn(
    'flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-sm font-medium text-muted-foreground',
    className,
  )}
  aria-hidden="true"
>
  {#if src && !failed}
    <img
      {src}
      alt=""
      class="size-full object-cover"
      loading="lazy"
      onerror={() => (failed = true)}
    />
  {:else}
    {initial}
  {/if}
</span>
