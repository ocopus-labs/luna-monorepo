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
    SettingsGroup,
    Skeleton,
    StatusBadge,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { clockLabel } from '$lib/settings/notifications/present';
  import { browserStaffClient } from '$lib/session/staff';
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
    if (s.status === 'stopped')
      return { tone: 'neutral' as const, label: m.account_summaries_status_stopped() };
    if (s.status === 'invited')
      return { tone: 'info' as const, label: m.account_summaries_status_add_number() };
    if (s.status === 'pending')
      return { tone: 'warning' as const, label: m.account_summaries_status_waiting_code() };
    if (!s.summaryEnabled)
      return { tone: 'neutral' as const, label: m.account_summaries_status_off_business() };
    return { tone: 'success' as const, label: m.account_summaries_status_active() };
  }

  async function confirmStop() {
    if (!stopping) return;
    busy = true;
    try {
      const next = await stopMySummarySubscription(client, stopping.recipientId);
      queryClient.setQueryData<AccountSummarySubscription[]>(dailySummaryKeys.mine(), (rows) =>
        rows?.map((r) => (r.recipientId === next.recipientId ? next : r)),
      );
      toast.success(m.account_summaries_stopped_toast({ business: next.businessName }));
      stopping = null;
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      busy = false;
    }
  }
</script>

<SettingsGroup
  id="daily-summaries"
  title={m.account_summaries_title()}
  description={m.account_summaries_description()}
>
  <div class="flex min-w-0 flex-col gap-5">
    {#if mine.isError}
      <ErrorState
        level={3}
        title={m.account_summaries_load_failed()}
        message={toPresentedError(mine.error).message}
        onRetry={() => mine.refetch()}
        retrying={mine.isFetching}
      />
    {:else if !mine.data}
      <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label={m.common_loading()}>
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
        {m.account_summaries_none()}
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
                  {s.channel === 'whatsapp'
                    ? m.account_summaries_channel_whatsapp()
                    : m.account_summaries_channel_email()}
                  {#if s.maskedAddress}· {s.maskedAddress}{:else}· {m.account_summaries_add_to_start()}{/if}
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
                  <Icon name="phone" size={16} />{m.account_summaries_add_number()}
                </Button>
              {:else if s.channel === 'whatsapp' && s.status === 'pending'}
                <Button size="sm" onclick={() => openNumber(s)}
                  >{m.account_summaries_enter_code()}</Button
                >
              {/if}
              {#if s.status !== 'stopped'}
                <Button variant="outline" size="sm" onclick={() => (stopping = s)}>
                  <Icon name="stop" size={16} />{s.status === 'invited'
                    ? m.account_summaries_no_thanks()
                    : m.account_summaries_stop()}
                </Button>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</SettingsGroup>

<ConfirmDialog
  open={!!stopping}
  title={stopping?.businessName
    ? m.account_summaries_stop_title({ business: stopping.businessName })
    : m.account_summaries_stop_title_this()}
  description={stopping?.channel === 'whatsapp'
    ? m.account_summaries_stop_body_whatsapp()
    : m.account_summaries_stop_body_email()}
  confirmLabel={m.account_summaries_stop_confirm()}
  tone="destructive"
  {busy}
  onConfirm={confirmStop}
  onCancel={() => (stopping = null)}
/>

<SummaryNumberDialog bind:open={numberOpen} subscription={numberFor} onChanged={replace} />
