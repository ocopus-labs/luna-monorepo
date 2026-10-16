<script lang="ts">
  import {
    formatMoney,
    offlineTakingsTotal,
    syncIndicator,
    type OutboxReviewRow,
  } from '@ocopus/client-core';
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
        title: 'Kitchen link lost',
        detail:
          'This device works on its own until the hub is back. Kitchen tickets print at the till.',
        tone: 'warning' as const,
      };
    }
    if (hubLink.authority === 'hub') {
      return {
        title: 'Kitchen connected',
        detail: `The internet is down. Orders reach the kitchen through the shop's network.${held > 0 ? ` ${held} from this device will send when the internet is back.` : ''}`,
        tone: 'info' as const,
      };
    }
    if (hubLink.authority === 'draining') {
      return {
        title: 'Catching up',
        detail: `The internet is back. Sending what was kept during the outage (${hubLink.queued} left).`,
        tone: 'info' as const,
      };
    }
    return {
      title: 'Kitchen connected',
      detail: hubLink.client?.address ? `Through the hub at ${hubLink.client.address}.` : null,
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
        toast.error("Couldn't read what this device has waiting", {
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

  const KIND: Record<string, string> = {
    'order.create': 'New order',
    'order.addItems': 'Added items',
    'order.kot': 'Kitchen ticket',
    'order.voidItem': 'Void',
    'order.discount': 'Discount',
    'order.status': 'Order status',
    'kds.itemStatus': 'Kitchen update',
    'payment.record': 'Payment',
    'audit.event': 'Note for the manager',
  };
  function reason(r: OutboxReviewRow): string {
    if (r.status === 'stuck') return "The server couldn't save it yet. It tries again every hour.";
    switch (r.code) {
      case 'OFFLINE_GRANT_EXPIRED':
        return 'Taken after offline billing had ended on this device.';
      case 'ORDER_ITEM_INVALID':
        return 'An item on it is no longer on the menu.';
      case 'OFFLINE_ACTOR_NOT_MEMBER':
        return 'The person who took it was no longer on the team.';
      case 'OFFLINE_ACTION_NOT_ALLOWED':
        return 'It needed a manager.';
      case 'DEPENDENCY_REJECTED':
        return 'The order it belongs to was refused.';
      case 'OFFLINE_TENDER_UNAVAILABLE':
        return 'That payment type isn’t allowed offline.';
      case 'OFFLINE_GRANT_UNKNOWN':
        return 'Taken under an offline permission the server doesn’t know.';
      default:
        if (r.status === 'failed') return 'This device couldn’t send it. Ask support.';
        return r.message || 'The server refused it.';
    }
  }
  function fmt(ms: number | null | undefined): string | null {
    if (!ms) return null;
    try {
      return new Intl.DateTimeFormat('en-IN', {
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
      toast.success('Discarded', { description: 'Recorded for the manager review.' });
      rows = await offlineOutbox.review();
    } catch (e) {
      toast.error("Couldn't discard it", {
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
      <Sheet.Title>Sync</Sheet.Title>
      <Sheet.Description>{view.detail ?? view.label}</Sheet.Description>
    </Sheet.Header>
    {#if !offlineOutbox.runtime}
      <p class="px-5 py-6 text-sm text-muted-foreground">
        This device sends everything as it happens. Offline selling works in the Windows and Android
        apps on a shared till.
      </p>
    {:else}
      <div class="divide-y">
        <section class="flex items-center gap-4 px-5 py-4" aria-label="Waiting to send">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-foreground">
              {pending === 0 ? 'Nothing waiting' : `${pending} waiting to send`}
            </p>
            <p class="text-sm text-muted-foreground">
              {[
                pending > 0 && oldest ? `Oldest from ${oldest}.` : '',
                lastSent ? `Last sent at ${lastSent}.` : 'Nothing sent yet today.',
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
            }}>Send now</Button
          >
        </section>
        {#if hubLine}
          <section class="flex items-start gap-3 px-5 py-4" aria-label="Kitchen hub" data-hub-line>
            <StatusBadge tone={hubLine.tone} label={hubLine.title} />
            {#if hubLine.detail}
              <p class="min-w-0 flex-1 text-sm text-muted-foreground">{hubLine.detail}</p>
            {/if}
          </section>
        {/if}
        {#if takings}
          <section class="px-5 py-4" aria-label="Offline takings" data-offline-takings>
            <p class="text-sm font-medium text-foreground">
              Taken offline on this till: {money(offlineTakingsTotal(takings))}
            </p>
            <p class="text-sm text-muted-foreground tabular-nums">
              Cash {money(takings.cash)} · Card {money(takings.card)} · UPI {money(takings.upi)}
            </p>
          </section>
        {/if}
        <section aria-labelledby="sync-attention" class="px-5 py-4">
          <h3 id="sync-attention" class="text-sm font-medium text-foreground">Needs attention</h3>
          {#if rows.length === 0}
            <p class="mt-1 text-sm text-muted-foreground">Nothing. Everything sent went through.</p>
          {:else}
            {#if !canDiscard}
              <p class="mt-1 text-sm text-muted-foreground">
                A manager can discard these after checking them.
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
                      {KIND[r.kind] ?? r.kind}
                      {#if fmt(r.createdAt)}<span class="font-normal text-muted-foreground"
                          >· {fmt(r.createdAt)}</span
                        >{/if}
                    </p>
                    <p class="text-sm text-muted-foreground">{reason(r)}</p>
                  </div>
                  {#if r.status === 'stuck'}
                    <StatusBadge tone="warning" label="Retrying" />
                  {:else}
                    <Button
                      variant="destructive-ghost"
                      size="touch"
                      aria-label={`Discard ${KIND[r.kind] ?? r.kind}${fmt(r.createdAt) ? ` from ${fmt(r.createdAt)}` : ''}`}
                      disabled={!canDiscard}
                      onclick={() => {
                        confirm = r;
                        confirmOpen = true;
                      }}>Discard</Button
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
  title="Discard this?"
  description="It won't reach the server. If it was a sale that was printed or paid, fix it in Orders after the connection is back. The discard is recorded with your name."
  confirmLabel="Discard"
  tone="destructive"
  {busy}
  onConfirm={discard}
/>
