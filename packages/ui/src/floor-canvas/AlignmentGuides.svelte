<script lang="ts">
  import type { Guide } from '@ocopus/domain/browser';

  /** Smart-guide lines while moving (tables-brief §4.5): edges and centres that line up, in the accent colour. */
  let { guides }: { guides: readonly Guide[] } = $props();
</script>

<g aria-hidden="true" pointer-events="none">
  {#each guides as g, i (i)}
    {#if g.axis === 'x'}
      <line x1={g.at} y1={g.from} x2={g.at} y2={g.to} class="stroke-primary" stroke-width="1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke" />
    {:else}
      <line x1={g.from} y1={g.at} x2={g.to} y2={g.at} class="stroke-primary" stroke-width="1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke" />
    {/if}
  {/each}
</g>
