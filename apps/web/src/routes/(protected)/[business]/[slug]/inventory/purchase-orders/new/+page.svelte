<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import PoForm from '$lib/inventory/PoForm.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * New purchase order (PRD 09 INV-FR-22). `?items=a,b` prefills lines (the
   * stock list's "Add to PO"); `?supplier=` the supplier.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const items = $derived(
    (page.url.searchParams.get('items') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 200),
  );
  const supplier = $derived(page.url.searchParams.get('supplier'));
</script>

<svelte:head
  ><title>New purchase order · Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8">
    <header class="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/inventory/purchase-orders`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />Purchase orders</Button
      >
      <div class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          New purchase order
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          Save it as a draft to finish later, or send it when it’s ready.
        </p>
      </div>
    </header>
    {#if !access.managePurchasing}
      {#if access.reason === 'plan'}
        <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
      {:else}
        <StateNotice
          icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
          title={access.reason === 'feature_disabled'
            ? 'Inventory is turned off'
            : 'Only a manager can raise a purchase order'}
          body={access.reason === 'feature_disabled'
            ? 'Turn on Inventory in Settings → Features to order stock.'
            : 'Ask a manager or the owner to order it.'}
        />
      {/if}
    {:else}
      <PoForm page={p} {access} {client} prefillItemIds={items} prefillSupplierId={supplier} />
    {/if}
  </div>
{/if}
