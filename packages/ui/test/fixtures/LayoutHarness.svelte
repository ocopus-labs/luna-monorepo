<script lang="ts">
  import House from '@lucide/svelte/icons/house';
  import ClipboardList from '@lucide/svelte/icons/clipboard-list';
  import CreditCard from '@lucide/svelte/icons/credit-card';
  import Plus from '@lucide/svelte/icons/plus';
  import {
    Badge,
    Button,
    Card,
    EmptyState,
    ErrorState,
    Sidebar,
    Skeleton,
    StatusBadge,
  } from '../../src';

  let { onRetry = () => {} }: { onRetry?: () => void } = $props();
</script>

<Sidebar.Root>
  {#snippet header()}<span class="font-semibold">Brand</span>{/snippet}
  <Sidebar.Nav label="Main">
    <Sidebar.Group>
      <Sidebar.Item href="/x/dashboard" label="Dashboard" icon={House} active />
    </Sidebar.Group>
    <Sidebar.Group label="Operations">
      <Sidebar.Item
        href="/x/orders"
        label="Orders"
        icon={ClipboardList}
        count={3}
        countLabel="awaiting approval"
      />
      <Sidebar.Item href="/x/kds" label="Kitchen display" icon={CreditCard} locked />
    </Sidebar.Group>
  </Sidebar.Nav>
  {#snippet footer()}<span>Acme Diner</span>{/snippet}
</Sidebar.Root>

<main>
  <h1>Page</h1>
  <Card.Root>
    <Card.Header>
      <Card.Title level={2}>Today</Card.Title>
      <Card.Description>Sales so far</Card.Description>
      {#snippet actions()}<Badge tone="primary">Pro</Badge>{/snippet}
    </Card.Header>
    <Card.Content>
      <StatusBadge tone="success" label="Paid" />
      <Skeleton class="h-4 w-32" />
    </Card.Content>
    <Card.Footer><Button size="sm">Details</Button></Card.Footer>
  </Card.Root>
  <EmptyState
    title="No orders yet"
    description="New orders appear here."
    icon={ClipboardList}
    level={2}
  >
    {#snippet actions()}<Button><Plus /> New order</Button>{/snippet}
  </EmptyState>
  <ErrorState message="Can't reach the server." {onRetry} level={2} />
</main>
