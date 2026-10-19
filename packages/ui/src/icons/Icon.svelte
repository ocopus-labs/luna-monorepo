<script module lang="ts">
  import { GLYPHS as LINEAR } from './glyphs-linear.generated';
  import { GLYPHS as SERVER_DUOTONE } from '#server-duotone';
  import type { Glyph } from './glyph';

  /**
   * The duotone glyphs (twice the bytes of linear) load on first use in the
   * browser rather than with every route's first JS (perf plan §2.6.2). The
   * server renders them straight away (`#server-duotone` is empty in the
   * browser build, see package.json `imports`) and hydration keeps the
   * server's markup, so a server-rendered page never changes. In the app
   * build and after a client navigation, a duotone icon shows its linear
   * twin for the moment the chunk takes to arrive (from the app bundle or
   * the service worker).
   */
  let duotone = $state<Record<string, Glyph> | null>(SERVER_DUOTONE);
  let loading: Promise<unknown> | null = null;

  function loadDuotone(): void {
    loading ??= import('./glyphs-duotone.generated')
      .then((m) => (duotone = m.GLYPHS))
      .catch(() => (loading = null));
  }
</script>

<script lang="ts">
  import { cn } from '../utils';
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

  $effect.pre(() => {
    if (variant === 'duotone' && !duotone) loadDuotone();
  });

  const glyph = $derived.by(() => {
    const base = ICON_REGISTRY[name];
    if (variant === 'duotone' && duotone) return duotone[`${base}-${ICON_STYLE_SUFFIX.duotone}`];
    return LINEAR[`${base}-${ICON_STYLE_SUFFIX.linear}`];
  });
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
