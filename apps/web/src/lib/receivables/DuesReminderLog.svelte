<script lang="ts">
  import {
    duesReminderKeys,
    fetchDuesReminderLog,
    formatDateTime,
    formatMoney,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Badge, Button, Section, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { channelLabel, statusLabel } from './dues-format';

  /**
   * RX-69: the customer's dues reminder log on their account: when, by which
   * channel, the balance at the time, who sent it (or "Scheduled") and
   * whether the statement link was opened. Ids and amounts only: no contact
   * details are stored with a reminder. Bookkeeping roles only (money).
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    customerId: string;
    /** Late past the schedule's days and not reminded this week. */
    due?: boolean;
  }
  let { client, businessId, customerId, due = false }: Props = $props();

  const q = createQuery(() => ({
    queryKey: duesReminderKeys.log({ businessId, customerId }),
    queryFn: () => fetchDuesReminderLog(client, { businessId, customerId }),
  }));
  const rows = $derived(q.data?.reminders ?? []);
</script>

<Section title={m.finance_dues_log_title()} description={m.finance_dues_log_desc()}>
  {#snippet actions()}
    {#if due}<Badge tone="warning">{m.finance_dues_due_now()}</Badge>{/if}
  {/snippet}
  <div data-dues-log>
    {#if q.isPending}
      <ul class="divide-y border-y" aria-hidden="true">
        {#each [0, 1] as i (i)}
          <li class="flex items-center justify-between gap-4 py-3">
            <Skeleton class="h-4 w-48" /><Skeleton class="h-4 w-20" />
          </li>
        {/each}
      </ul>
    {:else if q.isError}
      <Alert tone="destructive" title={m.finance_dues_log_error()}>
        {#snippet actions()}<Button variant="outline" size="sm" onclick={() => q.refetch()}
            >{m.common_retry()}</Button
          >{/snippet}
      </Alert>
    {:else if !rows.length}
      <p class="text-sm text-muted-foreground">{m.finance_dues_log_empty()}</p>
    {:else}
      <ul class="divide-y border-y">
        {#each rows as r (r.id)}
          {@const st = statusLabel(r.status)}
          <li class="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3">
            <div class="flex min-w-0 flex-col gap-0.5">
              <span class="text-sm font-medium text-foreground tabular-nums"
                >{formatDateTime(r.createdAt)}</span
              >
              <span class="text-xs text-muted-foreground">
                {r.trigger === 'scheduled'
                  ? m.finance_dues_log_scheduled()
                  : m.finance_dues_log_by({ name: r.sentByName ?? m.finance_dues_log_someone() })}
                {#if r.channels.length}
                  · {r.channels.map((c) => channelLabel(c)).join(', ')}{/if}
                {#if r.openedAt}
                  · {m.finance_dues_log_opened({ when: formatDateTime(r.openedAt) })}{/if}
              </span>
            </div>
            <div class="flex flex-col items-end gap-1">
              <span class="text-sm text-foreground tabular-nums"
                >{m.finance_dues_log_owed({ amount: formatMoney(r.balance, r.currency) })}</span
              >
              <Badge tone={st.tone}>{st.label}</Badge>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</Section>
