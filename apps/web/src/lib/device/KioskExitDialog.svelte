<script lang="ts">
  import {
    ApiError,
    approveKioskExit,
    fetchApprovers,
    posKeys,
    toPresentedError,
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
    Skeleton,
  } from '@ocopus/ui';
  import { managerPinSchema } from '@ocopus/validation';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Leaving kiosk (NAT-06, native-apps-brief §4.6: PIN-gated, MANAGER+,
   * audited). The manager picks their name and types their till PIN, the
   * same PIN and picker as a discount approval (POS-FR-69), checked by the
   * API with the same five-strike lock. The PIN is masked, never stored and
   * never autofilled; it leaves the device only in this request.
   */
  interface Props {
    open: boolean;
    businessId: string;
    onApproved: (approverName: string) => Promise<void> | void;
    onOpenChange: (open: boolean) => void;
  }

  let { open, businessId, onApproved, onOpenChange }: Props = $props();
  const client = browserStaffClient();

  const approvers = createQuery(() => ({
    queryKey: posKeys.approvers(businessId),
    queryFn: () => fetchApprovers(client, businessId),
    enabled: open,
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
      const { approverName } = await approveKioskExit(client, businessId, {
        approverMemberId: approverId,
        pin,
      });
      pin = '';
      await onApproved(approverName);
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
      <Dialog.Title>Leave kiosk</Dialog.Title>
      <Dialog.Description>
        A manager’s PIN unlocks this device. It stays unlocked until someone locks it again here.
      </Dialog.Description>
    </Dialog.Header>

    {#if approvers.isError}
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
        A manager sets one in their team profile, on their own phone or the web. Then they can let
        this device out here.
      </Alert>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
        <Field.Root required>
          <Field.Label>Manager</Field.Label>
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
          <Button type="submit" size="touch" disabled={busy}>{busy ? 'Checking…' : 'Unlock'}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
