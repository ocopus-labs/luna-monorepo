<script lang="ts">
  import { brandCatalogKeys, createBrandCatalog } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, EmptyState, Field, Select, toast } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import { CATALOG_CURRENCIES } from './catalog';
  import HqPlanNotice from './HqPlanNotice.svelte';
  import { hqWriteFailure, type HqWriteFailure } from './admin';

  /**
   * RX-40: a brand with no catalog yet. Owners start one in a currency (only
   * outlets in that currency read the brand items, LOC-1); everyone else is
   * told who can.
   */
  interface Props {
    brandId: string;
    owner: boolean;
  }
  let { brandId, owner }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  let currency = $state<string>('INR');
  let busy = $state(false);
  let failure = $state<HqWriteFailure | null>(null);

  async function start() {
    busy = true;
    failure = null;
    try {
      await createBrandCatalog(client, brandId, currency);
      toast.success(m.hq_cat_started());
      await queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(brandId) });
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-6">
  <EmptyState
    align="start"
    icon="menu"
    title={m.hq_cat_none_title()}
    description={owner ? m.hq_cat_none_owner() : m.hq_cat_none_member()}
  />
  {#if failure}
    {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
        >{failure.message}</Alert
      >{/if}
  {/if}
  {#if owner}
    <div class="flex max-w-sm flex-col gap-4">
      <Field.Root>
        <Field.Label>{m.hq_cat_currency()}</Field.Label>
        <Select
          bind:value={currency}
          options={CATALOG_CURRENCIES.map((c) => ({ value: c, label: c }))}
        />
        <Field.Description>{m.hq_cat_currency_hint()}</Field.Description>
      </Field.Root>
      <div>
        <Button onclick={start} loading={busy} data-testid="hq-cat-start">{m.hq_cat_start()}</Button
        >
      </div>
    </div>
  {/if}
</div>
