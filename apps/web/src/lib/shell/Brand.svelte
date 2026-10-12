<script lang="ts">
  import { BRAND } from '@ocopus/brand';
  import markSvg from '@ocopus/brand/assets/mark.svg?raw';
  import wordmarkSvg from '@ocopus/brand/assets/wordmark.svg?raw';
  import { cn } from '@ocopus/ui';

  /**
   * The Luna logo for Luna's own chrome (auth, account, admin, setup, public
   * pages): the mark in Lime on the Ink tile (the app icon), then the
   * outlined wordmark in the text colour. Brand colours, not the business
   * palette. `name` is `PUBLIC_APP_NAME`: when a preview overrides it, the
   * name is set as text instead of the Luna wordmark.
   */
  let { name, class: className }: { name: string; class?: string } = $props();

  const inner = (svg: string) => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  const box = (svg: string) => /viewBox="([^"]+)"/.exec(svg)?.[1] ?? '0 0 64 64';
  const mark = inner(markSvg);
  const word = inner(wordmarkSvg);
  const wordBox = box(wordmarkSvg);
  const isBrand = $derived(name === BRAND.name);
</script>

<span class={cn('inline-flex items-center gap-2.5 text-foreground', className)}>
  <span
    class="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-brand-ink text-brand-lime"
    aria-hidden="true"
  >
    <svg viewBox="0 0 64 64" class="size-5">
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- our own build-time SVG asset -->
      {@html mark}
    </svg>
  </span>
  {#if isBrand}
    <span data-rail-text class="inline-flex items-center">
      <svg viewBox={wordBox} class="h-[1.05rem] w-auto" role="img" aria-label={name}>
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- our own build-time SVG asset -->
        {@html word}
      </svg>
    </span>
  {:else}
    <span class="text-[1.0625rem] leading-none font-semibold tracking-tight" data-rail-text
      >{name}</span
    >
  {/if}
</span>
