<script lang="ts">
  import { code128Widths, isCode128B } from '@ocopus/client-core';

  /**
   * RX-19: a Code 128 (code set B) barcode as SVG, the same bars the thermal
   * printers draw (`@ocopus/print`), for the browser receipt's invoice
   * number. Crisp at any print resolution; a value code set B can't carry
   * draws nothing.
   */
  let { value, height = 48 }: { value: string; height?: number } = $props();

  const QUIET = 10;
  const bars = $derived.by(() => {
    if (!isCode128B(value)) return null;
    const widths = code128Widths(value);
    const out: { x: number; w: number }[] = [];
    let x = QUIET;
    widths.forEach((w, i) => {
      if (i % 2 === 0) out.push({ x, w });
      x += w;
    });
    return { rects: out, total: x + QUIET };
  });
</script>

{#if bars}
  <svg
    viewBox="0 0 {bars.total} {height}"
    preserveAspectRatio="none"
    class="mx-auto block h-12 w-full max-w-[60mm] text-foreground"
    shape-rendering="crispEdges"
    role="img"
    aria-label={value}
    data-invoice-barcode={value}
  >
    {#each bars.rects as r, i (i)}
      <rect x={r.x} y="0" width={r.w} {height} fill="currentColor" />
    {/each}
  </svg>
{/if}
