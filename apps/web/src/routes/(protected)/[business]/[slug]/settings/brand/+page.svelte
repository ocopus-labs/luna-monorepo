<script lang="ts">
  import {
    brandKeys,
    fetchOutletBrand,
    formatDate,
    leaveBrand,
    setOutletHqAccess,
    toPresentedError,
    type HqAccessLevel,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, ConfirmDialog, RadioGroup, toast } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import ConsentSummary from '$lib/settings/brand/ConsentSummary.svelte';
  import JoinBrand from '$lib/settings/brand/JoinBrand.svelte';
  import TransferOwnership from '$lib/settings/brand/TransferOwnership.svelte';
  import { hqAccessLabel, hqAccessOptions, relationLabel } from '$lib/settings/brand/labels';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import ReadOnlyRow from '$lib/settings/ReadOnlyRow.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';

  /**
   * Settings › Brand (RX-35, franchise-plan §2.2 and §5 "outlet-side
   * Settings › Brand"): the brand HQ this business belongs to, what HQ sees
   * here, and, for the business's own owner, joining a brand with a code,
   * changing HQ's access (franchisees), handing the outlet to a new owner and
   * leaving. Managers read it. Leaving takes effect at once. RX-36: whether
   * this outlet is on Enterprise, so the brand's HQ reports it.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();

  const brand = createQuery(() => ({
    queryKey: brandKeys.outlet(ws.businessId),
    queryFn: () => fetchOutletBrand(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const data = $derived(brand.data ?? null);
  const inBrand = $derived(!!data?.franchise);
  const isOwner = $derived(!!data?.isOwner && ws.access.sections.brand.write);

  let accessBusy = $state(false);
  let leaveOpen = $state(false);
  let leaving = $state(false);
  let actionError = $state<string | null>(null);

  async function refresh() {
    await brand.refetch();
    await ws.refreshContext();
  }

  async function changeAccess(value: string) {
    const next: HqAccessLevel = value === 'manager' ? 'manager' : 'console';
    if (!data || next === data.hqAccess) return;
    accessBusy = true;
    actionError = null;
    try {
      const saved = await setOutletHqAccess(ws.client, ws.businessId, next);
      ws.queryClient.setQueryData(brandKeys.outlet(ws.businessId), saved);
      toast.success(m.settings_brand_access_saved());
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      accessBusy = false;
    }
  }

  async function leave() {
    if (!data?.franchise) return;
    const name = data.franchise.name;
    leaving = true;
    actionError = null;
    try {
      await leaveBrand(ws.client, ws.businessId);
      leaveOpen = false;
      toast.success(m.settings_brand_left({ brand: name }));
      await refresh();
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      leaving = false;
    }
  }
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_brand(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_brand()} lead={m.settings_brand_lead()} />

{#if brand.isError}
  <SectionError
    what={m.settings_brand_noun()}
    message={toPresentedError(brand.error).message}
    onRetry={() => brand.refetch()}
    retrying={brand.isFetching}
  />
{:else if !data}
  <SettingsBlock id="brand-membership" title={m.settings_brand_membership()}>
    <FormSkeleton rows={3} />
  </SettingsBlock>
{:else if !inBrand}
  <SettingsBlock
    id="brand-join"
    title={m.settings_brand_join_title()}
    description={m.settings_brand_join_desc()}
  >
    {#if isOwner}
      <JoinBrand
        client={ws.client}
        businessId={ws.businessId}
        businessName={ws.name}
        onJoined={refresh}
      />
    {:else}
      <p class="text-sm leading-6 text-muted-foreground">{m.settings_brand_none()}</p>
      <ReadOnlyNote text={m.settings_brand_owner_only()} />
    {/if}
  </SettingsBlock>
{:else if data.franchise}
  <SettingsBlock id="brand-membership" title={m.settings_brand_membership()}>
    <div class="grid gap-x-8 gap-y-3 sm:grid-cols-3">
      <ReadOnlyRow label={m.settings_brand_name()} value={data.franchise.name} />
      <ReadOnlyRow label={m.settings_brand_relation()} value={relationLabel(data.relation)} />
      <ReadOnlyRow
        label={m.settings_brand_joined_on()}
        value={data.joinedAt ? formatDate(data.joinedAt, { timeZone: ws.timezone }) : ''}
      />
    </div>
  </SettingsBlock>

  {#if data.coverage}
    <SettingsBlock id="brand-coverage" title={m.settings_brand_coverage_title()}>
      <div class="flex flex-col items-start gap-4">
        {#if data.coverage.state === 'covered'}
          <p class="text-sm leading-6 text-muted-foreground">
            {m.settings_brand_coverage_covered()}
          </p>
        {:else}
          <Alert tone={data.coverage.state === 'grace' ? 'warning' : 'info'}>
            {data.coverage.state === 'grace' && data.coverage.graceUntil
              ? m.settings_brand_coverage_grace({
                  date: formatDate(data.coverage.graceUntil, { timeZone: ws.timezone }),
                })
              : m.settings_brand_coverage_uncovered()}
          </Alert>
          {#if data.isOwner && ws.access.sections.billing.read}
            <Button href="{ws.base}/billing" variant="outline"
              >{m.settings_brand_coverage_cta()}</Button
            >
          {/if}
        {/if}
      </div>
    </SettingsBlock>
  {/if}

  <SettingsBlock
    id="brand-access"
    title={m.settings_brand_access_title()}
    description={data.relation === 'company'
      ? m.settings_brand_access_company_desc()
      : m.settings_brand_access_franchisee_desc()}
  >
    <div class="flex flex-col gap-6">
      {#if isOwner && data.relation === 'franchisee'}
        <RadioGroup
          aria-label={m.settings_brand_access_title()}
          options={hqAccessOptions()}
          value={data.hqAccess ?? 'console'}
          disabled={accessBusy}
          onValueChange={changeAccess}
        />
      {:else}
        <ReadOnlyRow label={m.settings_brand_access_title()} value={hqAccessLabel(data.hqAccess)} />
      {/if}
      <ConsentSummary sees={data.hqSees} neverSees={data.hqNeverSees} />
    </div>
  </SettingsBlock>

  {#if isOwner}
    <SettingsBlock
      id="brand-transfer"
      title={m.settings_brand_transfer_title()}
      description={m.settings_brand_transfer_desc()}
    >
      <TransferOwnership
        client={ws.client}
        businessId={ws.businessId}
        timezone={ws.timezone}
        pending={data.pendingTransfer}
        onChanged={async () => {
          await brand.refetch();
        }}
      />
    </SettingsBlock>

    <SettingsBlock
      id="brand-leave"
      title={m.settings_brand_leave_title()}
      description={m.settings_brand_leave_desc()}
    >
      <div>
        <Button variant="destructive" onclick={() => (leaveOpen = true)}
          >{m.settings_brand_leave_button({ brand: data.franchise.name })}</Button
        >
      </div>
    </SettingsBlock>
  {:else}
    <ReadOnlyNote text={m.settings_brand_owner_only()} />
  {/if}

  {#if actionError}<Alert tone="destructive" class="mt-4">{actionError}</Alert>{/if}

  <ConfirmDialog
    bind:open={leaveOpen}
    tone="destructive"
    title={m.settings_brand_leave_confirm_title({ brand: data.franchise.name })}
    description={m.settings_brand_leave_confirm_body()}
    confirmLabel={m.settings_brand_leave_title()}
    cancelLabel={m.common_cancel()}
    busy={leaving}
    onConfirm={leave}
  />
{/if}
