<script lang="ts">
  /**
   * A legend swatch for a line mark: a 20 px stroke, solid or dashed (VIZ-7).
   * At the old 12 px a CSS dashed border drew one dash and a gap, so
   * "Transfer" and "In transit" looked the same; three 4 px dashes with 4 px
   * gaps read as dashed at legend size, and match the map's and the line
   * charts' dash.
   */
  interface Props {
    dashed?: boolean;
    /** A CSS colour (`var(--chart-2)`): set as a style, so `var()` works. */
    colour: string | undefined;
  }

  let { dashed = false, colour }: Props = $props();
</script>

<svg
  class="inline-block shrink-0"
  width="20"
  height="4"
  viewBox="0 0 20 4"
  aria-hidden="true"
  data-swatch={dashed ? 'dashed' : 'line'}
>
  <line
    x1="0"
    y1="2"
    x2="20"
    y2="2"
    style:stroke={colour}
    stroke-width="2"
    stroke-dasharray={dashed ? '4 4' : undefined}
  />
</svg>
