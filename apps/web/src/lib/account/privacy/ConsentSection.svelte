<script lang="ts">
  import { accountDateTime } from '$lib/account/time.svelte';
  import {
    fetchAssistantConsents,
    fetchConsentHistory,
    fetchNoticeStatus,
    grantConsent,
    queryKeys,
    revokeConsent,
    toPresentedError,
    withdrawAssistantConsent,
    type AssistantConsent,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { OPTIONAL_STAFF_CONSENTS, type ConsentType } from '@ocopus/domain/browser';
  import { Button, ErrorState, Field, Skeleton, Switch, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { CONSENT_VERSION, browserStaffClient } from '$lib/session/staff';
  import { productAnalytics, track } from '$lib/analytics/gate';

  /**
   * Privacy and consent (PRD 01 AUTH-FR-29, compliance PR-5): the privacy
   * notice the user acknowledged (account processing rests on the contract,
   * so it is not a toggle), the optional consents with withdraw and grant,
   * the assistant consent per business, and the history below.
   */
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const notice = createQuery(() => ({
    queryKey: queryKeys.account.notice(),
    queryFn: () => fetchNoticeStatus(client),
    staleTime: 0,
  }));
  const history = createQuery(() => ({
    queryKey: queryKeys.account.consentHistory(),
    queryFn: () => fetchConsentHistory(client),
    staleTime: 0,
  }));
  const assistant = createQuery(() => ({
    queryKey: queryKeys.account.assistantConsents(),
    queryFn: () => fetchAssistantConsents(client),
    staleTime: 0,
  }));
  const stateSection = sectionState(
    () => notice,
    () => ({ isEmpty: () => false }),
  );
  const historySection = sectionState(() => history);
  const assistantSection = sectionState(
    () => assistant,
    () => ({ isEmpty: (d: AssistantConsent[]) => d.length === 0 }),
  );

  type Optional = (typeof OPTIONAL_STAFF_CONSENTS)[number];
  /** Message functions, called at render time so the words follow the UI language. */
  const COPY: Record<
    ConsentType,
    {
      label: () => string;
      description: () => string;
      withdraw?: () => string;
      withdrawTitle?: () => string;
    }
  > = {
    essential: {
      label: m.account_privacy_consent_essential,
      description: m.account_privacy_consent_essential_description,
    },
    data_processing: {
      label: m.account_privacy_consent_processing,
      description: m.account_privacy_consent_processing_description,
    },
    notice_ack: {
      label: m.account_privacy_consent_notice,
      description: m.account_privacy_consent_notice_description,
    },
    analytics: {
      label: m.account_privacy_consent_analytics,
      description: m.account_privacy_consent_analytics_description,
      withdraw: m.account_privacy_consent_analytics_withdraw,
      withdrawTitle: m.account_privacy_withdraw_title_analytics,
    },
    marketing: {
      label: m.account_privacy_consent_marketing,
      description: m.account_privacy_consent_marketing_description,
      withdraw: m.account_privacy_consent_marketing_withdraw,
      withdrawTitle: m.account_privacy_withdraw_title_marketing,
    },
  };

  let pending = $state<Optional | null>(null);
  let withdrawType = $state<Optional | null>(null);
  let withdrawOpen = $state(false);
  let aiTarget = $state<AssistantConsent | null>(null);
  let aiOpen = $state(false);
  let showAll = $state(false);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.account.notice() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.consent() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.consentHistory() }),
    ]);
  }

  async function change(type: Optional, on: boolean) {
    if (!on) {
      withdrawType = type;
      withdrawOpen = true;
      return;
    }
    pending = type;
    try {
      await grantConsent(client, type, CONSENT_VERSION);
      // Product analytics starts (or stays off) at once, not on the next load.
      if (type === 'analytics') productAnalytics.setConsent(true);
      track('consent_changed', { type, granted: true });
      await refresh();
      toast.success(m.account_privacy_consent_turned_on({ label: COPY[type].label() }));
    } catch (error) {
      toast.error(m.account_privacy_save_failed(), {
        description: toPresentedError(error).message,
      });
    } finally {
      pending = null;
    }
  }

  async function withdraw() {
    if (!withdrawType) return;
    const type = withdrawType;
    // Withdrawing analytics stops sending before the request: nothing more
    // leaves this device, and PostHog's stored id is cleared (PostHog plan PR 3).
    if (type === 'analytics') productAnalytics.setConsent(false);
    else track('consent_changed', { type, granted: false });
    await revokeConsent(client, type);
    await refresh();
    toast.success(m.account_privacy_consent_withdrawn_toast({ label: COPY[withdrawType].label() }));
  }

  async function withdrawAssistant() {
    if (!aiTarget) return;
    try {
      await withdrawAssistantConsent(client, aiTarget.businessId);
    } catch (error) {
      // 404: nothing left to withdraw (another device did it); same outcome.
      if ((error as { status?: number }).status !== 404) throw error;
    }
    await queryClient.invalidateQueries({ queryKey: queryKeys.account.assistantConsents() });
    toast.success(m.account_privacy_ai_withdrawn_toast({ business: aiTarget.businessName }));
  }

  const shown = $derived(showAll ? (history.data ?? []) : (history.data ?? []).slice(0, 5));
