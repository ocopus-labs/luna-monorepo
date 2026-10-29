<script lang="ts">
  import { PageHeader } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import PoForm from '$lib/inventory/PoForm.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * New purchase order (PRD 09 INV-FR-22; UI-4c editor): `PageHeader` with
   * the way back, then the form (its own sticky Save as draft / Save and
   * send). `?items=a,b` prefills lines (the stock list's "Add to PO");
   * `?supplier=` the supplier.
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
  ><title>{m.inv_new_po_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_new_po_title()}
      description={m.inv_new_po_lead()}
      back={{ href: `${p.tenant}/inventory/purchase-orders`, label: m.inv_purchase_orders_back() }}
    />
    {#if !access.managePurchasing}
      <InventoryGate
        page={p}
        reason={access.reason === 'plan' || access.reason === 'feature_disabled'
          ? access.reason
          : 'role'}
        owner={access.canEnableFeature}
        forbiddenTitle={m.inv_new_po_forbidden()}
        forbiddenBody={m.inv_new_po_forbidden_body()}
      />
    {:else}
      <PoForm page={p} {access} {client} prefillItemIds={items} prefillSupplierId={supplier} />
    {/if}
  </div>
{/if}
