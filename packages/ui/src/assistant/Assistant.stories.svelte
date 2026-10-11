<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Composer from './Composer.svelte';
  import MessageText from './MessageText.svelte';
  import ToolSteps from './ToolSteps.svelte';
  import ApprovalCard from './ApprovalCard.svelte';
  import EnvelopeView from './EnvelopeView.svelte';
  import UsageMeter from './UsageMeter.svelte';

  const { Story } = defineMeta({
    title: 'Assistant/Thread pieces',
    component: Composer,
    tags: ['autodocs'],
  });

  const answer =
    'Yesterday you sold **142 orders**, up 8% on last Tuesday.\n\n' +
    '| Item | Sold |\n|---|---:|\n| Masala dosa | 38 |\n| Paneer tikka | 24 |\n\n' +
    'Two items are running low: [see inventory](/inventory).';
</script>

<Story name="Composer">
  <div class="flex max-w-xl flex-col gap-6">
    <Composer value="" />
    <Composer value="Which items are running low?" streaming />
    <Composer disabledReason="Answer the actions above first" />
  </div>
</Story>

<Story name="Answer">
  <div class="flex max-w-2xl flex-col gap-6">
    <MessageText text={answer} origin={null} />
    <MessageText text="Looking at today's orders so far" streaming origin={null} />
  </div>
</Story>

<Story name="Tool steps">
  <div class="flex max-w-xl flex-col gap-6">
    <ToolSteps
      steps={[
        { id: '1', label: "Looking up today's orders", state: 'running', resource: 'Orders' },
      ]}
    />
    <ToolSteps
      open
      steps={[
        {
          id: '1',
          label: "Read today's orders",
          state: 'done',
          resource: 'Orders',
          durationMs: 320,
        },
        { id: '2', label: 'Read the menu', state: 'done', resource: 'Menu', durationMs: 140 },
        { id: '3', label: 'Cancel order ORD-1043', state: 'waiting', resource: 'Orders' },
        { id: '4', label: 'Read cash drawer', state: 'refused', resource: 'Cash drawer' },
        {
          id: '5',
          label: 'Update stock',
          state: 'failed',
          detail: 'Item not found',
          resource: 'Inventory',
        },
      ]}
    />
  </div>
</Story>

<Story name="Approval card">
  <div class="flex max-w-xl flex-col gap-6">
    <ApprovalCard
      consequence="Cancel order ORD-1043 (₹1,240, table 6)"
      toolLabel="cancel order"
      severity="high"
      details={[
        { label: 'Order', value: 'ORD-1043' },
        { label: 'Reason', value: 'Customer left' },
      ]}
    />
    <ApprovalCard consequence="Mark table 4 as cleaning" toolLabel="update table" />
    <ApprovalCard consequence="Mark table 4 as cleaning" toolLabel="update table" state="sending" />
    <ApprovalCard
      consequence="Cancel order ORD-1043"
      toolLabel="x"
      state="running"
      answeredAt="14:32"
    />
    <ApprovalCard
      consequence="Cancel order ORD-1043"
      toolLabel="x"
      state="done"
      answeredAt="14:32"
    />
    <ApprovalCard
      consequence="Cancel order ORD-1043"
      toolLabel="x"
      state="declined"
      answeredAt="14:32"
    />
    <ApprovalCard
      consequence="Cancel order ORD-1043"
      toolLabel="x"
      state="failed"
      answeredAt="14:32"
      error="Order is already paid"
    />
    <ApprovalCard consequence="Cancel order ORD-1043" toolLabel="x" state="answered-elsewhere" />
    <ApprovalCard consequence="Cancel order ORD-1043" toolLabel="x" state="not-answerable" />
  </div>
</Story>

<Story name="Envelopes">
  <div class="flex max-w-2xl flex-col gap-8">
    <EnvelopeView
      currency="INR"
      timeZone="Asia/Kolkata"
      output={{
        kind: 'table',
        title: 'Low stock',
        columns: [
          { key: 'name', label: 'Item' },
          { key: 'quantity', label: 'Left', format: 'number' },
          { key: 'unitCost', label: 'Unit cost', format: 'money' },
        ],
        rows: [
          { name: 'Paneer', quantity: 2, unitCost: '320.00' },
          { name: 'Basmati rice', quantity: 4, unitCost: '96.50' },
        ],
      }}
    />
    <EnvelopeView
      currency="INR"
      timeZone="Asia/Kolkata"
      output={{
        kind: 'record',
        title: 'Order ORD-1043',
        fields: [
          { label: 'Status', value: 'in_progress', format: 'status' },
          { label: 'Total', value: '1240.00', format: 'money' },
          { label: 'Placed', value: '2026-10-11T08:32:00Z', format: 'datetime' },
        ],
      }}
    />
    <EnvelopeView
      currency="INR"
      timeZone="Asia/Kolkata"
      output={{
        kind: 'series',
        unit: 'count',
        points: [
          { t: '12:00', v: 14 },
          { t: '13:00', v: 22 },
        ],
      }}
    />
  </div>
</Story>

<Story name="Usage meter">
  <div class="flex max-w-xl flex-col gap-8">
    <UsageMeter
      mode="count"
      used={412}
      limit={1000}
      periodLabel="1 Oct – 31 Oct"
      resetsLabel="1 Nov"
    />
    <UsageMeter
      mode="count"
      used={850}
      limit={1200}
      bonus={200}
      periodLabel="1 Oct – 31 Oct"
      resetsLabel="1 Nov"
    />
    <UsageMeter
      mode="count"
      used={1000}
      limit={1000}
      periodLabel="1 Oct – 31 Oct"
      resetsLabel="1 Nov"
    />
    <UsageMeter mode="percent" percent={41} resetsLabel="1 Nov" />
    <UsageMeter mode="unlimited" used={2310} />
  </div>
</Story>
