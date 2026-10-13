<script lang="ts">
  import {
    dailySummaryKeys,
    fetchMySummarySubscriptions,
    stopMySummarySubscription,
    timeZoneLabel,
    toPresentedError,
    type AccountSummarySubscription,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ConfirmDialog,
    ErrorState,
    Icon,
    Skeleton,
    StatusBadge,
    toast,
  } from '@ocopus/ui';
  import { clockLabel } from '$lib/settings/notifications/present';
  import { browserStaffClient } from '$lib/session/staff';
  import SettingsSection from './SettingsSection.svelte';
  import SummaryNumberDialog from './SummaryNumberDialog.svelte';

  /**
   * Account › Notifications › "Daily summaries you receive"
   * (restroiq-gaps-brief §1.8): every business that sends you its daily
   * summary, where it arrives, and Stop. Stop is the same `stopped` state as
   * replying STOP on WhatsApp; an owner adds you again to restart it.
   */
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const mine = createQuery(() => ({
    queryKey: dailySummaryKeys.mine(),
    queryFn: () => fetchMySummarySubscriptions(client),
    staleTime: 0,
  }));

  let stopping = $state<AccountSummarySubscription | null>(null);
  let numberFor = $state<AccountSummarySubscription | null>(null);
  let numberOpen = $state(false);

  function openNumber(s: AccountSummarySubscription) {
    numberFor = s;
    numberOpen = true;
  }
  function replace(next: AccountSummarySubscription) {
    queryClient.setQueryData<AccountSummarySubscription[]>(dailySummaryKeys.mine(), (rows) =>
      rows?.map((r) => (r.recipientId === next.recipientId ? next : r)),
    );
  }
  let busy = $state(false);

  function statusOf(s: AccountSummarySubscription) {
    if (s.status === 'stopped') return { tone: 'neutral' as const, label: 'Stopped' };
    if (s.status === 'invited') return { tone: 'info' as const, label: 'Add your number' };
    if (s.status === 'pending') return { tone: 'warning' as const, label: 'Waiting for your code' };
    if (!s.summaryEnabled) return { tone: 'neutral' as const, label: 'Off for this business' };
    return { tone: 'success' as const, label: 'Active' };
  }

  async function confirmStop() {
    if (!stopping) return;
    busy = true;
    try {
      const next = await stopMySummarySubscription(client, stopping.recipientId);
      queryClient.setQueryData<AccountSummarySubscription[]>(dailySummaryKeys.mine(), (rows) =>
        rows?.map((r) => (r.recipientId === next.recipientId ? next : r)),
      );
      toast.success(`You won’t get ${next.businessName}’s summary any more`);
      stopping = null;
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      busy = false;
    }
  }
</script>

<SettingsSection
  id="daily-summaries"
  title="Daily summaries you receive"
  description="A business’s sales, orders and stock each morning, on WhatsApp or by email."
>
  {#if mine.isError}
    <ErrorState
      level={3}
      title="Couldn’t load your daily summaries"
      message={toPresentedError(mine.error).message}
      onRetry={() => mine.refetch()}
      retrying={mine.isFetching}
    />
  {:else if !mine.data}
    <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading">
      {#each [0, 1] as i (i)}
        <li class="flex items-center gap-6 py-4">
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-64 max-w-full" />
          </div>
          <Skeleton class="h-9 w-16 rounded-lg" />
        </li>
      {/each}
    </ul>
  {:else if mine.data.length === 0}
    <p class="border-y py-4 text-sm text-muted-foreground" data-no-summaries>
      None. An owner or manager can add you in their business’s Settings › Notifications.
    </p>
  {:else}
    <ul class="flex flex-col divide-y border-y" data-summaries>
      {#each mine.data as s (s.recipientId)}
        {@const st = statusOf(s)}
        <li class="flex flex-col gap-3 py-4 sm:flex-row sm:items-start">
          <div class="flex min-w-0 flex-1 items-start gap-3">
            <Icon
              name={s.channel === 'whatsapp' ? 'messages' : 'mail'}
              size={20}
              class="mt-0.5 shrink-0 text-muted-foreground"
            />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <p class="truncate text-sm font-medium text-foreground">{s.businessName}</p>
              <p class="text-sm text-muted-foreground tabular-nums">
                {s.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}
                {#if s.maskedAddress}· {s.maskedAddress}{:else}· add your number to start{/if}
                {#if s.status === 'active' && s.summaryEnabled}
                  · {clockLabel(s.sendAt)} {timeZoneLabel(s.timeZone)}
                {/if}
              </p>
              <StatusBadge tone={st.tone} label={st.label} class="mt-1.5 self-start" />
            </div>
          </div>
          <div class="flex shrink-0 flex-wrap gap-2 pl-8 sm:justify-end sm:pl-0">
            {#if s.channel === 'whatsapp' && s.status === 'invited'}
              <Button size="sm" onclick={() => openNumber(s)}>
                <Icon name="phone" size={16} />Add number
              </Button>
            {:else if s.channel === 'whatsapp' && s.status === 'pending'}
              <Button size="sm" onclick={() => openNumber(s)}>Enter code</Button>
            {/if}
            {#if s.status !== 'stopped'}
              <Button variant="outline" size="sm" onclick={() => (stopping = s)}>
                <Icon name="stop" size={16} />{s.status === 'invited' ? 'No thanks' : 'Stop'}
              </Button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</SettingsSection>

<ConfirmDialog
  open={!!stopping}
  title="Stop {stopping?.businessName ?? 'this'}’s daily summary?"
  description="You won’t get it on {stopping?.channel === 'whatsapp'
    ? 'WhatsApp'
    : 'email'} any more. To get it again, ask an owner to add you back."
  confirmLabel="Stop summary"
  tone="destructive"
  {busy}
  onConfirm={confirmStop}
  onCancel={() => (stopping = null)}
/>

<SummaryNumberDialog bind:open={numberOpen} subscription={numberFor} onChanged={replace} />
