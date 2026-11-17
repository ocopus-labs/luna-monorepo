<script lang="ts">
  import {
    brandKeys,
    fetchOutletBrand,
    formatDate,
    leaveBrand,
    setOutletHistory,
    setOutletHqAccess,
    toPresentedError,
    type HqAccessLevel,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Checkbox,
    ConfirmDialog,
    ErrorState,
    Field,
    FormSkeleton,
    Icon,
    Input,
    PageEmpty,
    PageHeader,
    RadioGroup,
    SettingRow,
    SettingsGroup,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import JoinBrand from '$lib/settings/brand/JoinBrand.svelte';
  import TransferOwnership from '$lib/settings/brand/TransferOwnership.svelte';
  import {
    hqAccessLabel,
    hqAccessOptions,
    hqNeverSeesLabels,
    hqSeesLabels,
    relationLabel,
  } from '$lib/settings/brand/labels';
  import { businessVertical } from '$lib/i18n/vertical';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';

  /**
   * Settings › Brand (RX-35, franchise-plan §2.2 and §5 "outlet-side
   * Settings › Brand"): the brand HQ this business belongs to, what HQ sees
   * here, and, for the business's own owner, joining a brand with a code,
   * changing HQ's access (franchisees), handing the outlet to a new owner and
   * leaving. Managers read it. Leaving takes effect at once. RX-36: whether
   * this outlet is on Enterprise, so the brand's HQ reports it.
   *
   * UI-4f: Settings-form groups (membership, what HQ sees, transfer, leave);
   * leaving is a quiet destructive action, not the loudest thing on the
   * page; a manager reads it with the values as text.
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
  let historyBusy = $state(false);
  /** ML-1: turning the history on asks for a two-step code when 2FA is on. */
  let historyCodeOpen = $state(false);
  let historyCode = $state('');
  let historyCodeError = $state<string | null>(null);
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

  /**
   * ML-1: the owner's own business, read by HQ from its first day or its join.
   * Widening is a consent: with 2FA on the API answers `STEP_UP_REQUIRED` and
   * we ask for a code, as joining a brand does.
   */
  async function changeHistory(show: boolean, twoFactorCode?: string) {
    if (!data || show === data.showHistory) return;
    historyBusy = true;
    actionError = null;
    historyCodeError = null;
    try {
      const saved = await setOutletHistory(ws.client, ws.businessId, {
        showHistory: show,
        ...(twoFactorCode ? { twoFactorCode } : {}),
      });
      ws.queryClient.setQueryData(brandKeys.outlet(ws.businessId), saved);
      historyCodeOpen = false;
      historyCode = '';
      toast.success(
        show ? m.settings_brand_history_saved_on() : m.settings_brand_history_saved_off(),
      );
    } catch (e) {
      const err = toPresentedError(e);
      if (err.code === 'STEP_UP_REQUIRED') historyCodeOpen = true;
      else if (historyCodeOpen) historyCodeError = err.message;
      else actionError = err.message;
    } finally {
      historyBusy = false;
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

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_brand()} description={m.settings_brand_lead()} />

  {#snippet value(text: string | null | undefined)}
    <span
      class={[
        'block text-right text-sm break-words',
        text ? 'text-foreground' : 'text-muted-foreground',
      ]}>{text || m.settings_not_set()}</span
    >
  {/snippet}

  {#if brand.isError && !data}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_brand_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(brand.error).message })}
      onRetry={() => brand.refetch()}
      retrying={brand.isFetching}
    />
  {:else if !data}
    <FormSkeleton rows={4} />
  {:else if !inBrand}
    {#if isOwner}
      <SettingsGroup
        id="brand-join"
        title={m.settings_brand_join_title()}
        description={m.settings_brand_join_desc()}
      >
        <div class="py-1">
          <JoinBrand
            client={ws.client}
            businessId={ws.businessId}
            businessName={ws.name}
            onJoined={refresh}
          />
        </div>
      </SettingsGroup>
    {:else}
      <PageEmpty
        kind="restricted"
        title={m.settings_brand_none()}
        description={m.settings_brand_owner_only()}
      />
    {/if}
  {:else if data.franchise}
    <div class="flex flex-col gap-8">
      <SettingsGroup id="brand-membership" title={m.settings_brand_membership()}>
        <SettingRow label={m.settings_brand_name()}>
          {#snippet control()}{@render value(data.franchise?.name)}{/snippet}
        </SettingRow>
        <SettingRow label={m.settings_brand_relation()}>
          {#snippet control()}{@render value(relationLabel(data.relation))}{/snippet}
        </SettingRow>
        <SettingRow label={m.settings_brand_joined_on()}>
          {#snippet control()}{@render value(
              data.joinedAt ? formatDate(data.joinedAt, { timeZone: ws.timezone }) : '',
            )}{/snippet}
        </SettingRow>
        {#if data.coverage}
          <SettingRow
            label={m.settings_brand_coverage_title()}
            description={data.coverage.state === 'covered'
              ? m.settings_brand_coverage_covered()
              : data.coverage.state === 'grace' && data.coverage.graceUntil
                ? m.settings_brand_coverage_grace({
                    date: formatDate(data.coverage.graceUntil, { timeZone: ws.timezone }),
                  })
                : m.settings_brand_coverage_uncovered()}
          >
            {#snippet control()}
              {#if data.coverage?.state !== 'covered' && data.isOwner && ws.access.sections.billing.read}
                <Button href="{ws.base}/billing" variant="outline"
                  >{m.settings_brand_coverage_cta()}</Button
                >
              {:else if data.coverage?.state === 'covered'}
                <Icon name="check-circle" size={20} class="text-success" />
              {:else}
                <span class="flex items-center gap-1.5 text-sm text-warning-ink">
                  <span class="size-2 rounded-full bg-warning" aria-hidden="true"></span>
                  {m.settings_u4_brand_not_covered()}
                </span>
              {/if}
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      <SettingsGroup
        id="brand-access"
        title={m.settings_brand_access_title()}
        description={data.relation === 'company'
          ? m.settings_brand_access_company_desc()
          : m.settings_brand_access_franchisee_desc()}
      >
        {#if isOwner && data.relation === 'franchisee'}
          <SettingRow label={m.settings_u4_brand_access_level()} layout="stacked">
            {#snippet control()}
              <RadioGroup
                aria-label={m.settings_brand_access_title()}
                options={hqAccessOptions()}
                value={data.hqAccess ?? 'console'}
                disabled={accessBusy}
                onValueChange={changeAccess}
              />
            {/snippet}
          </SettingRow>
        {:else}
          <SettingRow label={m.settings_u4_brand_access_level()}>
            {#snippet control()}{@render value(hqAccessLabel(data.hqAccess))}{/snippet}
          </SettingRow>
        {/if}
        {#if isOwner && data.historyChangeable}
          <div class="py-4">
            <Field.Root orientation="horizontal" class="items-start">
              <Checkbox
                checked={data.showHistory}
                disabled={historyBusy}
                onCheckedChange={(v) => changeHistory(v === true)}
                class="mt-0.5"
                data-testid="brand-show-history"
              />
              <div class="flex flex-col gap-0.5">
                <Field.Label
                  >{m.settings_brand_history_label({ vertical: businessVertical() })}</Field.Label
                >
                <Field.Description>{m.settings_brand_history_desc()}</Field.Description>
              </div>
            </Field.Root>
          </div>
        {/if}
        <SettingRow label={m.settings_brand_sees_title()} layout="stacked">
          {#snippet control()}
            <ul class="flex flex-col gap-1.5">
              {#each hqSeesLabels(data.hqSees) as line (line)}
                <li class="flex items-start gap-2 text-sm leading-6 text-foreground">
                  <Icon name="check" size={16} class="mt-1 shrink-0 text-success" />
                  <span>{line}</span>
                </li>
              {/each}
            </ul>
          {/snippet}
        </SettingRow>
        <SettingRow label={m.settings_brand_never_title()} layout="stacked">
          {#snippet control()}
            <ul class="flex flex-col gap-1.5">
              {#each hqNeverSeesLabels(data.hqNeverSees) as line (line)}
                <li class="flex items-start gap-2 text-sm leading-6 text-muted-foreground">
                  <Icon name="close" size={16} class="mt-1 shrink-0" />
                  <span>{line}</span>
                </li>
              {/each}
            </ul>
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      {#if isOwner}
        <SettingsGroup
          id="brand-transfer"
          title={m.settings_brand_transfer_title()}
          description={m.settings_brand_transfer_desc()}
        >
          <div class="py-1">
            <TransferOwnership
              client={ws.client}
              businessId={ws.businessId}
              timezone={ws.timezone}
              pending={data.pendingTransfer}
              onChanged={async () => {
                await brand.refetch();
              }}
            />
          </div>
        </SettingsGroup>

        <SettingsGroup
          id="brand-leave"
          title={m.settings_brand_leave_title()}
          description={m.settings_u4_brand_leave_desc({ vertical: businessVertical() })}
        >
          <SettingRow label={m.settings_brand_leave_button({ brand: data.franchise.name })}>
            {#snippet control()}
              <Button variant="destructive-ghost" onclick={() => (leaveOpen = true)}
                >{m.settings_brand_leave_title()}</Button
              >
            {/snippet}
          </SettingRow>
        </SettingsGroup>
      {:else}
        <ReadOnlyNote text={m.settings_brand_owner_only()} />
      {/if}

      {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
    </div>

    <ConfirmDialog
      bind:open={historyCodeOpen}
      title={m.settings_brand_history_label({ vertical: businessVertical() })}
      description={m.settings_brand_history_code_body()}
      confirmLabel={m.settings_brand_history_confirm()}
      cancelLabel={m.common_cancel()}
      busy={historyBusy}
      confirmDisabled={!historyCode.trim()}
      onConfirm={() => changeHistory(true, historyCode.trim())}
      onCancel={() => {
        historyCode = '';
        historyCodeError = null;
      }}
    >
      <Field.Root>
        <Field.Label>{m.settings_brand_two_factor_label()}</Field.Label>
        <Input
          data-private
          bind:value={historyCode}
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength={24}
        />
        <Field.Description>{m.settings_brand_two_factor_hint()}</Field.Description>
      </Field.Root>
      {#if historyCodeError}<Alert tone="destructive">{historyCodeError}</Alert>{/if}
    </ConfirmDialog>

    <ConfirmDialog
      bind:open={leaveOpen}
      tone="destructive"
      title={m.settings_brand_leave_confirm_title({ brand: data.franchise.name })}
      description={m.settings_u4_brand_leave_confirm_body({ vertical: businessVertical() })}
      confirmLabel={m.settings_brand_leave_title()}
      cancelLabel={m.common_cancel()}
      busy={leaving}
      onConfirm={leave}
    />
  {/if}
</div>
