<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { PartSlice } from './options/parts';

  /**
   * The text equivalent of a part-of-whole chart: every item on its own
   * row (those drawn inside "Other" say so), its figure and share, and the
   * total. The caller's preformatted strings; nothing re-summed but the
   * total (one currency per chart).
   */
  interface Props {
    label: string;
    items: readonly PartSlice[];
    /** Ids drawn inside "Other". */
    inOther?: ReadonlySet<string>;
    totalDisplay: string;
    itemLabel?: string;
    valueLabel?: string;
  }

  let { label, items, inOther, totalDisplay, itemLabel, valueLabel }: Props = $props();
</script>

<table>
  <caption>{label}</caption>
  <thead>
    <tr>
      <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
      <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
      <th scope="col">{m.ui_chart_share()}</th>
    </tr>
  </thead>
  <tbody>
    {#each items as d (d.id)}
      <tr>
        <th scope="row">{inOther?.has(d.id) ? m.ui_chart_in_other({ label: d.label }) : d.label}</th
        >
        <td>{d.display}</td>
        <td>{d.shareText}</td>
      </tr>
    {/each}
  </tbody>
  <tfoot>
    <tr>
      <th scope="row">{m.ui_chart_total()}</th>
      <td>{totalDisplay}</td>
      <td>100%</td>
    </tr>
  </tfoot>
</table>
