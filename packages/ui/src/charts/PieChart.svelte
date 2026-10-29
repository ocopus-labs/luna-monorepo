<script lang="ts">
  import PartsBase, { type PartChartProps } from './PartsBase.svelte';

  /**
   * Parts of one total as a full pie (VIZ-3). Same rules as `DonutChart`
   * (at most 6 slices sorted, the rest in a grey "Other", every slice named
   * in the legend beside it); use the donut unless there is no total worth
   * showing. Never for close values or changes over time: a bar reads those
   * better. Draws with the `radial` part.
   */
  let props: PartChartProps = $props();
</script>

<PartsBase {...props} variant="pie" />
