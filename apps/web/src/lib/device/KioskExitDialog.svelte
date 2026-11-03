<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
      description: a.locked ? m.device_kiosk_approver_locked() : undefined,
      disabled: a.locked,
    })),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!approverId) {
      error = m.device_kiosk_choose_approver();
      return;
    }
    if (!managerPinSchema.safeParse(pin).success) {
      error = m.device_kiosk_pin_enter();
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
        error = m.device_kiosk_pin_incorrect();
      else if (failure instanceof ApiError && failure.code === 'MANAGER_PIN_LOCKED') {
        error = m.device_kiosk_pin_locked();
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
      <Dialog.Title>{m.device_kiosk_leave_title()}</Dialog.Title>
      <Dialog.Description>
        {m.device_kiosk_leave_body()}
      </Dialog.Description>
    </Dialog.Header>

    {#if approvers.isError}
      <ErrorState
        level={3}
        title={m.device_kiosk_managers_failed()}
        message={toPresentedError(approvers.error).message}
        onRetry={() => approvers.refetch()}
        class="items-start text-left"
      />
    {:else if approvers.isPending}
      <div class="flex flex-col gap-2" aria-busy="true">
        <span class="sr-only">{m.device_kiosk_managers_loading()}</span>
        <Skeleton class="h-12 w-full" /><Skeleton class="h-12 w-full" />
      </div>
    {:else if list.length === 0}
      <Alert tone="info" role="status" title={m.device_kiosk_no_pin_title()}>
        {m.device_kiosk_no_pin_body()}
      </Alert>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
        <Field.Root required>
          <Field.Label>{m.offline_approval_manager()}</Field.Label>
          <RadioGroup bind:value={approverId} {options} />
        </Field.Root>
        <Field.Root invalid={!!error} required>
          <Field.Label>{m.device_pin_word()}</Field.Label>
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
          label={m.device_kiosk_manager_pin()}
          pin
          onKey={(k) => {
            if (k === 'back') pin = pin.slice(0, -1);
            else if (k !== '00' && pin.length < 6) pin += k;
          }}
        />
        <Dialog.Footer>
          <Button type="submit" size="touch" disabled={busy}
            >{busy ? m.device_checking() : m.device_unlock()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
