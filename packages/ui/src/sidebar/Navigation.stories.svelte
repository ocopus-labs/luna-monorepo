<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ClipboardList from '@lucide/svelte/icons/clipboard-list';
  import ChefHat from '@lucide/svelte/icons/chef-hat';
  import CreditCard from '@lucide/svelte/icons/credit-card';
  import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
  import Table2 from '@lucide/svelte/icons/table-2';
  import { Sidebar } from './index';
  import BottomNav from '../bottom-nav/BottomNav.svelte';

  const { Story } = defineMeta({
    title: 'Layout/Navigation',
    tags: ['autodocs'],
    parameters: { layout: 'fullscreen' },
  });
</script>

<Story name="Sidebar">
  {#snippet template()}
    <div class="flex min-h-120">
      <Sidebar.Root class="flex">
        {#snippet header()}<span class="text-lg font-semibold">Brand</span>{/snippet}
        <Sidebar.Nav label="Main">
          <Sidebar.Group>
            <Sidebar.Item href="#dashboard" label="Dashboard" icon={LayoutDashboard} active />
          </Sidebar.Group>
          <Sidebar.Group label="Operations">
            <Sidebar.Item href="#pos" label="POS" icon={CreditCard} />
            <Sidebar.Item
              href="#orders"
              label="Orders"
              icon={ClipboardList}
              count={3}
              countLabel="awaiting approval"
            />
            <Sidebar.Item href="#kds" label="Kitchen display" icon={ChefHat} locked />
            <Sidebar.Item href="#tables" label="Tables" icon={Table2} />
          </Sidebar.Group>
        </Sidebar.Nav>
        {#snippet footer()}<span class="text-sm font-medium">Spice Route · Owner</span>{/snippet}
      </Sidebar.Root>
      <main class="flex-1 p-6"><h1 class="text-xl font-semibold">Dashboard</h1></main>
    </div>
  {/snippet}
</Story>

<Story name="Bottom nav" parameters={{ viewport: { defaultViewport: 'mobile1' } }}>
  {#snippet template()}
    <div class="min-h-80">
      <BottomNav
        class="md:flex"
        items={[
          { href: '#pos', label: 'POS', icon: CreditCard, active: true },
          { href: '#orders', label: 'Orders', icon: ClipboardList },
          { href: '#tables', label: 'Tables', icon: Table2 },
        ]}
        onMore={() => {}}
      />
    </div>
  {/snippet}
</Story>
