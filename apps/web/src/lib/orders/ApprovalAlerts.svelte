<script lang="ts">
  import {
    browserStorage,
    fetchOrders,
    ordersKeys,
    readFlag,
    writeFlag,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { APPROVAL_REMINDER_MS, POLL_INTERVALS } from '@ocopus/domain/browser';
  import { toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { useAlertSounds } from '$lib/kds/surface.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { approvals } from './approvals.svelte';
  import { useOrdersLive } from './live.svelte';

  /**
   * Approval alerts for managers, wherever they are in the app (ORD-FR-49;
   * decision 2026-10-07): one chime per new order waiting, then a reminder
   * every 60 s while any order waits; the device mute covers both. A toast
   * with View appears unless the manager is already on the Approval tab.
   * The count is the server's `total`, for the Orders nav badge. Holds the
   * orders room, which the pages share (ref-counted).
   */
  interface Props {
    businessId: string;
    timezone: string;
    tenant: string;
  }
  let { businessId, timezone, tenant }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const storage = browserStorage();
  approvals.muted = readFlag(storage, 'approvalMuted');
  const sounds = useAlertSounds(() => approvals.muted);

  const live = useOrdersLive(
    () => businessId,
    () => void queryClient.invalidateQueries({ queryKey: ordersKeys.approvalCount(businessId) }),
  );
  const count = createQuery(() => ({
    queryKey: ordersKeys.approvalCount(businessId),
    queryFn: () =>
      fetchOrders(
        client,
        businessId,
        { status: 'pending_approval', limit: 1, offset: 0 },
        timezone,
      ),
    refetchInterval: () => live.poll(POLL_INTERVALS.approvalCount),
    refetchOnWindowFocus: true,
  }));
  const onApprovalPage = $derived(page.url.pathname.endsWith('/orders/pending-approval'));

  let previous: number | null = null;
  $effect(() => {
    const total = count.data?.total ?? null;
    approvals.count = total;
    if (total === null) return;
    if (previous !== null && total > previous) {
      const newest = count.data?.orders[0]?.id;
      sounds.engine.play('approval', newest ? `approval:${newest}` : undefined);
      if (!onApprovalPage) {
        toast.warning(
          total - previous === 1
            ? 'New order waiting for approval'
            : `${total - previous} new orders waiting`,
          {
            description: 'QR and online orders reach the kitchen once a manager accepts them.',
            action: {
              label: 'View',
              onClick: () => void goto(`${tenant}/orders/pending-approval`),
            },
            duration: 10_000,
          },
        );
      }
    }
    previous = total;
  });

  // Reminder while anything waits.
  $effect(() => {
    const id = setInterval(() => {
      if ((approvals.count ?? 0) > 0) sounds.engine.play('approval');
    }, APPROVAL_REMINDER_MS);
    return () => clearInterval(id);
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
