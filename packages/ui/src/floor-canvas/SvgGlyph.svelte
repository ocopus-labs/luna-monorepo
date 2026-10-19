<script lang="ts">
  import { GLYPHS } from '../icons/glyphs-duotone.generated';
  import { ICON_REGISTRY, ICON_STYLE_SUFFIX, type IconName } from '../icons/registry';

  /** A registry icon placed inside an SVG scene (x, y = top-left; size in scene units). Decorative. */
  let { name, x, y, size, class: className }: { name: IconName; x: number; y: number; size: number; class?: string } = $props();
  const glyph = $derived(GLYPHS[`${ICON_REGISTRY[name]}-${ICON_STYLE_SUFFIX.duotone}`]);
</script>

{#if glyph}
  <svg {x} {y} width={size} height={size} viewBox={glyph.viewBox} class={className} aria-hidden="true" focusable="false">
    <!-- Static, generated glyph markup from the registry; never user data. -->
    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
    {@html glyph.body}
  </svg>
{/if}
