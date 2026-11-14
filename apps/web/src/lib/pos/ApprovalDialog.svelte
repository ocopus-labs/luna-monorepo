<script lang="ts">
  import {
    ApiError,
    fetchApprovers,
    formatMoney,
    posKeys,
    requestApproval,
    toPresentedError,
    type Approval,
    type CartDiscount,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Dialog,
    ErrorState,
    Field,
    Input,
    Keypad,
    RadioGroup,
    SegmentedControl,
    Skeleton,
  } from '@ocopus/ui';
  import RemoteApproval from './RemoteApproval.svelte';
  import { noPinMessage, preselectApprover } from './approval-dialog';
  import { managerPinSchema } from '@ocopus/validation';
  import { browserStaffClient } from '$lib/session/staff';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Manager approval on the cashier's till (PRD 03 POS-FR-69..72): the
   * manager picks their name and types their PIN; a correct PIN returns a
   * two-minute, single-use token for this exact discount, which the till
   * uses on the next quote and create only. The PIN is masked, never stored
   * and never autofilled; it leaves the device only in this request.
   *
   * With `remote` (BE-NAT-01, NAT-08) the cashier can instead ask an owner
   * or manager who isn't at the till to approve from their phone; the
   * answer arrives here and yields the same single-use token.
   *
   * With `action` (QA P1-7) the same PIN approves a void after the KOT or a
   * cancel of a sent or paid order instead of a discount: the token is bound
   * to that action on that order (and a void to its line and units). CQ-11:
   * a phone can approve it too (the request is bound the same way), the
   * only approver who can approve is picked already (RE-4), and the copy
   * names what is being approved, not a discount (R-5).
   */
  interface Props {
    open: boolean;
    businessId: string;
    discount: CartDiscount | null;
    /** An order action to approve instead of a discount (QA P1-7). */
    action?: {
      kind: 'void_after_kot' | 'cancel_order';
      orderId: string;
      /** The line a void acts on (required for `void_after_kot`). */
      itemId?: string;
      /** CQ-8: the units of that line the void takes off (omit for all of it). */
      quantity?: number;
      /** What is being approved, in words (shown under the title). */
      summary: string;
    } | null;
    currency: string;
    /** Offer "Ask on a phone" (BE-NAT-01). */
    remote?: boolean;
    /** The cart subtotal from a server quote without the discount (remote only). */
    quoteSubtotal?: () => Promise<number>;
    onApproved: (approval: Approval) => void;
    onOpenChange: (open: boolean) => void;
  }

  let {
    open,
    businessId,
    discount,
    action = null,
    currency,
    remote = false,
    quoteSubtotal = () => Promise.reject(new Error('No cart to price')),
    onApproved,
    onOpenChange,
  }: Props = $props();
  let mode = $state<'pin' | 'remote'>('pin');
  // Each time it opens, the PIN on this till comes first.
  $effect(() => {
    if (!open) mode = 'pin';
  });
  const client = browserStaffClient();

  const approvers = createQuery(() => ({
    queryKey: posKeys.approvers(businessId),
    queryFn: () => fetchApprovers(client, businessId),
    enabled: open && mode === 'pin',
    staleTime: 0,
  }));

  let approverId = $state('');
  let pin = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);

  const list = $derived(approvers.data ?? []);
  const kind = $derived(action?.kind ?? 'discount');
  // A phone can approve a discount or an order action (CQ-11).
  const canRemote = $derived(remote && (!!action || !!discount));
  // RE-4: the only approver who can approve now is chosen already.
  $effect(() => {
    approverId = preselectApprover(list, approverId);
  });
  const options = $derived(
    list.map((a) => ({
      value: a.memberId,
      label: a.name,
      description: a.locked ? m.pos_approval_locked() : undefined,
      disabled: a.locked,
    })),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!discount && !action) return;
    if (!approverId) {
      error = m.pos_approval_choose();
      return;
    }
    if (!managerPinSchema.safeParse(pin).success) {
      error = m.pos_approval_pin_format();
      return;
    }
    busy = true;
    error = null;
    try {
      const approval = await requestApproval(
        client,
        businessId,
        action
          ? {
              approverMemberId: approverId,
              pin,
              action: action.kind,
              orderId: action.orderId,
              ...(action.itemId ? { itemId: action.itemId } : {}),
              ...(action.quantity ? { quantity: action.quantity } : {}),
            }
          : {
              approverMemberId: approverId,
              pin,
              discount: { type: discount!.type, value: Number(discount!.value) },
            },
      );
      pin = '';
      onApproved(approval);
      onOpenChange(false);
    } catch (failure) {
      pin = '';
      if (failure instanceof ApiError && failure.code === 'MANAGER_PIN_INVALID')
        error = m.pos_approval_pin_wrong();
      else if (failure instanceof ApiError && failure.code === 'MANAGER_PIN_LOCKED') {
        error = m.pos_approval_pin_locked();
        void approvers.refetch();
      } else error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(o) => {
    if (!o) {
      pin = '';
      error = null;
    }
    onOpenChange(o);
  }}
