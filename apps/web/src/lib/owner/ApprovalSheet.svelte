<script lang="ts">
  import {
    ApiError,
    approvalWords,
    approveRemoteRequest,
    clockLeft,
    detectRuntime,
    formatMoney,
    formatTime,
    rejectRemoteRequest,
    secondsUntil,
    toPresentedError,
    type PendingApproval,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, Field, Icon, PasswordInput } from '@ocopus/ui';
  import { confirmOnDevice } from '$lib/device/owner-lock.svelte';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { IS_SPA } from '$lib/platform';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * One remote approval request (BE-NAT-01, native-apps-brief §6.3 E8):
   * what the till asks for, who asked, and the time left. Approving needs a
   * fresh re-auth: in the app, the phone's fingerprint, face or screen lock
   * (the request then goes out signed by this phone's key); elsewhere, the
   * account password. Denying needs neither. The till hears the answer at
   * once and the order routes re-check the discount against the order.
   */
  interface Props {
    request: PendingApproval | null;
    businessId: string;
    currency: string;
    timeZone: string;
    onDone: (outcome: 'approved' | 'denied' | 'gone') => void;
    onOpenChange: (open: boolean) => void;
  }

  let { request, businessId, currency, timeZone, onDone, onOpenChange }: Props = $props();
  const client = browserStaffClient();

  let busy = $state<'approve' | 'deny' | null>(null);
  let error = $state<string | null>(null);
  let gone = $state<string | null>(null);
  /** The phone's own biometric prompt is there: the Android app on a personal phone. */
  const devicePrompt = IS_SPA && detectRuntime() === 'capacitor-android' && !deviceProfile.shared;
  /** Shown when the device prompt isn't there (web) or the server asks for it. */
  let askPassword = $state(!devicePrompt);
  let password = $state('');
  let passwordError = $state<string | null>(null);
  let passwordRef = $state<HTMLInputElement | null>(null);
  // When the password turns out to be needed (the server asked), go to it.
  $effect(() => {
    if (askPassword && devicePrompt) passwordRef?.focus();
  });

  let now = $state(Date.now());
  $effect(() => {
    if (!request) return;
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  $effect(() => {
    // A new request starts clean.
    void request?.id;
    busy = null;
    error = null;
    gone = null;
    askPassword = !devicePrompt;
    password = '';
    passwordError = null;
  });

  const left = $derived(request ? secondsUntil(request.expiresAt, now) : 0);
  const expired = $derived(!!request && left === 0);
  const money = (v: number) => formatMoney(v, request?.order?.currency ?? currency);
  // CQ-11: a discount, or a void after the KOT or a cancel of a sent order.
  const what = $derived(request ? approvalWords(request, money) : '');
  const isDiscount = $derived(request?.action === 'discount');
  const amount = $derived(
    request?.discount?.type === 'percentage' && request.discount.amount !== null
      ? money(request.discount.amount)
      : null,
  );
  const subtotalWords = $derived(
    request && request.subtotal !== null
      ? request.subtotalSource === 'order'
        ? m.dash_approval_subtotal_order({
            number: request.order?.orderNumber.split('-').at(-1) ?? '',
            amount: money(request.subtotal),
          })
        : m.dash_approval_subtotal_new({ amount: money(request.subtotal) })
      : m.dash_approval_new_sale(),
  );

  function closedMessage(failure: unknown): string | null {
    if (!(failure instanceof ApiError)) return null;
    if (failure.code === 'MANAGER_APPROVAL_REQUEST_CLOSED') {
      const status = (failure.details as { status?: string } | undefined)?.status;
      return status === 'expired'
        ? m.dash_approval_closed_expired()
        : status === 'cancelled'
          ? m.dash_approval_closed_cancelled()
          : m.dash_approval_closed_answered();
    }
    if (failure.code === 'MANAGER_APPROVAL_REQUEST_NOT_FOUND') return m.dash_approval_not_found();
    if (failure.code === 'MANAGER_APPROVAL_ORDER_CLOSED') return m.dash_approval_order_closed();
    return null;
  }

  async function approve(event?: SubmitEvent) {
    event?.preventDefault();
    if (!request || busy) return;
    error = null;
    passwordError = null;
    let method: 'device' | 'password' = 'password';
    if (!askPassword) {
      const ok = await confirmOnDevice(
        m.dash_approval_device_prompt({
          what,
          name: request.requestedBy.name ?? m.dash_approval_the_till(),
        }),
      );
      if (ok === false) return; // Cancelled the prompt: nothing sent.
      if (ok === null) {
        askPassword = true;
        return;
      }
      method = 'device';
    } else if (!password) {
      passwordError = m.dash_approval_enter_password();
      return;
    }
    busy = 'approve';
    try {
      await approveRemoteRequest(client, businessId, request.id, {
        method,
        ...(method === 'password' ? { password } : {}),
      });
      password = '';
      onDone('approved');
    } catch (failure) {
      const closed = closedMessage(failure);
      if (closed) gone = closed;
      else if (failure instanceof ApiError && failure.code === 'REAUTH_FAILED') {
        passwordError = m.dash_approval_wrong_password();
      } else if (failure instanceof ApiError && failure.code === 'REAUTH_REQUIRED') {
        askPassword = true;
        error = m.dash_approval_confirm_password();
      } else error = toPresentedError(failure).message;
    } finally {
      busy = null;
    }
  }

  async function deny() {
    if (!request || busy) return;
    busy = 'deny';
    error = null;
    try {
      await rejectRemoteRequest(client, businessId, request.id);
      onDone('denied');
    } catch (failure) {
      const closed = closedMessage(failure);
      if (closed) gone = closed;
      else error = toPresentedError(failure).message;
    } finally {
      busy = null;
    }
  }
</script>

<Dialog.Root
  open={!!request}
  onOpenChange={(o) => {
    if (!o) password = '';
    onOpenChange(o);
  }}
>
  <Dialog.Content class="max-w-lg gap-6">
    {#if request}
      <Dialog.Header class="gap-1 pr-10 text-left">
        <Dialog.Title class="text-lg"
          >{isDiscount ? m.dash_approval_title() : m.dash_approval_title_action()}</Dialog.Title
        >
        <Dialog.Description>
          {m.dash_approval_asked_at({
            name: request.requestedBy.name ?? m.dash_a_cashier(),
            time: formatTime(request.createdAt, { timeZone }),
          })}
        </Dialog.Description>
      </Dialog.Header>

      <div class="flex flex-col gap-1" data-approval-what>
        <p class="text-[2rem] leading-10 font-semibold tracking-[-0.03em] tabular-nums">
          {what}
        </p>
        <p class="text-sm text-muted-foreground">
          {#if !isDiscount}
            {m.dash_approval_action_summary({
              number: request.order?.orderNumber.split('-').at(-1) ?? '',
            })}
          {:else if amount}
            {m.dash_approval_summary_amount({ subtotal: subtotalWords, amount })}
          {:else}
            {m.dash_approval_summary({ subtotal: subtotalWords })}
          {/if}
        </p>
      </div>

      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 border-y py-3 text-sm">
        <dt class="text-muted-foreground">{m.dash_approval_time_left()}</dt>
        <dd
          class="text-right font-medium tabular-nums {expired ? 'text-destructive' : ''}"
          aria-live="off"
        >
          {expired ? m.dash_approval_expired() : clockLeft(left)}
        </dd>
      </dl>

      {#if gone}
        <Alert tone="info" role="status" title={m.dash_approval_nothing_to_do()}>{gone}</Alert>
        <Button variant="outline" size="touch" onclick={() => onDone('gone')}
          >{m.common_close()}</Button
        >
      {:else if request.own}
        <Alert tone="info" role="status" title={m.dash_approval_own_title()}>
          {m.dash_approval_own_body()}
        </Alert>
      {:else if expired}
        <Alert tone="warning" role="status" title={m.dash_approval_expired_title()}>
          {m.dash_approval_expired_body()}
        </Alert>
        <Button variant="outline" size="touch" onclick={() => onDone('gone')}
          >{m.common_close()}</Button
        >
      {:else}
        <form class="flex flex-col gap-4" onsubmit={approve} novalidate>
          {#if askPassword}
            <Field.Root invalid={!!passwordError} required>
              <Field.Label>{m.dash_approval_your_password()}</Field.Label>
              <PasswordInput
                bind:ref={passwordRef}
                bind:value={password}
                autocomplete="current-password"
              />
              <Field.Description>{m.dash_approval_password_hint()}</Field.Description>
              {#if passwordError}<Field.Error message={passwordError} />{/if}
            </Field.Root>
          {/if}
          {#if error}
            <Alert tone="destructive" role="alert">{error}</Alert>
          {/if}
          <div class="grid grid-cols-2 gap-3">
            <Button
              type="button"
              variant="outline"
              size="touch"
              loading={busy === 'deny'}
              disabled={!!busy}
              onclick={deny}
            >
              {m.dash_approval_deny()}
            </Button>
            <Button type="submit" size="touch" loading={busy === 'approve'} disabled={!!busy}>
              {#if !askPassword}<Icon name="lock" size={20} />{/if}
              {m.dash_approval_approve()}
            </Button>
          </div>
          <p class="text-[0.8125rem] leading-5 text-muted-foreground">
            {askPassword ? m.dash_approval_footer_password() : m.dash_approval_footer_device()}
          </p>
        </form>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
