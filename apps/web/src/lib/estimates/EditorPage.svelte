<script lang="ts">
  import {
    estimateKeys,
    fetchEstimate,
    fetchEstimateSettings,
    invalidateEstimates,
    toPresentedError,
    type Estimate,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, FormSkeleton, PageEmpty, PageHeader, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import type { OrdersPage } from '$lib/orders/access';
  import { browserStaffClient } from '$lib/session/staff';
  import EstimateEditor from './EstimateEditor.svelte';

  /**
   * RX-70: the editor's page (new, or edit when `estimateId` is given):
   * the header with the way back, the settings' validity, then the form.
   * A STAFF member the business doesn't let write gets the restricted
   * state (the server refuses anyway).
   */
  interface Props {
    page: OrdersPage;
    estimateId?: string | null;
  }
  let { page: o, estimateId = null }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const listHref = $derived(`${o.tenant}/orders/estimates`);
  const canWrite = $derived(estimateId ? o.access.estimatesUpdate : o.access.estimatesCreate);

  const settings = createQuery(() => ({
    queryKey: estimateKeys.settings(o.businessId),
    queryFn: () => fetchEstimateSettings(client, o.businessId),
    enabled: canWrite,
  }));
  const existing = createQuery(() => ({
    queryKey: estimateKeys.detail({ businessId: o.businessId, estimateId: estimateId ?? '' }),
    queryFn: () => fetchEstimate(client, { businessId: o.businessId, estimateId: estimateId! }),
    enabled: !!estimateId && canWrite,
  }));
  const isManager = $derived(o.access.estimatesConvert);
  const staffBlocked = $derived(!isManager && settings.data && !settings.data.staffCanCreate);
  const loading = $derived(settings.isPending || (!!estimateId && existing.isPending));
  const loadError = $derived(settings.error ?? existing.error);
  const title = $derived(
    estimateId
      ? existing.data
        ? m.orders_est_edit_title({ number: existing.data.number })
        : m.orders_est_edit()
      : m.orders_est_new(),
  );

  async function saved(e: Estimate) {
    await invalidateEstimates(queryClient, o.businessId);
    toast.success(
      estimateId
        ? m.orders_est_toast_saved({ number: e.number })
        : m.orders_est_toast_created({ number: e.number }),
    );
    await goto(`${listHref}/${e.id}`);
  }
</script>

<svelte:head><title>{title} · {o.businessName}</title></svelte:head>

<div class="flex flex-col gap-8 pb-24 sm:pb-8">
  <PageHeader
    {title}
    description={estimateId ? undefined : m.orders_est_new_lead()}
    back={{
      href: estimateId ? `${listHref}/${estimateId}` : listHref,
      label: estimateId ? m.orders_est_back_to_estimate() : m.orders_est_back_to_list(),
    }}
  />
  {#if !canWrite || staffBlocked}
    <PageEmpty
      kind="restricted"
      title={m.orders_est_staff_off_title()}
      description={m.err_estimate_staff_disabled()}
    />
  {:else if loading}
    <FormSkeleton rows={6} />
  {:else if loadError}
    <Alert tone="destructive" title={toPresentedError(loadError).message}>
      {#snippet actions()}<Button
          variant="outline"
          size="sm"
          onclick={() => {
            void settings.refetch();
            if (estimateId) void existing.refetch();
          }}>{m.common_retry()}</Button
        >{/snippet}
    </Alert>
  {:else if estimateId && existing.data && !existing.data.editable}
    <Alert tone="warning">{m.orders_est_not_editable()}</Alert>
  {:else}
    <EstimateEditor
      {client}
      page={o}
      estimate={existing.data ?? null}
      canPickCustomer={o.access.estimatesCustomers}
      validityDays={settings.data?.validityDays ?? 15}
      onSaved={saved}
      onCancel={() => goto(estimateId ? `${listHref}/${estimateId}` : listHref)}
    />
  {/if}
</div>
