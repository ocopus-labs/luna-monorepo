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
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { CONSENT_VERSION, browserStaffClient } from '$lib/session/staff';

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
  const COPY: Record<ConsentType, { label: string; description: string; withdraw?: string }> = {
    essential: {
      label: 'Essential',
      description: 'Signing you in and keeping your account secure.',
    },
    data_processing: {
      label: 'Running your account',
      description: 'Processing your business data so orders, bills and reports work.',
    },
    notice_ack: {
      label: 'Privacy notice',
      description: 'You read the privacy notice.',
    },
    analytics: {
      label: 'Usage analytics',
      description: 'How you use the app, to help us improve it.',
      withdraw: 'We stop collecting usage data from your account.',
    },
    marketing: {
      label: 'Marketing email',
      description: 'Product news and offers. The same choice as on Notifications.',
      withdraw: 'We stop sending you product news and offers.',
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
      await refresh();
      toast.success(`${COPY[type].label}: on`);
    } catch (error) {
      toast.error('Couldn’t save your choice', { description: toPresentedError(error).message });
    } finally {
      pending = null;
    }
  }

  async function withdraw() {
    if (!withdrawType) return;
    await revokeConsent(client, withdrawType);
    await refresh();
    toast.success(`${COPY[withdrawType].label}: withdrawn`);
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
    toast.success(`Assistant consent withdrawn for ${aiTarget.businessName}`);
  }

  const shown = $derived(showAll ? (history.data ?? []) : (history.data ?? []).slice(0, 5));
</script>

{#if stateSection.current.status === 'loading'}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading consent">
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
    title="Couldn’t load your consent choices"
    message={stateSection.current.error.message}
    onRetry={() => notice.refetch()}
    retrying={notice.isFetching}
  />
{:else if notice.data}
  <ul class="flex flex-col divide-y border-y">
    <li class="flex items-start justify-between gap-6 py-4">
      <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm font-medium text-foreground">Privacy notice</p>
        <p class="text-sm text-muted-foreground">
          {#if notice.data.acknowledgedAt && !notice.data.required}
            You read version {notice.data.acknowledgedVersion} on
            {accountDateTime(notice.data.acknowledgedAt)}. Running your account rests on our
            contract with you, not on consent.
          {:else}
            Version {notice.data.currentVersion} is waiting for you to read it.
          {/if}
        </p>
      </div>
      <Button variant="outline" size="sm" href="/privacy" target="_blank" rel="noopener"
        >Read<span class="sr-only"> the privacy notice (opens in a new tab)</span></Button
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
            <Field.Label class="text-sm font-medium text-foreground">{COPY[type].label}</Field.Label
            >
            <Field.Description>{COPY[type].description} Optional.</Field.Description>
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
  <h3 class="text-sm font-medium text-foreground">Assistant</h3>
  <p class="text-sm text-muted-foreground">
    Each business asks, before your first question, that your questions and its data may go to the
    model provider. Withdraw it here; the assistant asks again next time.
  </p>
  {#if assistantSection.current.status === 'loading'}
    <ul
      class="flex flex-col divide-y border-y"
      aria-busy="true"
      aria-label="Loading assistant consent"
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
      title="Couldn’t load the assistant choices"
      message={assistantSection.current.error.message}
      onRetry={() => assistant.refetch()}
      retrying={assistant.isFetching}
    />
  {:else if assistantSection.current.status === 'empty'}
    <p class="text-sm text-muted-foreground">You haven’t used the assistant in any business.</p>
  {:else}
    <ul class="flex flex-col divide-y border-y text-sm" aria-label="Assistant consent">
      {#each assistant.data ?? [] as entry (entry.businessId)}
        <li class="flex items-center justify-between gap-4 py-2.5">
          <span class="min-w-0 text-foreground">
            {entry.businessName}
            <span class="text-muted-foreground">
              · agreed {accountDateTime(entry.acknowledgedAt)}</span
            >
          </span>
          <Button
            variant="ghost"
            size="sm"
            onclick={() => {
              aiTarget = entry;
              aiOpen = true;
            }}>Withdraw<span class="sr-only"> for {entry.businessName}</span></Button
          >
        </li>
      {/each}
    </ul>
  {/if}
</div>

<div class="flex flex-col gap-3">
  <h3 class="text-sm font-medium text-foreground">History</h3>
  {#if historySection.current.status === 'loading'}
    <div class="flex flex-col gap-2" aria-busy="true">
      <Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-2/3" />
    </div>
  {:else if historySection.current.status === 'error'}
    <ErrorState
      level={4}
      title="Couldn’t load the history"
      message={historySection.current.error.message}
      onRetry={() => history.refetch()}
      retrying={history.isFetching}
    />
  {:else if historySection.current.status === 'empty'}
    <p class="text-sm text-muted-foreground">No changes yet.</p>
  {:else}
    <ul class="flex flex-col divide-y border-y text-sm" aria-label="Consent history">
      {#each shown as record (record.id)}
        <li class="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
          <span class="text-foreground sm:order-2 sm:flex-1">
            {COPY[record.type].label}
            <span class="text-muted-foreground"> · {record.granted ? 'Given' : 'Withdrawn'}</span>
          </span>
          <span class="text-muted-foreground tabular-nums sm:order-1 sm:w-44 sm:shrink-0"
            >{accountDateTime(record.at)}</span
          >
          <span class="hidden text-xs text-muted-foreground sm:order-3 sm:inline"
            >Policy {record.version}</span
          >
        </li>
      {/each}
    </ul>
    {#if (history.data?.length ?? 0) > 5}
      <div>
        <Button variant="ghost" size="sm" onclick={() => (showAll = !showAll)}>
          {showAll ? 'Show fewer' : `Show all ${history.data?.length}`}
        </Button>
      </div>
    {/if}
  {/if}
</div>

<ConfirmDialog
  bind:open={withdrawOpen}
  title="Withdraw {withdrawType ? COPY[withdrawType].label.toLowerCase() : ''} consent?"
  description={withdrawType ? COPY[withdrawType].withdraw : undefined}
  confirmLabel="Withdraw"
  busyLabel="Withdrawing…"
  tone="primary"
  onConfirm={withdraw}
/>

<ConfirmDialog
  bind:open={aiOpen}
  title="Withdraw assistant consent?"
  description={aiTarget
    ? `The assistant in ${aiTarget.businessName} stops until you agree again. Past conversations follow the usual retention.`
    : undefined}
  confirmLabel="Withdraw"
  busyLabel="Withdrawing…"
  tone="primary"
  onConfirm={withdrawAssistant}
/>
