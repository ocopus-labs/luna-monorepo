<script lang="ts">
  import {
    fetchDrawerSession,
    financeKeys,
    formatDateTime,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, ErrorState, LedgerTable, Sheet, Skeleton } from '@ocopus/ui';
  import Movements from './Movements.svelte';
  import { countLines, ledgerRows } from './drawer';
  import { differenceView, money } from './format';
  import type { FinancePage } from './access';
  import { m } from '@ocopus/i18n/messages';

  /** One past session (finance-brief §5.2, MANAGER+): its ledger, count, movements, note, who and when. */
  interface Props {
    page: FinancePage;
    client: PolicyClient;
    sessionId: string | null;
    onClose: () => void;
  }
  let { page: p, client, sessionId, onClose }: Props = $props();

  const session = createQuery(() => ({
    queryKey: financeKeys.drawerSession(p.businessId, sessionId ?? ''),
    queryFn: () => fetchDrawerSession(client, p.businessId, sessionId!),
    enabled: !!sessionId,
  }));
  const s = $derived(session.data);
  const diff = $derived(s ? differenceView(s.difference, s.currency) : null);
</script>

<Sheet.Root
  open={!!sessionId}
  onOpenChange={(o) => {
    if (!o) onClose();
  }}
>
  <Sheet.Content side="right" class="flex w-[min(32rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    {#if session.isPending}
      <div class="flex flex-col gap-4 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">{m.finance_session_loading()}</Sheet.Title>
        <Skeleton class="h-7 w-48" />
        {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-5 w-full" />{/each}
      </div>
    {:else if session.isError || !s}
      <div class="p-6">
        <Sheet.Title class="sr-only">{m.finance_session_title()}</Sheet.Title>
        <ErrorState
          title={m.finance_session_error()}
          message={session.error?.message ?? ''}
          onRetry={() => session.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else}
      <header class="flex flex-col gap-2 border-b px-6 pt-6 pb-5">
        <Sheet.Title class="text-[1.25rem] leading-7 font-semibold tracking-tight">
          {formatDateTime(s.openedAt, { timeZone: p.timezone })}
        </Sheet.Title>
        <Sheet.Description class="text-[0.8125rem] text-muted-foreground">
          {s.closedAt
            ? m.finance_session_opened_closed({
                opened: s.openedBy?.name ?? m.finance_someone(),
                at: formatDateTime(s.closedAt, { timeZone: p.timezone }),
                closed: s.closedBy?.name ?? m.finance_someone(),
              })
            : m.finance_session_opened_open({ opened: s.openedBy?.name ?? m.finance_someone() })}
        </Sheet.Description>
        {#if diff && s.status === 'closed' && s.difference !== null}<Badge
            tone={diff.tone}
            class="self-start">{diff.label}</Badge
          >{/if}
      </header>
      <div class="min-h-0 flex-1 space-y-7 overflow-y-auto px-6 py-5">
        {#if s.totals && s.expectedAmount !== null}
          <LedgerTable
            caption={m.finance_reconciliation()}
            rows={ledgerRows(s.totals, s.currency)}
            total={{
              label: m.finance_expected_in_drawer(),
              amount: money(s.expectedAmount, s.currency),
            }}
          />
          {#if s.status === 'closed' && (s.totals.lateCashTotal ?? 0) > 0}
            <!-- OFF-06 (brief §8.3): offline cash that synced after the close; the expected amount and difference include it. -->
            <p class="text-sm text-muted-foreground" data-late-cash>
              {m.finance_late_cash({
                amount: money(s.totals.lateCashTotal, s.currency),
                count: s.totals.lateCashCount,
              })}
            </p>
          {/if}
        {/if}
        {#if s.status === 'closed'}
          <dl class="divide-y border-y text-[0.9375rem] tabular-nums">
            <div class="flex justify-between py-3">
              <dt class="text-muted-foreground">{m.finance_counted()}</dt>
              <dd class="text-foreground">
                {s.actualAmount === null ? '—' : money(s.actualAmount, s.currency)}
              </dd>
            </div>
            <div class="flex justify-between py-3">
              <dt class="text-muted-foreground">{m.finance_difference()}</dt>
              <dd class="font-medium text-foreground">{diff?.label}</dd>
            </div>
            {#if s.varianceOwner && s.closedBy && s.varianceOwner.id !== s.closedBy.id}
              <!-- QA P2-7: a manager closed it; the difference is the opener's shift. -->
              <div class="flex justify-between py-3" data-variance-owner>
                <dt class="text-muted-foreground">{m.finance_variance_owner()}</dt>
                <dd class="text-foreground">{s.varianceOwner.name ?? m.finance_someone()}</dd>
              </div>
            {/if}
          </dl>
        {/if}
        {#if countLines(s.denominations, s.currency).length > 0}
          <section aria-labelledby="count-h">
            <h3 id="count-h" class="pb-2 text-[0.8125rem] font-medium text-muted-foreground">
              {m.finance_notes_coins()}
            </h3>
            <ul class="divide-y border-y text-[0.875rem] tabular-nums">
              {#each countLines(s.denominations, s.currency) as l (l.key)}
                <li class="flex justify-between py-2">
                  <span class="text-foreground">{l.label} × {l.count}</span><span
                    class="text-muted-foreground">{l.amount}</span
                  >
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        {#if s.notes}
          <section aria-labelledby="note-h">
            <h3 id="note-h" class="pb-1 text-[0.8125rem] font-medium text-muted-foreground">
              {m.finance_close_note()}
            </h3>
            <p class="text-[0.9375rem] text-foreground">{s.notes}</p>
          </section>
        {/if}
        <section aria-labelledby="mov-h">
          <h3 id="mov-h" class="pb-2 text-[0.8125rem] font-medium text-muted-foreground">
            {m.finance_movements_caption()}
          </h3>
          <Movements
            movements={s.movements}
            currency={s.currency}
            timezone={p.timezone}
            tenant={p.tenant}
          />
        </section>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
