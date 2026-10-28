<script lang="ts">
  import BucketBar from '../../src/page/BucketBar.svelte';
  import Kpi from '../../src/page/Kpi.svelte';
  import KpiGrid from '../../src/page/KpiGrid.svelte';

  interface Props {
    loading?: boolean;
    error?: { message: string; onRetry?: () => void } | null;
  }
  let { loading = false, error = null }: Props = $props();
</script>

<KpiGrid label="Purchasing summary" {loading} {error}>
  {#snippet lead()}
    <Kpi emphasis="lead" label="Owed to suppliers" amount="2112506.50" currency="INR" {loading}>
      <BucketBar
        label="What is owed, by days past due"
        total={2112506.5}
        buckets={[
          {
            id: 'n',
            label: 'Not due yet',
            value: 1500000,
            display: '₹15L',
            tone: 1,
            hatched: true,
          },
          { id: 'l', label: '1–30 days late', value: 612506.5, display: '₹6.1L', tone: 'warning' },
        ]}
      />
    </Kpi>
  {/snippet}
  <Kpi label="Received, not billed" amount="990000" currency="INR" sub="14 receipts" {loading} />
  <Kpi label="On order" amount="480000" currency="INR" sub="1 late" subTone="warning" {loading} />
  <Kpi label="Advances paid" amount="50000" currency="INR" {loading} />
  <Kpi label="Suppliers past due" value="3" tone="warning" {loading} />
  <Kpi label="Waiting for your approval" value="0" quietLine="Nothing to approve" {loading} />
</KpiGrid>
