<script lang="ts">
  import { cn } from '../utils';

  /**
   * A person's photo, or their initial on the accent tint when there is no
   * photo or it fails to load. Decorative by default (the name is always
   * next to it); pass `alt` when the avatar stands alone.
   */
  interface Props {
    name: string;
    src?: string | null;
    /** 32, 40, 56 or 80 px. */
    size?: 'sm' | 'md' | 'lg' | 'xl';
    alt?: string;
    class?: string;
  }

  let { name, src = null, size = 'md', alt, class: className }: Props = $props();

  let failed = $state<string | null>(null);
  const showImage = $derived(!!src && failed !== src);
  const initial = $derived((name.trim().charAt(0) || '?').toUpperCase());
  const sizes = {
    sm: 'size-8 text-sm',
    md: 'size-10 text-base',
    lg: 'size-14 text-xl',
    xl: 'size-20 text-[1.75rem]',
  } as const;
</script>

<span
  class={cn(
    'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent font-semibold text-accent-foreground select-none',
    sizes[size],
    className,
  )}
  role={alt ? 'img' : undefined}
  aria-label={alt}
  aria-hidden={alt ? undefined : 'true'}
>
  {#if showImage}
    <img
      {src}
      alt=""
      class="size-full object-cover"
      referrerpolicy="no-referrer"
      onerror={() => (failed = src)}
    />
  {:else}
    {initial}
  {/if}
</span>
