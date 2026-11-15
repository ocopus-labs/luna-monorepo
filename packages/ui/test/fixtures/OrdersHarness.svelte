<script lang="ts">
  import {
    ActivityList,
    ConfirmDialog,
    ConnectionIndicator,
    KitchenTicket,
    NumberBoard,
    PageTabs,
    SegmentedControl,
    SoundGate,
    StatStrip,
    type TicketItem,
  } from '../../src';

  interface Props {
    onStep?: (id: string) => void;
    onMenu?: (id: string) => void;
    onConfirm?: () => void;
    onRetry?: () => void;
    onEnable?: () => void;
    viewOnly?: boolean;
    confirmOpen?: boolean;
  }

  let {
    onStep = () => {},
    onMenu = () => {},
    onConfirm = () => {},
    onRetry = () => {},
    onEnable = () => {},
    viewOnly = false,
    confirmOpen = false,
  }: Props = $props();

  const items: TicketItem[] = [
    {
      id: 'a',
      quantity: 2,
      name: 'Masala dosa',
      options: ['Large', 'Ghee roast'],
      note: 'No onion',
      status: 'pending',
      statusLabel: 'Queued',
      actionable: true,
      hasMenu: false,
    },
    {
      id: 'b',
      quantity: 1,
      name: 'Paneer tikka',
      veg: true,
      options: [],
      note: null,
      status: 'preparing',
      statusLabel: 'Preparing',
      actionable: true,
      hasMenu: true,
    },
    {
      id: 'c',
      quantity: 1,
      name: 'Filter coffee',
      options: [],
      note: null,
      status: 'cancelled',
      statusLabel: 'Cancelled',
      actionable: false,
      hasMenu: false,
    },
  ];
  let filter = $state('all');
  // svelte-ignore state_referenced_locally
  let open = $state(confirmOpen);
</script>

<main>
  <PageTabs
    label="Orders"
    tabs={[
      { href: '/orders', label: 'Overview', current: true },
      { href: '/orders/pending', label: 'Open', count: 14 },
      { href: '/orders/pending-approval', label: 'Approval', count: 3, attention: true },
    ]}
  />
  <StatStrip
    stats={[
      {
        id: 'orders',
        label: 'Orders today',
        value: '42',
        delta: { text: '+4 vs yesterday', tone: 'success', direction: 'up' },
      },
      { id: 'kitchen', label: 'In the kitchen', value: null, onRetry },
    ]}
  />
  <ConnectionIndicator state="reconnecting" pollSeconds={15} />
  <SegmentedControl
    aria-label="Show"
    bind:value={filter}
    options={[
      { value: 'all', label: 'All', count: 12 },
      { value: 'new', label: 'New', count: 5 },
    ]}
  />
  <ActivityList
    initial={2}
    entries={[
      { id: '1', time: '12:58', at: '2026-10-07T07:28:00Z', text: 'Ravi marked Masala dosa ready' },
      {
        id: '2',
        time: '12:41',
        at: '2026-10-07T07:11:00Z',
        text: 'Ravi sent the order to the kitchen',
      },
      {
        id: '3',
        time: '12:40',
        at: '2026-10-07T07:10:00Z',
        text: 'Order created by Ravi',
        emphasis: true,
      },
    ]}
  />
  <div class="w-80">
    <KitchenTicket
      number="C2D4"
      place="T4 · Dine-in"
      elapsed="12:41"
      ageText="12 min"
      band="warning"
      late="late by 4 min"
      priority="urgent"
      source="QR"
      {items}
      {viewOnly}
      onstep={(i) => onStep(i.id)}
      onmenu={(i) => onMenu(i.id)}
    >
      {#snippet footer()}<span>Start all</span>{/snippet}
    </KitchenTicket>
    <KitchenTicket
      number="6E93"
      place="Delivery"
      elapsed="2:10"
      ageText="2 min"
      band="normal"
      source="Swiggy #4521"
      sourceTone={2}
      round={2}
      items={[]}
      viewOnly
    />
  </div>
  <NumberBoard
    preparing={[{ id: '1', label: 'C2D4' }]}
    ready={[{ id: '2', label: '9F21', fresh: true }]}
    pickedUp={[{ id: '3', label: '12' }]}
  />
  <SoundGate state="blocked" muted={false} {onEnable} onToggleMute={() => {}} />
  <ConfirmDialog
    bind:open
    title="Complete with ₹540.00 due?"
    description="The customer hasn't paid all of it."
    confirmLabel="Complete unpaid"
    {onConfirm}
  />
</main>
