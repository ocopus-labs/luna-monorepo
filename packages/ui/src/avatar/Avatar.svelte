<script lang="ts">
  import { cn } from '../utils';
  import Img from '../image/Img.svelte';
  import type { ImageInput } from '../image/image-source';

  /**
   * A person's photo, or their initial on the accent tint when there is no
   * photo or it fails to load. Decorative by default (the name is always
   * next to it); pass `alt` when the avatar stands alone.
   */
  interface Props {
    name: string;
    /** A URL, or a ready image (`imageRef(…, 'avatar')`) with srcset and fallback. */
    src?: ImageInput;
    /** 32, 40, 56 or 80 px. */
    size?: 'sm' | 'md' | 'lg' | 'xl';
    alt?: string;
    class?: string;
  }

  let { name, src = null, size = 'md', alt, class: className }: Props = $props();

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
  <Img image={src} class="size-full object-cover" referrerpolicy="no-referrer" loading="eager">
    {#snippet fallback()}{initial}{/snippet}
  </Img>
</span>
