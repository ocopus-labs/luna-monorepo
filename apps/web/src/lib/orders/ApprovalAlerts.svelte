<script lang="ts">
  import {
    batchAffectsApprovals,
    browserStorage,
    invalidateLive,
    ordersKeys,
    readFlag,
    writeFlag,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { POLL_INTERVALS } from '@ocopus/domain/browser';
  import { toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { useAlertSounds } from '$lib/kds/surface.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { onPushMessage } from '$lib/pwa/push-bridge';
  import { untrack } from 'svelte';
  import {
    countAlert,
    startApprovalReminder,
    type AlertContext,
    type ApprovalAlert,
  } from './approval-alerts';
  import { approvals } from './approvals.svelte';
  import { useOrdersLive } from './live.svelte';
  import { countsQuery } from './workspace';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Approval alerts for managers, wherever they are in the app (ORD-FR-49;
   * decision 2026-10-07; CQ-12): on load, if orders already wait, a chime and
   * a toast with how many; then one per new order waiting, and a reminder
   * every 60 s while any order waits. The device mute covers the chimes. The
   * toast with View appears unless the manager is already on the Approval tab.
   * The count is the server's (`GET …/orders/counts`, one key shared with
   * the Approval tab and the Overview tile), for the Orders nav badge. Holds
   * the orders room, which the pages share (ref-counted), and refetches the
   * count only for events that can move it (perf-plan §2.3).
   */
  interface Props {
    businessId: string;
    tenant: string;
  }
  let { businessId, tenant }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const storage = browserStorage();
  approvals.muted = readFlag(storage, 'approvalMuted');
  const sounds = useAlertSounds(() => approvals.muted);

  const live = useOrdersLive(
    () => businessId,
    (batch) => {
      if (!batchAffectsApprovals(batch, approvals.count)) return;
      void invalidateLive(
        queryClient,
        { queryKey: ordersKeys.counts(businessId), exact: true },
        batch.since,
      );
    },
  );
  const count = createQuery(() => ({
    ...countsQuery(client, businessId),
    refetchInterval: () => live.poll(POLL_INTERVALS.approvalCount),
  }));
  const onApprovalPage = $derived(page.url.pathname.endsWith('/orders/pending-approval'));

  // CQ-12: the first count this page load knows is announced too (a page
  // opened with orders already waiting used to say nothing), then each rise,
  // then a reminder every 60 s while any wait. Rules: `approval-alerts.ts`.
  const ctx = (): AlertContext => ({ muted: approvals.muted, onApprovalPage });
  let lastToast: number | null = null;
  function announce(alert: ApprovalAlert) {
    if (alert.chime) sounds.engine.play('approval');
    if (!alert.toast) return;
    const t = alert.toast;
    // A reminder replaces the last toast instead of stacking.
    if (lastToast !== null) toast.dismiss(lastToast);
    lastToast = toast.warning(
      t.kind === 'waiting'
        ? t.count === 1
          ? m.orders_alert_waiting_one()
          : m.orders_alert_waiting_many({ count: t.count })
        : t.added === 1
          ? m.orders_alert_new_one()
          : m.orders_alert_new_many({ count: t.added }),
      {
        description: m.orders_alert_body(),
        action: {
          label: m.common_view(),
          onClick: () => void goto(`${tenant}/orders/pending-approval`),
        },
        duration: 10_000,
      },
    );
  }

  let previous: number | null = null;
  $effect(() => {
    const total = count.data?.pendingApproval ?? null;
    approvals.count = total;
    if (total === null) return;
    announce(countAlert(previous, total, untrack(ctx)));
    previous = total;
  });

  // Reminder while anything waits (chime per the device mute, and the toast).
  $effect(() => startApprovalReminder(() => ({ count: approvals.count, ctx: ctx() }), announce));

  // A push for this business while the page is focused (pwa-brief §6.6):
  // the worker showed it silently and hands it here. Refreshing the count
  // toasts and chimes once per new order, so a push that arrives after the
  // socket already did (the usual case) changes nothing; seen ids skip even
  // the refetch.
  // Not reactive state: only read inside the listener.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const seenPushes = new Set<string>();
  $effect(() =>
    onPushMessage((message) => {
      if (message.businessId !== businessId) return;
      if (message.event !== 'qr_waiting' && message.event !== 'manager_approval') return;
      if (message.orderId) {
        if (seenPushes.has(message.orderId)) return;
        seenPushes.add(message.orderId);
      }
      void invalidateLive(queryClient, { queryKey: ordersKeys.counts(businessId), exact: true });
    }),
  );

  // The installed app's icon badge follows the waiting count (§6.6), where
  // the platform has one; the worker sets it when a push arrives closed.
  $effect(() => {
    const total = approvals.count;
    const nav = navigator as Navigator & {
      setAppBadge?: (n: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (total === null || !nav.setAppBadge) return;
    void (total > 0 ? nav.setAppBadge(total) : nav.clearAppBadge?.())?.catch(() => undefined);
  });

  $effect(() => {
    approvals.sound = sounds.state;
  });
  approvals.unlock = () => sounds.unlock();
  approvals.toggleMute = () => {
    approvals.muted = !approvals.muted;
    writeFlag(storage, 'approvalMuted', approvals.muted);
  };
  $effect(() => () => {
    approvals.count = null;
  });
</script>
