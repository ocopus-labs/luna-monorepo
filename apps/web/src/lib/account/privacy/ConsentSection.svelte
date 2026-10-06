<script lang="ts">
  import { accountDateTime } from '$lib/account/time.svelte';
  import {
    fetchConsentHistory,
    fetchConsentState,
    grantConsent,
    queryKeys,
    revokeConsent,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { CONSENT_TYPES, type ConsentType } from '@ocopus/domain';
  import { Badge, Button, ErrorState, Field, Skeleton, Switch, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { CONSENT_VERSION, browserStaffClient } from '$lib/session/staff';

  /**
   * Privacy and consent (PRD 01 AUTH-FR-29): the effective state per type,
   * with withdraw (after a confirm) and grant, and the history below. Types
   * come from `CONSENT_TYPES`; `essential` can't be withdrawn.
   */
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const effective = createQuery(() => ({
    queryKey: queryKeys.account.consent(),
    queryFn: () => fetchConsentState(client),
    staleTime: 0,
  }));
  const history = createQuery(() => ({
    queryKey: queryKeys.account.consentHistory(),
    queryFn: () => fetchConsentHistory(client),
    staleTime: 0,
  }));
  const stateSection = sectionState(
    () => effective,
    () => ({ isEmpty: () => false }),
  );
  const historySection = sectionState(() => history);

  const COPY: Record<ConsentType, { label: string; description: string; withdraw?: string }> = {
    essential: {
      label: 'Essential',
      description: 'Signing you in and keeping your account secure. The app can’t work without it.',
    },
    data_processing: {
      label: 'Running your account',
      description: 'Processing your business data so orders, bills and reports work.',
      withdraw:
        'We can’t run your account without it. Next time you open the app you’ll be asked to agree again before you can continue.',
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

  // Required first, then the optional ones, in the order people think of them.
  const ORDER: readonly ConsentType[] = (
    ['essential', 'data_processing', 'analytics', 'marketing'] as const
  ).filter((t) => (CONSENT_TYPES as readonly string[]).includes(t));

  let pending = $state<ConsentType | null>(null);
  let withdrawType = $state<ConsentType | null>(null);
  let withdrawOpen = $state(false);
  let showAll = $state(false);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.account.consent() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.consentHistory() }),
    ]);
  }

  async function change(type: ConsentType, on: boolean) {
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

  const shown = $derived(showAll ? (history.data ?? []) : (history.data ?? []).slice(0, 5));
</script>

{#if stateSection.current.status === 'loading'}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading consent">
    {#each CONSENT_TYPES as type (type)}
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
    onRetry={() => effective.refetch()}
    retrying={effective.isFetching}
  />
{:else if effective.data}
  <ul class="flex flex-col divide-y border-y">
    {#each ORDER as type (type)}
      <li class="py-4">
        {#if type === 'essential'}
          <div class="flex items-start justify-between gap-6">
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="text-sm font-medium text-foreground">{COPY[type].label}</p>
              <p class="text-sm text-muted-foreground">{COPY[type].description}</p>
            </div>
            <Badge>Always on</Badge>
          </div>
        {:else}
          <Field.Root
            orientation="horizontal"
            disabled={pending === type}
            class="items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-col gap-0.5">
              <Field.Label class="text-sm font-medium text-foreground"
                >{COPY[type].label}</Field.Label
              >
              <Field.Description>{COPY[type].description}</Field.Description>
            </div>
            <Switch
              bind:checked={() => effective.data?.[type] ?? false, (v) => change(type, v)}
              class="mt-0.5"
            />
          </Field.Root>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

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
        <li
          class="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)_auto]"
        >
          <span class="text-muted-foreground tabular-nums">{accountDateTime(record.at)}</span>
          <span class="col-start-1 text-foreground sm:col-start-auto">
            {COPY[record.type].label}
            <span class="text-muted-foreground"> · {record.granted ? 'Given' : 'Withdrawn'}</span>
          </span>
          <span
            class="row-span-2 row-start-1 self-center text-xs text-muted-foreground sm:row-span-1 sm:row-start-auto"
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
  tone={withdrawType === 'data_processing' ? 'destructive' : 'primary'}
  onConfirm={withdraw}
/>
