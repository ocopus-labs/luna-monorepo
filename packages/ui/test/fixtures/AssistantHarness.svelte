<script lang="ts">
  import Composer from '../../src/assistant/Composer.svelte';
  import MessageText from '../../src/assistant/MessageText.svelte';
  import ToolSteps, { type ToolStep } from '../../src/assistant/ToolSteps.svelte';
  import ApprovalCard from '../../src/assistant/ApprovalCard.svelte';
  import EnvelopeView from '../../src/assistant/EnvelopeView.svelte';

  const steps: ToolStep[] = [
    { id: '1', label: "Read today's orders", state: 'done', resource: 'Orders', durationMs: 240 },
    {
      id: '2',
      label: 'Read the menu',
      state: 'failed',
      resource: 'Menu',
      detail: 'Menu item not found',
    },
  ];
  let value = $state('');
  const answer =
    'Yesterday you sold **42** orders.\n\n- Paneer tikka\n- Masala dosa\n\n| Item | Sold |\n|---|---|\n| Dosa | 12 |';
</script>

<main>
  <Composer bind:value />
  <MessageText text={answer} origin="https://app.test" />
  <ToolSteps {steps} open />
  <ApprovalCard
    consequence="Cancel order ORD-1043 (₹1,240, table 6)"
    toolLabel="cancel order"
    severity="high"
    details={[{ label: 'Order', value: 'ORD-1043' }]}
  />
  <EnvelopeView
    output={{
      kind: 'table',
      title: 'Low stock',
      columns: [
        { key: 'name', label: 'Item' },
        { key: 'qty', label: 'Left', format: 'number' },
      ],
      rows: [{ name: 'Paneer', qty: 2 }],
    }}
    currency="INR"
    timeZone="Asia/Kolkata"
  />
</main>
