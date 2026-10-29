<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import GaugeChart from './GaugeChart.svelte';
  import ProgressRing from './ProgressRing.svelte';
  import BulletChart from './BulletChart.svelte';
  import RadialBar from './RadialBar.svelte';
  import RadarChart from './RadarChart.svelte';
  import { cellMoneyText } from '../page/format';
  import type { GaugeBand } from './options/gauge';
  import type { BulletRow } from './options/bullet';
  import type { RadialBarItem } from './options/radial-bar';
  import type { RadarAxis, RadarSeries } from './options/radar';

  /**
   * VIZ-3: radial and KPI charts, one figure (or a few) against a target.
   * Literal data, preformatted strings; the edge cases (over target, no
   * target, one row, long names, a non-INR currency) and the states. All
   * are in the UI-3 visual baselines, light and dark.
   */
  const { Story } = defineMeta({ title: 'Charts/Radial and KPI', tags: ['autodocs'] });

  const INR = { kind: 'money', currency: 'INR' } as const;
  const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
  const aed = (v: number) => cellMoneyText(v, 'AED')?.short ?? '';

  const BANDS: GaugeBand[] = [
    { to: 30_000, tone: 'destructive', label: 'Behind' },
    { to: 45_000, tone: 'warning', label: 'Close' },
    { to: 60_000, tone: 'primary', label: 'On track' },
  ];

  const OUTLETS: BulletRow[] = [
    {
      id: 'and',
      label: 'Andheri',
      value: 4_82_000,
      target: 4_50_000,
      display: rs(4_82_000),
      targetDisplay: rs(4_50_000),
      bands: [3_00_000, 4_00_000, 5_50_000],
    },
    {
      id: 'ban',
      label: 'Bandra',
      value: 3_64_000,
      target: 4_20_000,
      display: rs(3_64_000),
      targetDisplay: rs(4_20_000),
      bands: [2_80_000, 3_80_000, 5_00_000],
    },
    {
      id: 'pow',
      label: 'Powai',
      value: 2_10_000,
      target: 3_20_000,
      display: rs(2_10_000),
      targetDisplay: rs(3_20_000),
      bands: [2_20_000, 2_90_000, 4_00_000],
    },
    {
      id: 'thn',
      label: 'Thane West (Viviana Mall food court)',
      value: 2_96_500,
      target: 3_00_000,
      display: rs(2_96_500),
      targetDisplay: rs(3_00_000),
      bands: [2_00_000, 2_70_000, 3_80_000],
    },
    {
      id: 'new',
      label: 'Navi Mumbai (opened 12 Oct)',
      value: 48_000,
      target: 1_50_000,
      display: rs(48_000),
      targetDisplay: rs(1_50_000),
      bands: [80_000, 1_20_000, 2_00_000],
    },
  ];

  const RINGS: RadialBarItem[] = [
    {
      id: 'and',
      label: 'Andheri',
      value: 4_82_000,
      target: 4_50_000,
      display: rs(4_82_000),
      targetDisplay: rs(4_50_000),
    },
    {
      id: 'ban',
      label: 'Bandra',
      value: 3_64_000,
      target: 4_20_000,
      display: rs(3_64_000),
      targetDisplay: rs(4_20_000),
    },
    {
      id: 'pow',
      label: 'Powai',
      value: 2_10_000,
      target: 3_20_000,
      display: rs(2_10_000),
      targetDisplay: rs(3_20_000),
    },
    {
      id: 'thn',
      label: 'Thane West food court',
      value: 2_96_500,
      target: 3_00_000,
      display: rs(2_96_500),
      targetDisplay: rs(3_00_000),
    },
  ];

  const AXES: RadarAxis[] = [
    { key: 'sales', label: 'Sales per cover' },
    { key: 'rating', label: 'Guest rating', max: 5 },
    { key: 'repeat', label: 'Repeat guests', max: 100 },
    { key: 'speed', label: 'Ticket time (lower is better)', max: 30, invert: true },
    { key: 'waste', label: 'Food waste (lower is better)', max: 10, invert: true },
    { key: 'online', label: 'Online share', max: 100 },
  ];
  const PROFILES: RadarSeries[] = [
    {
      key: 'and',
      label: 'Andheri',
      tone: 1,
      values: { sales: 612, rating: 4.6, repeat: 41, speed: 11, waste: 3.2, online: 34 },
      display: {
        sales: '₹612',
        rating: '4.6',
        repeat: '41%',
        speed: '11 min',
        waste: '3.2%',
        online: '34%',
      },
    },
    {
      key: 'avg',
      label: 'Chain average',
      tone: 8,
      values: { sales: 540, rating: 4.2, repeat: 33, speed: 15, waste: 4.8, online: 28 },
      display: {
        sales: '₹540',
        rating: '4.2',
        repeat: '33%',
        speed: '15 min',
        waste: '4.8%',
        online: '28%',
      },
    },
  ];
