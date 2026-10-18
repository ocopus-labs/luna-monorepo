<script lang="ts">
  import {
    formatMoney,
    offlineTakingsTotal,
    syncIndicator,
    uiDateLocale,
    type OutboxReviewRow,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { getRoleRank, USER_ROLES } from '@ocopus/domain/browser';
  import { Button, ConfirmDialog, Icon, Sheet, StatusBadge, toast } from '@ocopus/ui';
  import { hubLink } from '$lib/hub/hub.svelte';
  import { offlineOutbox } from './outbox.svelte';
  import { reachability } from './reachability.svelte';
  import { offlineWrite } from './write-gate.svelte';

  /**
   * The sync sheet (OFF-04, offline-write-brief §12.3): what this device
   * still has to send, what the server refused or couldn't save, and the
   * manager's way out (discard, audited). Every staff member sees their own
   * device's queue; discarding is a manager's call, because the command may
   * be a sale that was printed or paid. No money totals for staff: the
   * till's offline takings (OFF-06, §8.3) show only to a MANAGER+ unlocked
   * offline (the role in the signed grant).
   */
  interface Props {
    open: boolean;
    timeZone?: string;
    /** The signed-in person's role (online discards use it). */
    role: string | null;
    onOpenChange: (open: boolean) => void;
  }
  let { open, timeZone, role, onOpenChange }: Props = $props();

  const status = $derived(offlineOutbox.status);
  const view = $derived(
    syncIndicator({
      online: reachability.online,
      status,
      gate: offlineWrite.gate,
      timeZone,
      hub: hubLink.indicator(!reachability.online),
    }),
  );
  /**
   * LAN-02 (§12.2): the outlet hub's state, when this device has one. Held =
   * commands the hub keeps for the internet (still counted as waiting here
   * until the cloud has them).
   */
  const hubLine = $derived.by(() => {
    if (!hubLink.designated) return null;
    const held = status?.held ?? 0;
    if (hubLink.lost) {
      return {
        title: m.offline_sync_hub_lost(),
        detail: m.offline_hub_lost_detail(),
        tone: 'warning' as const,
      };
    }
    if (hubLink.authority === 'hub') {
      return {
        title: m.offline_hub_connected(),
        detail:
          held > 0
            ? `${m.offline_hub_authority_detail()} ${m.offline_hub_held({ count: held })}`
            : m.offline_hub_authority_detail(),
        tone: 'info' as const,
      };
    }
    if (hubLink.authority === 'draining') {
      return {
        title: m.offline_hub_catching_up(),
        detail: m.offline_hub_draining_detail({ count: hubLink.queued }),
        tone: 'info' as const,
      };
    }
    return {
      title: m.offline_hub_connected(),
      detail: hubLink.client?.address
        ? m.offline_hub_through({ address: hubLink.client.address })
        : null,
      tone: 'success' as const,
    };
  });
  let rows = $state.raw<OutboxReviewRow[]>([]);
  $effect(() => {
    void offlineOutbox.version;
    void status?.needsReview;
    void status?.stuck;
    void status?.failed;
    if (!open) return;
    void offlineOutbox
      .review()
      .then((r) => (rows = r))
      .catch((e) =>
        toast.error(m.offline_sync_read_failed(), {
          description: (e as Error)?.message,
        }),
      );
  });

  const MANAGER_RANK = getRoleRank(USER_ROLES.MANAGER);
  const actingRole = $derived(
    reachability.online ? role : offlineWrite.gate?.ok ? offlineWrite.gate.staff.role : null,
  );
  const canDiscard = $derived(!!actingRole && getRoleRank(actingRole) >= MANAGER_RANK);
  // OFF-06: this till's offline takings, MANAGER+ in the grant only.
  const takings = $derived.by(() => {
    const gate = offlineWrite.gate;
    if (!gate?.ok || getRoleRank(gate.staff.role) < MANAGER_RANK) return null;
    // The person using the till now must be a manager too (online, the
    // signed-in role; offline, the unlocked one).
    if (!actingRole || getRoleRank(actingRole) < MANAGER_RANK) return null;
    const t = offlineOutbox.takings;
    return t && t.grantId === gate.grantId && offlineTakingsTotal(t) > 0 ? t : null;
  });
  // The grant's caps are rupees: offline selling is for INR businesses (§6.7).
  const money = (n: number) => formatMoney(n.toFixed(2), 'INR');

  const KIND: Record<string, () => string> = {
    'order.create': m.offline_kind_order_create,
    'order.addItems': m.offline_kind_add_items,
    'order.kot': m.offline_kind_kot,
    'order.voidItem': m.offline_kind_void,
    'order.discount': m.offline_kind_discount,
    'order.status': m.offline_kind_status,
    'kds.itemStatus': m.offline_kind_kds,
    'payment.record': m.offline_kind_payment,
    'audit.event': m.offline_kind_audit,
  };
  const kindLabel = (kind: string) => KIND[kind]?.() ?? kind;
  function reason(r: OutboxReviewRow): string {
    if (r.status === 'stuck') return m.offline_reason_stuck();
    switch (r.code) {
      case 'OFFLINE_GRANT_EXPIRED':
        return m.offline_reason_grant_expired();
      case 'ORDER_ITEM_INVALID':
        return m.offline_reason_item_invalid();
      case 'OFFLINE_ACTOR_NOT_MEMBER':
        return m.offline_reason_not_member();
      case 'OFFLINE_ACTION_NOT_ALLOWED':
        return m.offline_reason_needs_manager();
      case 'DEPENDENCY_REJECTED':
        return m.offline_reason_dependency();
      case 'OFFLINE_TENDER_UNAVAILABLE':
        return m.offline_reason_tender();
      case 'OFFLINE_GRANT_UNKNOWN':
        return m.offline_reason_grant_unknown();
      default:
        if (r.status === 'failed') return m.offline_reason_failed();
        return r.message || m.offline_reason_refused();
    }
  }
  function fmt(ms: number | null | undefined): string | null {
    if (!ms) return null;
    try {
      return new Intl.DateTimeFormat(uiDateLocale(), {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone,
      }).format(ms);
    } catch {
      return null;
    }
  }

  let confirm = $state<OutboxReviewRow | null>(null);
  let confirmOpen = $state(false);
  let busy = $state(false);
  async function discard() {
    const row = confirm;
    if (!row) return;
    busy = true;
    try {
      await offlineOutbox.discard(row.id);
      toast.success(m.offline_discarded(), { description: m.offline_discarded_body() });
      rows = await offlineOutbox.review();
    } catch (e) {
      toast.error(m.offline_discard_failed(), {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      busy = false;
      confirm = null;
      confirmOpen = false;
    }
  }
  const pending = $derived(status?.pending ?? 0);
  const lastSent = $derived(fmt(status?.lastSyncAt));
  const oldest = $derived(fmt(status?.oldestPendingAt));
</script>

<Sheet.Root {open} {onOpenChange}>
  <Sheet.Content side="right" class="w-[min(28rem,100%-1.5rem)] gap-0 p-0" data-sync-sheet>
    <Sheet.Header class="border-b px-5 py-4">
      <Sheet.Title>{m.offline_sync_title()}</Sheet.Title>
      <Sheet.Description>{view.detail ?? view.label}</Sheet.Description>
    </Sheet.Header>
    {#if !offlineOutbox.runtime}
      <p class="px-5 py-6 text-sm text-muted-foreground">
        {m.offline_sync_no_runtime()}
      </p>
    {:else}
      <div class="divide-y">
        <section class="flex items-center gap-4 px-5 py-4" aria-label={m.offline_waiting_to_send()}>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-foreground">
              {pending === 0
                ? m.offline_nothing_waiting()
                : m.offline_n_waiting({ count: pending })}
            </p>
            <p class="text-sm text-muted-foreground">
              {[
                pending > 0 && oldest ? m.offline_oldest_from({ time: oldest }) : '',
                lastSent ? m.offline_last_sent({ time: lastSent }) : m.offline_nothing_sent(),
              ]
                .filter(Boolean)
                .join(' ')}
            </p>
          </div>
          <Button
            variant="outline"
            size="touch"
            disabled={(!reachability.online && !hubLink.hubAuthority) || pending === 0}
            onclick={() => {
              offlineOutbox.runtime?.replayer.retryStuck();
              void offlineOutbox.runtime?.replayer.kick();
            }}>{m.offline_send_now()}</Button
          >
        </section>
        {#if hubLine}
          <section
            class="flex items-start gap-3 px-5 py-4"
            aria-label={m.offline_kitchen_hub()}
            data-hub-line
          >
            <StatusBadge tone={hubLine.tone} label={hubLine.title} />
            {#if hubLine.detail}
              <p class="min-w-0 flex-1 text-sm text-muted-foreground">{hubLine.detail}</p>
            {/if}
          </section>
        {/if}
        {#if takings}
          <section class="px-5 py-4" aria-label={m.offline_takings()} data-offline-takings>
            <p class="text-sm font-medium text-foreground">
              {m.offline_takings_total({ amount: money(offlineTakingsTotal(takings)) })}
            </p>
            <p class="text-sm text-muted-foreground tabular-nums">
              {m.offline_takings_split({
                cash: money(takings.cash),
                card: money(takings.card),
                upi: money(takings.upi),
              })}
            </p>
          </section>
        {/if}
        <section aria-labelledby="sync-attention" class="px-5 py-4">
          <h3 id="sync-attention" class="text-sm font-medium text-foreground">
            {m.offline_needs_attention()}
          </h3>
          {#if rows.length === 0}
            <p class="mt-1 text-sm text-muted-foreground">{m.offline_attention_none()}</p>
          {:else}
            {#if !canDiscard}
              <p class="mt-1 text-sm text-muted-foreground">
                {m.offline_manager_can_discard()}
              </p>
            {/if}
            <ul class="mt-2 divide-y">
              {#each rows as r (r.id)}
                <li class="flex items-start gap-3 py-3" data-review-row={r.status}>
                  <Icon
                    name={r.status === 'stuck' ? 'time' : 'warning'}
                    size={20}
                    class={r.status === 'stuck' ? 'text-warning' : 'text-destructive'}
                  />
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-medium text-foreground">
                      {kindLabel(r.kind)}
                      {#if fmt(r.createdAt)}<span class="font-normal text-muted-foreground"
                          >· {fmt(r.createdAt)}</span
                        >{/if}
                    </p>
                    <p class="text-sm text-muted-foreground">{reason(r)}</p>
                  </div>
                  {#if r.status === 'stuck'}
                    <StatusBadge tone="warning" label={m.offline_retrying()} />
                  {:else}
                    <Button
                      variant="destructive-ghost"
                      size="touch"
                      aria-label={fmt(r.createdAt)
                        ? m.offline_discard_from({
                            what: kindLabel(r.kind),
                            time: fmt(r.createdAt) ?? '',
                          })
                        : m.offline_discard_what({ what: kindLabel(r.kind) })}
                      disabled={!canDiscard}
                      onclick={() => {
                        confirm = r;
                        confirmOpen = true;
                      }}>{m.offline_discard()}</Button
                    >
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>

<ConfirmDialog
  bind:open={confirmOpen}
  onCancel={() => (confirm = null)}
  title={m.offline_discard_title()}
  description={m.offline_discard_body()}
  confirmLabel={m.offline_discard()}
  tone="destructive"
  {busy}
  onConfirm={discard}
/>