</script>

{#if stateSection.current.status === 'loading'}
  <ul
    class="flex flex-col divide-y border-y"
    aria-busy="true"
    aria-label={m.account_privacy_loading()}
  >
    {#each [0, 1, 2] as i (i)}
      <li class="flex items-center gap-6 py-4">
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-80 max-w-full" />
        </div>
        <Skeleton class="h-6 w-10 rounded-full" />
      </li>
    {/each}
  </ul>
{:else if stateSection.current.status === 'error'}
  <ErrorState
    level={3}
    title={m.account_privacy_load_failed()}
    message={stateSection.current.error.message}
    onRetry={() => notice.refetch()}
    retrying={notice.isFetching}
  />
{:else if notice.data}
  <ul class="flex flex-col divide-y border-y">
    <li class="flex items-start justify-between gap-6 py-4">
      <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm font-medium text-foreground">{m.account_privacy_consent_notice()}</p>
        <p class="text-sm text-muted-foreground">
          {#if notice.data.acknowledgedAt && !notice.data.required}
            {m.account_privacy_notice_read_on({
              version: String(notice.data.acknowledgedVersion ?? ''),
              date: accountDateTime(notice.data.acknowledgedAt),
            })}
          {:else}
            {m.account_privacy_notice_waiting({ version: String(notice.data.currentVersion) })}
          {/if}
        </p>
      </div>
      <Button variant="outline" size="sm" href="/privacy" target="_blank" rel="noopener"
        >{m.account_privacy_notice_read()}<span class="sr-only"
          >{m.account_privacy_notice_read_sr()}</span
        ></Button
      >
    </li>
    {#each OPTIONAL_STAFF_CONSENTS as type (type)}
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          disabled={pending === type}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >{COPY[type].label()}</Field.Label
            >
            <Field.Description
              >{m.account_privacy_consent_optional_description({
                description: COPY[type].description(),
              })}</Field.Description
            >
          </div>
          <Switch
            bind:checked={() => notice.data?.optional[type] ?? false, (v) => change(type, v)}
            class="mt-0.5"
          />
        </Field.Root>
      </li>
    {/each}
  </ul>
{/if}

<div class="flex flex-col gap-3">
  <h3 class="text-sm font-medium text-foreground">{m.account_privacy_assistant_title()}</h3>
  <p class="text-sm text-muted-foreground">
    {m.account_privacy_assistant_lead()}
  </p>
  {#if assistantSection.current.status === 'loading'}
    <ul
      class="flex flex-col divide-y border-y"
      aria-busy="true"
      aria-label={m.account_privacy_assistant_loading()}
    >
      {#each [0, 1] as i (i)}
        <li class="flex items-center justify-between gap-4 py-2.5">
          <Skeleton class="h-4 w-48" /><Skeleton class="h-9 w-20" />
        </li>
      {/each}
    </ul>
  {:else if assistantSection.current.status === 'error'}
    <ErrorState
      level={4}
      title={m.account_privacy_assistant_load_failed()}
      message={assistantSection.current.error.message}
      onRetry={() => assistant.refetch()}
      retrying={assistant.isFetching}
    />
  {:else if assistantSection.current.status === 'empty'}
    <p class="text-sm text-muted-foreground">{m.account_privacy_assistant_none()}</p>
  {:else}
    <ul
      class="flex flex-col divide-y border-y text-sm"
      aria-label={m.account_privacy_assistant_list()}
    >
      {#each assistant.data ?? [] as entry (entry.businessId)}
        <li class="flex items-center justify-between gap-4 py-2.5">
          <span class="min-w-0 text-foreground">
            {entry.businessName}
            <span class="text-muted-foreground">
              {m.account_privacy_assistant_agreed({
                date: accountDateTime(entry.acknowledgedAt),
              })}</span
            >
          </span>
          <Button
            variant="ghost"
            size="sm"
            onclick={() => {
              aiTarget = entry;
              aiOpen = true;
            }}
            >{m.account_privacy_withdraw()}<span class="sr-only"
              >{m.account_privacy_withdraw_for_sr({ business: entry.businessName })}</span
            ></Button
          >
        </li>
      {/each}
    </ul>
  {/if}
</div>

<div class="flex flex-col gap-3">
  <h3 class="text-sm font-medium text-foreground">{m.account_privacy_history_title()}</h3>
  {#if historySection.current.status === 'loading'}
    <div class="flex flex-col gap-2" aria-busy="true">
      <Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-2/3" />
    </div>
  {:else if historySection.current.status === 'error'}
    <ErrorState
      level={4}
      title={m.account_privacy_history_load_failed()}
      message={historySection.current.error.message}
      onRetry={() => history.refetch()}
      retrying={history.isFetching}
    />
  {:else if historySection.current.status === 'empty'}
    <p class="text-sm text-muted-foreground">{m.account_privacy_history_none()}</p>
  {:else}
    <ul
      class="flex flex-col divide-y border-y text-sm"
      aria-label={m.account_privacy_history_list()}
    >
      {#each shown as record (record.id)}
        <li class="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
          <span class="text-foreground sm:order-2 sm:flex-1">
            {COPY[record.type].label()}
            <span class="text-muted-foreground">
              · {record.granted
                ? m.account_privacy_history_given()
                : m.account_privacy_history_withdrawn()}</span
            >
          </span>
          <span class="text-muted-foreground tabular-nums sm:order-1 sm:w-44 sm:shrink-0"
            >{accountDateTime(record.at)}</span
          >
          <span class="hidden text-xs text-muted-foreground sm:order-3 sm:inline"
            >{m.account_privacy_history_policy({ version: String(record.version) })}</span
          >
        </li>
      {/each}
    </ul>
    {#if (history.data?.length ?? 0) > 5}
      <div>
        <Button variant="ghost" size="sm" onclick={() => (showAll = !showAll)}>
          {showAll
            ? m.account_privacy_history_show_fewer()
            : m.account_privacy_history_show_all({ count: String(history.data?.length ?? 0) })}
        </Button>
      </div>
    {/if}
  {/if}
</div>

<ConfirmDialog
  bind:open={withdrawOpen}
  title={withdrawType ? (COPY[withdrawType].withdrawTitle?.() ?? '') : ''}
  description={withdrawType ? COPY[withdrawType].withdraw?.() : undefined}
  confirmLabel={m.account_privacy_withdraw()}
  busyLabel={m.account_privacy_withdrawing()}
  tone="primary"
  onConfirm={withdraw}
/>

<ConfirmDialog
  bind:open={aiOpen}
  title={m.account_privacy_withdraw_title_ai()}
  description={aiTarget
    ? m.account_privacy_withdraw_ai_body({ business: aiTarget.businessName })
    : undefined}
  confirmLabel={m.account_privacy_withdraw()}
  busyLabel={m.account_privacy_withdrawing()}
  tone="primary"
  onConfirm={withdrawAssistant}
/>
