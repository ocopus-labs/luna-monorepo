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
    tried && !looksLikePhone(phone) ? 'Enter your WhatsApp number with the country code.' : '',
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
      failure = 'Enter the 6 digits from WhatsApp.';
      return;
    }
    busy = true;
    failure = null;
    try {
      const done = await verifyMySummaryNumber(client, current.recipientId, value);
      onChanged(done);
      toast.success(`You’ll get ${done.businessName}’s summary on WhatsApp`);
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
      toast.success(`New code sent to ${current.maskedAddress}`);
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
        <Dialog.Title>Your WhatsApp number</Dialog.Title>
        <Dialog.Description>
          For {current?.businessName}’s daily summary. We send a code to confirm it’s yours.
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-6" novalidate onsubmit={sendCode}>
        <Field.Root invalid={!!phoneError} required>
          <Field.Label>WhatsApp number</Field.Label>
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
            <Field.Description>With the country code. We assume +91 without one.</Field.Description>
          {/if}
        </Field.Root>
        <p class="flex items-start gap-2.5 text-sm text-muted-foreground">
          <Icon name="info" size={20} class="mt-px shrink-0" />
          <span>{DAILY_SUMMARY_NOTICE_TEXT}</span>
        </p>
        {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
          <Button type="submit" loading={busy}>Send code</Button>
        </Dialog.Footer>
      </form>
    {:else}
      <Dialog.Header>
        <Dialog.Title>Enter the code</Dialog.Title>
        <Dialog.Description>
          We sent a 6-digit code on WhatsApp to {current?.maskedAddress}. It works for 10 minutes.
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
          <Field.Label>Code</Field.Label>
          <OtpInput
            bind:value={code}
            autofocus
            onComplete={(v) => void verify(v)}
            disabled={busy}
          />
          {#if failure}
            <Field.Error message={failure} />
          {:else}
            <Field.Description
              >Confirming records your opt-in. Reply STOP any time.</Field.Description
            >
          {/if}
        </Field.Root>
        <Dialog.Footer>
          <Button variant="ghost" onclick={resend} loading={resending} disabled={busy}>
            Resend code
          </Button>
          <Button type="submit" loading={busy}>Confirm</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
