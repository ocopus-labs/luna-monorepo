<script lang="ts">
  import { cn } from '../utils';
  import { GLYPHS } from './glyphs.generated';
  import { ICON_REGISTRY, ICON_STYLE_SUFFIX, type IconName, type IconVariant } from './registry';

  /**
   * An icon from the registry (`./registry.ts`; Solar, CC BY 4.0). Drawn in
   * `currentColor`, so tokens set its colour; the duotone style's second
   * layer is the same colour at reduced opacity. Decorative by default
   * (`aria-hidden`); pass `label` when the icon alone carries meaning.
   *
   * Sizes: 16 (inline with 14 px text), 20 (default, buttons and nav),
   * 24 (empty states and markers).
   */
  interface Props {
    name: IconName;
    variant?: IconVariant;
    size?: 16 | 20 | 24;
    label?: string;
    class?: string;
  }

  let { name, variant = 'linear', size = 20, label, class: className }: Props = $props();

  const glyph = $derived(GLYPHS[`${ICON_REGISTRY[name]}-${ICON_STYLE_SUFFIX[variant]}`]);
</script>

{#if glyph}
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox={glyph.viewBox}
    width={size}
    height={size}
    class={cn('shrink-0', className)}
    role={label ? 'img' : undefined}
    aria-label={label}
    aria-hidden={label ? undefined : 'true'}
    focusable="false"
  >
    <!-- Static, generated glyph markup from the registry; never user data. -->
    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
    {@html glyph.body}
  </svg>
{/if}