>
  <Dialog.Content class="max-w-md" data-private>
    <Dialog.Header>
      <Dialog.Title>{m.pos_approval_title()}</Dialog.Title>
      <Dialog.Description>
        {#if action}
          {action.summary}
        {:else if discount}
          {m.pos_approval_for({
            discount:
              discount.type === 'percentage'
                ? `${Number(discount.value)}%`
                : formatMoney(discount.value, currency),
          })}
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if canRemote}
      <SegmentedControl
        aria-label={m.pos_approval_how()}
        value={mode}
        options={[
          { value: 'pin', label: m.pos_approval_pin_here() },
          { value: 'remote', label: m.pos_approval_ask_phone() },
        ]}
        size="touch"
        block
        onValueChange={(v) => {
          mode = v === 'remote' ? 'remote' : 'pin';
          error = null;
          pin = '';
        }}
      />
    {/if}

    {#if canRemote && mode === 'remote'}
      <RemoteApproval
        {businessId}
        {discount}
        {action}
        {quoteSubtotal}
        onApproved={(approval) => {
          onApproved(approval);
          onOpenChange(false);
        }}
      />
    {:else if approvers.isError}
      <ErrorState
        level={3}
        title={m.pos_approval_load_failed()}
        message={toPresentedError(approvers.error).message}
        onRetry={() => approvers.refetch()}
        class="items-start text-left"
      />
    {:else if approvers.isPending}
      <div class="flex flex-col gap-2" aria-busy="true">
        <span class="sr-only">{m.pos_approval_loading()}</span>
        <Skeleton class="h-12 w-full" /><Skeleton class="h-12 w-full" />
      </div>
    {:else if list.length === 0}
      <Alert tone="info" role="status" title={m.pos_approval_no_pin_title()}>
        {noPinMessage(kind)}
      </Alert>
      {#if canRemote}
        <!-- R-5: no PIN on this till is not a dead end when a phone can approve. -->
        <Button variant="outline" size="touch" onclick={() => (mode = 'remote')}>
          {m.pos_approval_ask_phone()}
        </Button>
      {/if}
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
        <Field.Root required>
          <Field.Label>{m.pos_approval_manager()}</Field.Label>
          <RadioGroup bind:value={approverId} {options} />
        </Field.Root>
        <Field.Root invalid={!!error} required>
          <Field.Label>{m.pos_approval_pin()}</Field.Label>
          <Input
            type="password"
            inputmode="numeric"
            autocomplete="off"
            data-1p-ignore
            data-lpignore="true"
            maxlength={6}
            bind:value={pin}
            oninput={(e) => (pin = e.currentTarget.value.replace(/\D/g, ''))}
            class="h-12 text-lg tracking-[0.4em]"
          />
          {#if error}<Field.Error message={error} />{/if}
        </Field.Root>
        <Keypad
          label={m.pos_approval_keypad()}
          pin
          onKey={(k) => {
            if (k === 'back') pin = pin.slice(0, -1);
            else if (k !== '00' && pin.length < 6) pin += k;
          }}
        />
        <Dialog.Footer>
          <Button type="submit" size="touch" disabled={busy}
            >{busy ? m.common_checking() : m.pos_approval_approve()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
