<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Section from '../page/Section.svelte';
  import Kpi from '../page/Kpi.svelte';
  import KpiGrid from '../page/KpiGrid.svelte';
  import MatrixHeatmap from './MatrixHeatmap.svelte';
  import CalendarHeatmap from './CalendarHeatmap.svelte';
  import GanttChart from './GanttChart.svelte';
  import TimelineChart from './TimelineChart.svelte';
  import ParallelChart from './ParallelChart.svelte';
  import ScatterMatrix from './ScatterMatrix.svelte';
  import BoxPlot from './BoxPlot.svelte';
  import Candlestick from './Candlestick.svelte';
  import PictorialBar from './PictorialBar.svelte';
  import SparkArea from './SparkArea.svelte';
  import SparkBar from './SparkBar.svelte';
  import WinLoss from './WinLoss.svelte';
  import * as D from './time-stats-data';
  import * as T from './time-stats-more';

  /**
   * VIZ-5: time, multivariate and stats charts. Each story is a real retail
   * or restaurant question with literal data (callers pass preformatted
   * strings), plus the edge cases: empty cells, a 1 × 1 grid, a 20 by 30
   * grid, long names, a non-INR currency, the outlet's own timezone, and
   * the states. All are in the visual baselines, light and dark.
   */
  const { Story } = defineMeta({ title: 'Charts/Time and stats', tags: ['autodocs'] });

  const PCT = { kind: 'percent' } as const;
  const AED = { kind: 'money', currency: 'AED' } as const;
  const INR = { kind: 'money', currency: 'INR' } as const;
  const IST = 'Asia/Kolkata';
  const covers = [212, 198, 240, 251, 233, 310, 344, 205, 221, 238, 262, 249, 318, 352];
  const bills = [41, 38, 45, 52, 47, 63, 71, 44, 40, 49, 55, 51, 66, 29];
  const variance = [4, -2, 6, 1, -5, 9, 12, -1, 0, 3, 7, -4, 8, null, 5, 2, -3, 6, 11, 4];
</script>

