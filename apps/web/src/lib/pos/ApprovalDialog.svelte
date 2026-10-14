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
  import { managerPinSchema } from '@ocopus/validation';
  import { browserStaffClient } from '$lib/session/staff';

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
   */
  interface Props {
    open: boolean;
    businessId: string;
    discount: CartDiscount | null;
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
  const options = $derived(
    list.map((a) => ({
      value: a.memberId,
      label: a.name,
      description: a.locked ? 'Locked after wrong PINs. Try another manager or wait.' : undefined,
      disabled: a.locked,
    })),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!discount) return;
    if (!approverId) {
      error = 'Choose who is approving';
      return;
    }
    if (!managerPinSchema.safeParse(pin).success) {
      error = 'Enter the 4–6 digit PIN';
      return;
    }
    busy = true;
    error = null;
    try {
      const approval = await requestApproval(client, businessId, {
        approverMemberId: approverId,
        pin,
        discount: { type: discount.type, value: Number(discount.value) },
      });
      pin = '';
      onApproved(approval);
      onOpenChange(false);
    } catch (failure) {
      pin = '';
      if (failure instanceof ApiError && failure.code === 'MANAGER_PIN_INVALID')
        error = 'Incorrect PIN';
      else if (failure instanceof ApiError && failure.code === 'MANAGER_PIN_LOCKED') {
        error = 'Too many attempts. Try another manager or wait a few minutes.';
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
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Manager approval</Dialog.Title>
      <Dialog.Description>
        {#if discount}
          For {discount.type === 'percentage'
            ? `${Number(discount.value)}%`
            : formatMoney(discount.value, currency)} off this sale. The approval works once, for the next
          two minutes.
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if remote}
      <SegmentedControl
        aria-label="How the manager approves"
        value={mode}
        options={[
          { value: 'pin', label: 'PIN on this till' },
          { value: 'remote', label: 'Ask on a phone' },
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

    {#if remote && mode === 'remote'}
      <RemoteApproval
        {businessId}
        {discount}
        {quoteSubtotal}
        onApproved={(approval) => {
          onApproved(approval);
          onOpenChange(false);
        }}
      />
    {:else if approvers.isError}
      <ErrorState
        level={3}
        title="Couldn't load managers"
        message={toPresentedError(approvers.error).message}
        onRetry={() => approvers.refetch()}
        class="items-start text-left"
      />
    {:else if approvers.isPending}
      <div class="flex flex-col gap-2" aria-busy="true">
        <span class="sr-only">Loading managers…</span>
        <Skeleton class="h-12 w-full" /><Skeleton class="h-12 w-full" />
      </div>
    {:else if list.length === 0}
      <Alert tone="info" role="status" title="No manager has set a PIN">
        A manager can set one in their team profile. Until then, lower the discount or place the
        order without it and a manager applies it from the order page.
      </Alert>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
        <Field.Root required>
          <Field.Label>Approving manager</Field.Label>
          <RadioGroup bind:value={approverId} {options} />
        </Field.Root>
        <Field.Root invalid={!!error} required>
          <Field.Label>PIN</Field.Label>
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
          label="Manager PIN"
          pin
          onKey={(k) => {
            if (k === 'back') pin = pin.slice(0, -1);
            else if (k !== '00' && pin.length < 6) pin += k;
          }}
        />
        <Dialog.Footer>
          <Button type="submit" size="touch" disabled={busy}
            >{busy ? 'Checking…' : 'Approve'}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
