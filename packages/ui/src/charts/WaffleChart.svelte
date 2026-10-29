<script lang="ts">
  import PartsBase, { type PartChartProps } from './PartsBase.svelte';

  /**
   * Shares people can count (VIZ-3): a 10 × 10 grid, each square 1 % of
   * the total ("38 of 100 bills were UPI", "how much of today's takings is
   * still pending"). Friendlier than a pie for one or two parts that matter,
   * and good for a share of people or bills. Same grouping as `DonutChart`
   * (at most 6 parts sorted, the rest in a grey "Other"); every part gets
   * at least one square; a `pending` part is hatched ("not yet"). The legend
   * beside it names every part and says what a square is. Draws with the
   * `custom` part only.
   */
  interface Props extends PartChartProps {
    /** Line under the legend; default "Each square is 1% of {total}". */
    unitText?: string;
  }

  let props: Props = $props();
</script>

<PartsBase {...props} variant="waffle" />