</script>

<Story name="GaugeChart: sales to the day's target, bands">
  {#snippet template()}
    <div class="max-w-md">
      <GaugeChart
        label="Net sales against today's target"
        value={38_450}
        max={60_000}
        target={50_000}
        display="₹38,450"
        targetDisplay="₹50,000"
        bands={BANDS}
      />
    </div>
  {/snippet}
</Story>

<Story name="GaugeChart: past the target, AED, no bands">
  {#snippet template()}
    <div class="grid max-w-3xl gap-8 sm:grid-cols-2">
      <GaugeChart
        label="Covers against capacity, dinner"
        value={262}
        max={240}
        display="262 covers"
        targetDisplay="240 seats"
      />
      <GaugeChart
        label="Monthly sales to target, Dubai Marina"
        value={1_84_000}
        max={1_50_000}
        display={aed(1_84_000)}
        targetDisplay={aed(1_50_000)}
        tone={3}
      />
    </div>
  {/snippet}
</Story>

<Story name="ProgressRing: sizes and edge cases">
  {#snippet template()}
    <div class="flex max-w-3xl flex-wrap items-start gap-10">
      <ProgressRing
        label="Sales to target"
        value={36_400}
        max={50_000}
        display="₹36,400"
        maxDisplay="₹50,000"
      />
      <ProgressRing
        label="Stock count done"
        size="sm"
        value={118}
        max={164}
        display="118"
        maxDisplay="164 items"
        tone={3}
      />
      <ProgressRing
        label="Past target"
        size="sm"
        value={58_200}
        max={50_000}
        display="₹58,200"
        maxDisplay="₹50,000"
      />
      <ProgressRing
        label="Nothing yet"
        size="sm"
        value={0}
        max={50_000}
        display="₹0"
        maxDisplay="₹50,000"
      />
      <ProgressRing
        label="Sales to target"
        size="kpi"
        value={36_400}
        max={50_000}
        display="₹36,400"
        maxDisplay="₹50,000"
      />
      <ProgressRing label="Loading" size="sm" value={0} max={1} display="" maxDisplay="" loading />
    </div>
  {/snippet}
</Story>

<Story name="BulletChart: outlets against monthly target">
  {#snippet template()}
    <div class="max-w-3xl">
      <BulletChart
        label="Net sales against target by outlet, October"
        rows={OUTLETS}
        scale={INR}
        bandLabels={['Behind', 'Close', 'Ahead']}
        itemLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="BulletChart: one row, narrow, no bands">
  {#snippet template()}
    <div class="max-w-sm">
      <BulletChart
        label="Food cost against its ceiling"
        rows={[
          {
            id: 'fc',
            label: 'Food cost this month',
            value: 31.4,
            target: 32,
            display: '31.4%',
            targetDisplay: '32%',
          },
        ]}
        scale={{ kind: 'percent' }}
        tone={5}
      />
    </div>
  {/snippet}
</Story>

<Story name="RadialBar: outlets against their targets">
  {#snippet template()}
    <div class="max-w-md">
      <RadialBar
        label="Net sales against target by outlet, October"
        items={RINGS}
        itemLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="RadarChart: outlet scorecard against the chain">
  {#snippet template()}
    <div class="max-w-xl">
      <RadarChart
        label="Andheri scorecard against the chain average, October"
        axes={AXES}
        series={PROFILES}
        axisLabel="Measure"
      />
    </div>
  {/snippet}
</Story>

<Story name="States: loading, empty, error">
  {#snippet template()}
    <div class="grid max-w-2xl gap-10">
      <GaugeChart label="Net sales against target" value={0} max={50_000} display="" loading />
      <BulletChart
        label="Sales against target by outlet"
        rows={[]}
        emptyText="No targets set for this month yet."
      />
      <RadarChart
        label="Outlet scorecard"
        axes={AXES}
        series={PROFILES}
        error={{
          message: 'The scorecard did not load. Sales are not affected.',
          onRetry: () => {},
        }}
      />
    </div>
  {/snippet}
</Story>