<Story name="MatrixHeatmap: size by colour sell-through">
  {#snippet template()}
    <div class="max-w-4xl">
      <MatrixHeatmap
        label="Sell-through by size and colour, Anarkali Kurta"
        description="Share of the pieces received that have sold, for every size and colour."
        rows={D.KURTA_SIZES}
        columns={D.KURTA_COLOURS}
        cells={D.KURTA_CELLS}
        valueLabel="Sell-through"
        scale={PCT}
        max={100}
        offLabel="Not sold in this size"
        rowLabel="Size"
        selected={{ row: 'sz2', column: 'col0' }}
      />
    </div>
  {/snippet}
</Story>

<Story name="MatrixHeatmap: 10 sizes by 20 colours in a Section at 1280">
  {#snippet template()}
    <div class="max-w-[1040px]">
      <Section
        title="Sell-through by size and colour"
        description="Every outlet, since the style arrived on 2 September."
      >
        <MatrixHeatmap
          label="Sell-through by size and colour, Chanderi Straight Kurta"
          rows={D.WIDE_SIZES}
          columns={D.WIDE_COLOURS}
          cells={D.WIDE_CELLS}
          valueLabel="Sell-through"
          scale={PCT}
          max={100}
          offLabel="Not sold in this size"
          rowLabel="Size"
        />
      </Section>
    </div>
  {/snippet}
</Story>

<Story name="MatrixHeatmap: 20 by 30 scrolls sideways, narrow">
  {#snippet template()}
    <div class="max-w-xl">
      <MatrixHeatmap
        label="Days of stock cover by SKU and store"
        rows={D.SKU_ROWS}
        columns={D.STORE_COLS}
        cells={D.COVER_CELLS}
        valueLabel="Stock cover"
        scale={{ kind: 'number', format: (v) => `${Math.round(v)} d` }}
        rowLabel="SKU"
      />
    </div>
  {/snippet}
</Story>

<Story name="MatrixHeatmap: variance diverges around plan, long names">
  {#snippet template()}
    <div class="max-w-3xl">
      <MatrixHeatmap
        label="Sales against plan by outlet and month"
        description="Above plan in the chart tone, below it in red; on plan is grey."
        rows={D.OUTLETS}
        columns={D.MONTHS}
        cells={D.VARIANCE_CELLS}
        valueLabel="Against plan"
        scale={PCT}
        midpoint={0}
        rowLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="MatrixHeatmap: AED, empty cells, bad figures, one cell">
  {#snippet template()}
    <div class="grid max-w-2xl gap-10">
      <MatrixHeatmap
        label="Sales by channel and service, Dubai Marina, October"
        rows={D.DUBAI_ROWS}
        columns={D.DUBAI_COLS}
        cells={D.DUBAI_CELLS}
        valueLabel="Net sales"
        scale={AED}
        rowLabel="Channel"
      />
      <MatrixHeatmap
        label="Sell-through, Free size, Ivory"
        rows={[{ id: 'fs', label: 'Free size' }]}
        columns={[{ id: 'iv', label: 'Ivory' }]}
        cells={[[{ value: 64, display: '64% sold · 16 of 25', short: '64%' }]]}
        valueLabel="Sell-through"
        scale={PCT}
        max={100}
      />
    </div>
  {/snippet}
</Story>

<Story name="CalendarHeatmap: a year of sales days, IST">
  {#snippet template()}
    <div class="max-w-5xl">
      <CalendarHeatmap
        label="Net sales by day, 2026"
        description="Each square is one business day at the outlet, darker for a bigger day."
        days={T.YEAR_DAYS}
        timeZone={IST}
        to="2026-12-31"
        now={T.NOW}
        valueLabel="Net sales"
        scale={INR}
        closedLabel="Closed (Holi)"
      />
    </div>
  {/snippet}
</Story>

<Story name="CalendarHeatmap: this month, store dashboard">
  {#snippet template()}
    <div class="max-w-xl">
      <CalendarHeatmap
        label="Net sales by day, October"
        days={T.OCTOBER_DAYS}
        timeZone={IST}
        from="2026-10-01"
        to="2026-10-31"
        now={T.NOW}
        layout="month"
        valueLabel="Net sales"
        scale={INR}
        selected="2026-10-17"
      />
    </div>
  {/snippet}
</Story>

<Story name="CalendarHeatmap: the outlet today, not the browser">
  {#snippet template()}
    <div class="grid max-w-xl gap-3">
      <p class="text-sm font-medium">
        Mumbai outlet (Asia/Kolkata), at 08:30 IST: today is Thu 29 Oct
      </p>
      <CalendarHeatmap
        label="Mumbai outlet (Asia/Kolkata): today is Thu 29 Oct"
        days={T.OCTOBER_DAYS}
        timeZone="Asia/Kolkata"
        from="2026-10-01"
        to="2026-10-31"
        now={T.NOW_EARLY}
        layout="month"
        valueLabel="Net sales"
        scale={INR}
      />
      <p class="mt-6 text-sm font-medium">
        New Jersey outlet (America/New_York), the same moment, 23:00 the day before: today is Wed 28
        Oct
      </p>
      <CalendarHeatmap
        label="New Jersey outlet (America/New_York): at the same moment, today is Wed 28 Oct"
        days={T.OCTOBER_DAYS.map((d) => ({
          ...d,
          display: d.display.replace('₹', 'US$'),
          short: d.short?.replace('₹', '$'),
        }))}
        timeZone="America/New_York"
        from="2026-10-01"
        to="2026-10-31"
        now={T.NOW_EARLY}
        layout="month"
        weekStart={0}
        valueLabel="Net sales"
      />
    </div>
  {/snippet}
</Story>

<Story name="CalendarHeatmap: AED, a bad day and a bad key, narrow">
  {#snippet template()}
    <div class="max-w-sm">
      <CalendarHeatmap
        label="Net sales by day, Dubai Marina, August to October"
        days={T.DUBAI_DAYS}
        timeZone="Asia/Dubai"
        now={T.NOW}
        valueLabel="Net sales"
        scale={AED}
      />
    </div>
  {/snippet}
</Story>

<Story name="GanttChart: salon chairs today, now line">
  {#snippet template()}
    <div class="max-w-4xl">
      <GanttChart
        label="Appointments by chair, Thu 29 Oct"
        description="Each bar is one booking; hatched ones are not confirmed yet."
        lanes={T.CHAIRS}
        tasks={T.APPOINTMENTS}
        kinds={T.SALON_KINDS}
        timeZone={IST}
        now={T.NOW}
        pendingLabel="Not confirmed"
        laneLabel="Chair"
      />
    </div>
  {/snippet}
</Story>

<Story name="GanttChart: staff shifts, a day">
  {#snippet template()}
    <div class="max-w-4xl">
      <GanttChart
        label="Shifts, Thu 29 Oct"
        lanes={T.STAFF}
        tasks={T.SHIFTS}
        kinds={T.SHIFT_KINDS}
        timeZone={IST}
        range={{ start: T.at(29, 9), end: T.at(30, 0) }}
        now={T.NOW}
        pendingLabel="Not confirmed"
        laneLabel="Staff"
      />
    </div>
  {/snippet}
</Story>

<Story name="GanttChart: alterations across the London DST week, bad rows, narrow">
  {#snippet template()}
    <div class="max-w-md">
      <GanttChart
        label="Alterations by tailor, 23 to 27 Oct (London)"
        lanes={T.TAILORS}
        tasks={T.ALTERATIONS}
        timeZone={T.LONDON}
        pendingLabel="Waiting for fabric"
        laneLabel="Tailor"
      />
    </div>
  {/snippet}
</Story>

<Story name="TimelineChart: top dishes month by month">
  {#snippet template()}
    <div class="max-w-3xl">
      <TimelineChart
        label="Top dishes by month, April to October"
        description="The eight best-selling dishes each month; step through the months."
        frames={T.DISH_FRAMES}
        highlight={['d10']}
        highlightLabel="Kesar phirni (festive special)"
        valueLabel="Sold"
        itemLabel="Dish"
      />
    </div>
  {/snippet}
</Story>

<Story name="ParallelChart: outlets across five measures">
  {#snippet template()}
    <div class="max-w-4xl">
      <ParallelChart
        label="Outlets by sales, bill, covers, food cost and rating, October"
        description="One line per outlet; up is better on every axis."
        axes={T.OUTLET_AXES}
        items={T.OUTLET_ITEMS_GAP}
        groups={T.FORMATS}
        highlight={['o4']}
        highlightLabel="Lower Parel Palladium"
        itemLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="ParallelChart: 36 styles, narrow">
  {#snippet template()}
    <div class="max-w-md">
      <ParallelChart
        label="Styles by price, margin, sell-through and returns"
        axes={T.STYLE_AXES}
        items={T.STYLE_ITEMS}
        groups={T.CATEGORIES}
        itemLabel="Style"
      />
    </div>
  {/snippet}
</Story>

<Story name="ScatterMatrix: styles, every pair of measures">
  {#snippet template()}
    <div class="max-w-3xl">
      <ScatterMatrix
        label="Styles: price, margin, sell-through and returns, pair by pair"
        description="Each panel is one pair of measures; a dot is one style."
        axes={T.STYLE_AXES}
        items={T.STYLE_ITEMS}
        groups={T.CATEGORIES}
        highlight={['st4']}
        highlightLabel="Kurta 1004 (on the cover)"
        itemLabel="Style"
      />
    </div>
  {/snippet}
</Story>

<Story name="ScatterMatrix: six measures, one left out, a gap">
  {#snippet template()}
    <div class="max-w-xl">
      <ScatterMatrix
        label="Outlets, pair by pair"
        axes={[...T.OUTLET_AXES, { key: 'staff', label: 'Staff on roll' }]}
        items={T.OUTLET_ITEMS_GAP}
        groups={T.FORMATS}
        itemLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="BoxPlot: bill size per outlet">
  {#snippet template()}
    <div class="max-w-3xl">
      <BoxPlot
        label="Bill size by outlet, October"
        description="The box is the middle half of the bills, the line the median bill."
        groups={T.BILL_GROUPS}
        scale={INR}
        countLabel="Bills"
        groupLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="BoxPlot: by weekday, and AED from the server, narrow">
  {#snippet template()}
    <div class="grid max-w-md gap-10">
      <BoxPlot
        label="Bill size by weekday, last 8 weeks"
        groups={T.WEEKDAY_GROUPS}
        scale={INR}
        countLabel="Bills"
        groupLabel="Weekday"
      />
      <BoxPlot
        label="Bill size by channel, Dubai Marina"
        groups={T.DUBAI_GROUPS}
        scale={AED}
        countLabel="Bills"
        groupLabel="Channel"
      />
    </div>
  {/snippet}
</Story>

<Story name="Candlestick: tomato price per kg, by week">
  {#snippet template()}
    <div class="max-w-3xl">
      <Candlestick
        label="Tomato purchase price per kg, July to October"
        description="Each candle is a week: first and last price paid, and the lowest and highest."
        data={T.TOMATO_WEEKS}
        scale={INR}
        riseLabel="Price rose"
        fallLabel="Price fell"
        riseTone="destructive"
        fallTone={3}
        categoryLabel="Week"
      />
    </div>
  {/snippet}
</Story>

<Story name="Candlestick: bad weeks, narrow">
  {#snippet template()}
    <div class="max-w-sm">
      <Candlestick
        label="Tomato purchase price per kg"
        data={T.TOMATO_GAP}
        scale={INR}
        riseTone="destructive"
        fallTone={3}
      />
    </div>
  {/snippet}
</Story>

<Story name="PictorialBar: staff on the floor against staff needed">
  {#snippet template()}
    <div class="max-w-2xl">
      <PictorialBar
        label="Floor staff by part of the day, tonight"
        data={T.FLOOR_STAFF}
        valueLabel="On the floor"
        targetLabel="Still needed"
        unitText="Each figure is one person."
        categoryLabel="Part of the day"
      />
    </div>
  {/snippet}
</Story>

<Story name="PictorialBar: covers by table size, one plate is ten covers">
  {#snippet template()}
    <div class="max-w-xl">
      <PictorialBar
        label="Covers by table size, last week"
        data={T.COVERS_BY_TABLE}
        unit={10}
        symbol="plate"
        tone={5}
        valueLabel="Covers"
        unitText="Each plate is 10 covers."
        categoryLabel="Table size"
      />
    </div>
  {/snippet}
</Story>

<Story name="Sparks in Kpi tiles">
  {#snippet template()}
    <div class="max-w-4xl">
      <KpiGrid label="Last 14 days">
        <Kpi label="Covers today" value="352" sub="Busiest Saturday this month">
          <SparkArea values={covers} label="Covers, last 14 days: from 212 to 352" />
        </Kpi>
        <Kpi label="Bills today" value="29" sub="So far, since 11:00">
          <SparkBar
            values={bills}
            pending={1}
            label="Bills, last 14 days; today so far is hatched"
          />
        </Kpi>
        <Kpi label="Days above target" value="13 of 19" sub="Sales against the daily target">
          <WinLoss values={variance} label="Days above target, last 20" />
        </Kpi>
        <Kpi label="Net after refunds" amount="48395" currency="INR" sub="One refund-heavy day">
          <SparkBar values={[12, 9, 14, -3, 11, 16, 15, 13, 10, 12]} tone={3} />
        </Kpi>
      </KpiGrid>
    </div>
  {/snippet}
</Story>

<Story name="States: loading, empty, error">
  {#snippet template()}
    <div class="grid max-w-2xl gap-10">
      <MatrixHeatmap
        label="Sell-through by size and colour"
        rows={[]}
        columns={[]}
        cells={[]}
        loading
      />
      <CalendarHeatmap
        label="Net sales by day"
        days={[]}
        timeZone={IST}
        emptyText="No sales yet. Each day shows here after its first bill."
      />
      <GanttChart
        label="Shifts today"
        lanes={T.STAFF}
        tasks={[]}
        timeZone={IST}
        emptyText="No shifts planned for today."
      />
      <BoxPlot
        label="Bill size by outlet"
        groups={T.BILL_GROUPS}
        error={{
          message: 'Bill figures did not load. Billing is not affected.',
          onRetry: () => {},
        }}
      />
    </div>
  {/snippet}
</Story>
