<script lang="ts">
  /**
   * Diagonal hatched-stripe fill for pending data, from EvilCharts SV
   * (`layerchart-bar-chart/defs/hatched-pattern.svelte`, MIT, see NOTICE.md),
   * adapted to fill with `currentColor` instead of the series gradient so it
   * takes a `chart-*` or status token from the parent's text colour.
   */
  let { id }: { id: string } = $props();
</script>

<pattern
  id={`${id}-hatched-mask-pattern`}
  x="0"
  y="0"
  width="5"
  height="5"
  patternUnits="userSpaceOnUse"
  patternTransform="rotate(-45)"
>
  <rect width="5" height="5" fill="white" fill-opacity={0.3} />
  <rect width="1.5" height="5" fill="white" fill-opacity={1} />
</pattern>
<mask id={`${id}-hatched-mask`}>
  <rect width="100%" height="100%" fill={`url(#${id}-hatched-mask-pattern)`} />
</mask>
