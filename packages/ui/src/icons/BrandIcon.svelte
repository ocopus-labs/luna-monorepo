<script lang="ts">
  import { cn } from '../utils';
  import sprite from './brand-icons.svg?no-inline';
  import type { BrandIconName } from './brand';

  /**
   * A brand mark (Instagram, WhatsApp…) from the sprite file, in
   * `currentColor` like `Icon`. The file is fetched once, only where a mark
   * is drawn, so the marks add no JavaScript beyond its URL. Decorative by
   * default; the link or button around it carries the name. An external
   * `<use href>` only resolves same-origin: if assets ever move to a CDN on
   * another origin, inline the symbols instead.
   */
  interface Props {
    name: BrandIconName;
    size?: 16 | 20 | 24;
    label?: string;
    class?: string;
  }

  let { name, size = 20, label, class: className }: Props = $props();
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 24 24"
  width={size}
  height={size}
  class={cn('shrink-0', className)}
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
  focusable="false"
>
  <use href={`${sprite}#${name}`} />
</svg>
