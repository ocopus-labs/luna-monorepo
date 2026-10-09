<script lang="ts">
  import { ToleranceVerdict } from '../../src';
  import { BarList } from '../../src/charts';
</script>

<main>
  <h1>Inventory</h1>
  <ul aria-label="Verdicts">
    <li><ToleranceVerdict verdict="within" detail="band ±600 g" /></li>
    <li><ToleranceVerdict verdict="outside" detail="band ±193 g" /></li>
    <li><ToleranceVerdict verdict="uncounted" /></li>
  </ul>
  <BarList
    label="Variance by category"
    diverging
    items={[
      {
        id: 'dairy',
        label: 'Dairy',
        value: -200,
        display: '−₹200.00',
        tone: 'destructive',
        aside: '−2.3%',
      },
      { id: 'bev', label: 'Beverages', value: 100, display: '+₹100.00', tone: 1, aside: '+0.9%' },
    ]}
  />
</main>
