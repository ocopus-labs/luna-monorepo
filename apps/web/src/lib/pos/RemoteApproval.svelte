<script lang="ts">
  import {
    ApiError,
    cancelRemoteApproval,
    claimRemoteApproval,
    clockLeft,
    createRemoteApproval,
    fetchRemoteApproval,
    ordersSocketManager,
    ownerKeys,
    secondsUntil,
    tillNextStep,
    toPresentedError,
    type Approval,
    type CartDiscount,
  } from '@ocopus/client-core';
  import { createQuery, useRoom } from '@ocopus/client-core/svelte';
  import { REMOTE_APPROVAL_SOCKET_EVENT } from '@ocopus/domain/browser';
  import { Alert, Button, Icon, Spinner } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { m } from '@ocopus/i18n/messages';
  import { remoteDeniedMessage } from './approval-dialog';

  /**
   * Ask an owner or manager to approve from their phone (BE-NAT-01, NAT-08),
   * the alternative to their PIN on this till. The till sends the exact
   * discount (never an amount); the approver gets a push (no amounts on it)
   * and answers on Owner home. The business room says when the answer is
   * in (a 4-second poll covers a dropped socket); on approval the till
   * claims the same single-use, two-minute token the PIN gives, and the next
   * quote and create use it. Closing the dialog while waiting withdraws the
   * request.
   */
  interface Props {
    businessId: string;
    discount: CartDiscount | null;
    /**
     * CQ-11: an order action to ask for instead of a discount, bound like
     * the PIN path's (action, order, and a void's line and units).
     */
    action?: {
      kind: 'void_after_kot' | 'cancel_order';
      orderId: string;
      itemId?: string;
      quantity?: number;
    } | null;
    /**
     * The cart's subtotal from a fresh server quote without the discount.
     * The approver sees what the discount takes off it, and the token never
     * allows more (so the cart can't grow after the approval).
     */
    quoteSubtotal: () => Promise<number>;
    onApproved: (approval: Approval) => void;
  }

  let { businessId, discount, action = null, quoteSubtotal, onApproved }: Props = $props();
  const client = browserStaffClient();

  type Phase =
    | { kind: 'idle' }
    | { kind: 'sending' }
    | { kind: 'waiting'; id: string; expiresAt: string }
    | { kind: 'claiming'; id: string }
    | { kind: 'denied'; by: string | null }
    | { kind: 'expired' }
    | { kind: 'error'; message: string };
  let phase = $state<Phase>({ kind: 'idle' });
  const waitingId = $derived(
    phase.kind === 'waiting' || phase.kind === 'claiming' ? phase.id : null,
  );

  let now = $state(Date.now());
  $effect(() => {
    if (phase.kind !== 'waiting') return;
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  const left = $derived(phase.kind === 'waiting' ? secondsUntil(phase.expiresAt, now) : 0);
  $effect(() => {
    if (phase.kind === 'waiting' && left === 0) void settle('expired');
  });

  async function settle(status: string, by: string | null = null) {
    if (phase.kind !== 'waiting') return;
    const id = phase.id;
    const next = tillNextStep(status);
    if (next === 'wait') return;
    if (next === 'claim') {
      phase = { kind: 'claiming', id };
      try {
        const approval = await claimRemoteApproval(client, businessId, id);
        phase = { kind: 'idle' };
        onApproved({
          token: approval.token,
          expiresAt: approval.expiresAt,
          approverName: approval.approverName,
        });
      } catch (failure) {
        const status =
          failure instanceof ApiError
            ? (failure.details as { status?: string } | undefined)?.status
            : null;
        phase =
          status === 'expired'
            ? { kind: 'expired' }
            : { kind: 'error', message: toPresentedError(failure).message };
      }
      return;
    }
    if (next === 'denied') phase = { kind: 'denied', by };
    else if (next === 'expired') phase = { kind: 'expired' };
    else phase = { kind: 'idle' };
  }

  // Live: the business room says this request changed (id and status only).
  const room = useRoom(
    () => (browser && waitingId ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => (waitingId ? { kind: 'business', id: businessId } : null),
    () => ({
      [REMOTE_APPROVAL_SOCKET_EVENT]: (payload: unknown) => {
        const p = payload as { requestId?: string; status?: string } | null;
        if (p?.requestId && p.requestId === waitingId && p.status) void poll.refetch();
      },
    }),
  );
  // The poll answers with who decided, and covers a socket that dropped.
  const poll = createQuery(() => ({
    queryKey: ownerKeys.request(businessId, waitingId ?? ''),
    queryFn: () => fetchRemoteApproval(client, businessId, waitingId!),
    enabled: browser && phase.kind === 'waiting',
    refetchInterval: room.state.live ? 8_000 : 4_000,
    staleTime: 0,
  }));
  $effect(() => {
    const d = poll.data;
    if (d && phase.kind === 'waiting' && d.id === phase.id) {
      void settle(d.claimed ? 'claimed' : d.status, d.decidedByName);
    }
  });

  /** What the request asks for: the order action, else the discount on the quoted cart. */
  async function requestBody() {
    if (action) {
      return {
        action: action.kind,
        orderId: action.orderId,
        ...(action.itemId ? { itemId: action.itemId } : {}),
        ...(action.quantity ? { quantity: action.quantity } : {}),
      };
    }
    const subtotal = await quoteSubtotal();
    return { discount: { type: discount!.type, value: Number(discount!.value) }, subtotal };
  }

  async function send() {
    if (!discount && !action) return;
    phase = { kind: 'sending' };
    try {
      const r = await createRemoteApproval(client, businessId, await requestBody());
      now = Date.now();
      phase = { kind: 'waiting', id: r.id, expiresAt: r.expiresAt };
    } catch (failure) {
      phase = { kind: 'error', message: toPresentedError(failure).message };
    }
  }

  async function withdraw() {
    if (phase.kind !== 'waiting') return;
    const id = phase.id;
    phase = { kind: 'idle' };
    await cancelRemoteApproval(client, businessId, id).catch(() => undefined);
  }

  // Leaving (the dialog closes or the mode switches) withdraws a waiting request.
  $effect(() => () => {
    if (phase.kind === 'waiting') {
      void cancelRemoteApproval(client, businessId, phase.id).catch(() => undefined);
    }
  });
</script>

<div class="flex flex-col gap-5" data-remote-approval={phase.kind}>
  {#if phase.kind === 'idle' || phase.kind === 'sending'}
    <p class="text-sm leading-6 text-pretty text-muted-foreground">
      {action ? m.pos_remote_explainer_action() : m.pos_remote_explainer()}
    </p>
    <Button size="touch" loading={phase.kind === 'sending'} onclick={send}>
      <Icon name="bell" size={20} />{m.pos_remote_send()}
    </Button>
  {:else if phase.kind === 'waiting' || phase.kind === 'claiming'}
    <div class="flex items-center gap-4 border-y py-4" role="status" aria-live="polite">
      <Spinner class="size-6 shrink-0 text-muted-foreground" />
      <div class="flex min-w-0 flex-1 flex-col">
        <p class="text-[0.9375rem] font-medium">
          {phase.kind === 'claiming' ? m.pos_remote_applying() : m.pos_remote_waiting()}
        </p>
        {#if phase.kind === 'waiting'}
          <p class="text-sm text-muted-foreground tabular-nums">
            {m.pos_remote_left({ time: clockLeft(left) })}
          </p>
        {/if}
      </div>
    </div>
    {#if phase.kind === 'waiting'}
      <Button variant="outline" size="touch" onclick={withdraw}>{m.pos_remote_cancel()}</Button>
    {/if}
  {:else if phase.kind === 'denied'}
    <Alert tone="warning" role="alert" title={m.pos_remote_denied_title()}>
      {remoteDeniedMessage(action?.kind ?? 'discount', phase.by)}
    </Alert>
    <Button variant="outline" size="touch" onclick={() => (phase = { kind: 'idle' })}>
      {m.pos_remote_ask_again()}
    </Button>
  {:else if phase.kind === 'expired'}
    <Alert tone="warning" role="alert" title={m.pos_remote_expired_title()}>
      {m.pos_remote_expired()}
    </Alert>
    <Button variant="outline" size="touch" onclick={send}>{m.pos_remote_ask_again()}</Button>
  {:else}
    <Alert tone="destructive" role="alert" title={m.pos_remote_send_failed()}>{phase.message}</Alert
    >
    <Button variant="outline" size="touch" onclick={() => (phase = { kind: 'idle' })}
      >{m.common_try_again()}</Button
    >
  {/if}
</div>
