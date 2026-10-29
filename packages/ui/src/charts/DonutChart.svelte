<script lang="ts">
  import PartsBase, { type PartChartProps } from './PartsBase.svelte';

  /**
   * Parts of one total (VIZ-3), the total in the centre: the payment mix,
   * sales by channel, orders by source. Prefer it to `PieChart`: the ring
   * reads as shares and the hole holds the answer.
   *
   * At most 6 slices (`max`), biggest first; the rest and every slice under
   * 3 % (`minShare`) go into one grey "Other" (its items named in the
   * tooltip and the table). Every slice is named in the legend beside the
   * ring with its figure and share, so the canvas carries no labels that
   * could collide. Items without a figure or below zero are left out and
   * said so under the chart. Tap a slice for its card; ←/→ read each slice.
   * Draws with the `radial` part.
   */
  interface Props extends PartChartProps {
    /** Caption over the centre total ("Collected"). */
    centerLabel?: string;
    /** Centre figure; default the parts' total in `scale`. */
    centerValue?: string;
  }

  let props: Props = $props();
</script>

<PartsBase {...props} variant="donut" />
