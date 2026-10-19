<script lang="ts">
  import {
    addMySummaryNumber,
    resendMySummaryCode,
    toPresentedError,
    verifyMySummaryNumber,
    type AccountSummarySubscription,
  } from '@ocopus/client-core';
  import { DAILY_SUMMARY_NOTICE_TEXT } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Icon, Input, OtpInput, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { untrack } from 'svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { looksLikePhone, withDefaultCountryCode } from '$lib/settings/notifications/present';

  /**
   * Account › Notifications: the member adds their own WhatsApp number for a
   * business's daily summary and confirms it with the code (only from their
   * own session; whoever invited them can't). Opens at the code step for an
   * entry already waiting for one.
   */
  interface Props {
    open: boolean;
    subscription: AccountSummarySubscription | null;
    onChanged: (next: AccountSummarySubscription) => void;
  }

  let { open = $bindable(false), subscription, onChanged }: Props = $props();
  const client = browserStaffClient();

  let step = $state<'number' | 'code'>('number');
  let phone = $state('+91 ');
  let code = $state('');
  let busy = $state(false);
  let resending = $state(false);
  let tried = $state(false);
  let failure = $state<string | null>(null);
  let current = $state<AccountSummarySubscription | null>(null);

  $effect(() => {
    if (!open) return;
    untrack(() => {
      current = subscription;
      step = subscription?.status === 'pending' ? 'code' : 'number';
      phone = '+91 ';
      code = '';
      busy = false;
      tried = false;
      failure = null;
    });
  });

  const phoneError = $derived(
    tried && !looksLikePhone(phone) ? m.account_summary_number_phone_error() : '',
  );

  async function sendCode(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    failure = null;
    if (!current || !looksLikePhone(phone)) return;
    busy = true;
    try {
      current = await addMySummaryNumber(
        client,
        current.recipientId,
        withDefaultCountryCode(phone),
      );
      onChanged(current);
      step = 'code';
      code = '';
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }

  async function verify(value = code) {
    if (!current || busy) return;
    if (!/^\d{6}$/.test(value)) {
      failure = m.account_summary_number_code_error();
      return;
    }
    busy = true;
    failure = null;
    try {
      const done = await verifyMySummaryNumber(client, current.recipientId, value);
      onChanged(done);
      toast.success(m.account_summary_number_done_toast({ business: done.businessName }));
      open = false;
    } catch (error) {
      failure = toPresentedError(error).message;
      code = '';
    } finally {
      busy = false;
    }
  }

  async function resend() {
    if (!current) return;
    resending = true;
    failure = null;
    try {
      current = await resendMySummaryCode(client, current.recipientId);
      toast.success(m.account_summary_number_resent({ address: current.maskedAddress ?? '' }));
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      resending = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" data-testid="summary-number">
    {#if step === 'number'}
      <Dialog.Header>
        <Dialog.Title>{m.account_summary_number_title()}</Dialog.Title>
        <Dialog.Description>
          {m.account_summary_number_lead({ business: current?.businessName ?? '' })}
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-6" novalidate onsubmit={sendCode}>
        <Field.Root invalid={!!phoneError} required>
          <Field.Label>{m.account_summary_number_label()}</Field.Label>
          <Input
            bind:value={phone}
            type="tel"
            inputmode="tel"
            autocomplete="tel"
            class="tabular-nums"
            maxlength={20}
          />
          {#if phoneError}
            <Field.Error message={phoneError} />
          {:else}
            <Field.Description>{m.account_summary_number_hint()}</Field.Description>
          {/if}
        </Field.Root>
        <p class="flex items-start gap-2.5 text-sm text-muted-foreground">
          <Icon name="info" size={20} class="mt-px shrink-0" />
          <span>{DAILY_SUMMARY_NOTICE_TEXT}</span>
        </p>
        {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
          <Button type="submit" loading={busy}>{m.account_summary_number_send()}</Button>
        </Dialog.Footer>
      </form>
    {:else}
      <Dialog.Header>
        <Dialog.Title>{m.account_summary_number_code_title()}</Dialog.Title>
        <Dialog.Description>
          {m.account_summary_number_code_lead({ address: current?.maskedAddress ?? '' })}
        </Dialog.Description>
      </Dialog.Header>
      <form
        class="flex flex-col gap-6"
        novalidate
        onsubmit={(e) => {
          e.preventDefault();
          void verify();
        }}
      >
        <Field.Root invalid={!!failure}>
          <Field.Label>{m.account_summary_number_code_label()}</Field.Label>
          <OtpInput
            bind:value={code}
            autofocus
            onComplete={(v) => void verify(v)}
            disabled={busy}
          />
          {#if failure}
            <Field.Error message={failure} />
          {:else}
            <Field.Description>{m.account_summary_number_code_hint()}</Field.Description>
          {/if}
        </Field.Root>
        <Dialog.Footer>
          <Button variant="ghost" onclick={resend} loading={resending} disabled={busy}>
            {m.account_summary_number_resend()}
          </Button>
          <Button type="submit" loading={busy}>{m.common_confirm()}</Button>

        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
