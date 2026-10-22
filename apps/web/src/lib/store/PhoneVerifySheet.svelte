<script lang="ts">
  import { Alert, Button, Field, Input, OtpInput, Sheet } from '@ocopus/ui';
  import { ApiError, sendCustomerPhoneCode, verifyCustomerPhone } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { guestApiBase } from '$lib/guest-host';
  import { loadCustomer } from './customer.svelte';

  /**
   * "Verify your phone" in place (CX7, plan §4.12): pay on delivery needs a
   * signed-in account whose phone is verified. The guest types their mobile,
   * gets a 6-digit code by SMS, enters it; the number joins their account
   * and checkout re-prices with pay on delivery open. Only offered where
   * SMS is set up (`config.phoneSignIn`).
   */
  interface Props {
    open: boolean;
    /** The checkout's mobile (10 digits), to start from. */
    initialPhone?: string;
    /** After it verified: the 10-digit number, so checkout can use it. */
    onVerified: (phone: string) => void;
  }

  let { open = $bindable(false), initialPhone = '', onVerified }: Props = $props();

  let step = $state<'phone' | 'code'>('phone');
  let phone = $state('');
  let code = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      step = 'phone';
      phone = initialPhone.replace(/\D/g, '').slice(-10);
      code = '';
      error = null;
    }
  });

  const valid = $derived(/^[6-9]\d{9}$/.test(phone));
  const e164 = $derived(`+91${phone}`);

  function failure(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.code === 'PHONE_NUMBER_EXIST') return m.store_phone_on_other_account();
      if (err.code === 'OTP_RATE_LIMITED' || err.status === 429) return m.store_phone_too_many();
      if (err.code === 'CUSTOMER_PHONE_OTP_DISABLED') return m.store_phone_unavailable();
      if (err.code === 'INVALID_OTP' || err.code === 'OTP_EXPIRED' || err.status === 400) return m.store_phone_wrong_code();
    }
    return m.store_phone_failed();
  }

  async function send() {
    if (!valid) {
      error = m.store_phone_enter_mobile();
      return;
    }
    busy = true;
    error = null;
    try {
      await sendCustomerPhoneCode(guestApiBase(), e164);
      step = 'code';
    } catch (err) {
      error = failure(err);
    } finally {
      busy = false;
    }
  }

  async function verify(value = code) {
    if (value.length !== 6) return;
    busy = true;
    error = null;
    try {
      await verifyCustomerPhone(guestApiBase(), e164, value);
      await loadCustomer();
      onVerified(phone);
      open = false;
    } catch (err) {
      error = failure(err);
      code = '';
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content
    side="bottom"
    class="gap-0 rounded-t-[1.75rem] px-5 pt-7 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:inset-x-auto md:bottom-6 md:left-1/2 md:w-[min(28rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-2xl md:border"
  >
    <Sheet.Title class="pr-10 font-heading text-[1.375rem] leading-7 font-semibold">{m.store_phone_title()}</Sheet.Title>
    <Sheet.Description class="mt-1 text-sm text-muted-foreground">
      {step === 'phone' ? m.store_phone_why() : m.store_phone_code_sent({ phone: `+91 ${phone}` })}
    </Sheet.Description>

    <div class="mt-5 flex flex-col gap-4">
      {#if step === 'phone'}
        <Field.Root invalid={!!error && !valid}>
          <Field.Label>{m.store_checkout_mobile()}</Field.Label>
          <div class="flex items-center gap-2">
            <span class="flex h-12 items-center rounded-xl border border-input bg-muted px-3 text-base text-muted-foreground">+91</span>
            <Input
              bind:value={phone}
              type="tel"
              inputmode="tel"
              autocomplete="tel-national"
              maxlength={10}
              class="h-12 flex-1 text-base tabular-nums"
            />
          </div>
          {#if error && !valid}<Field.Error message={error} />{/if}
        </Field.Root>
        {#if error && valid}<Alert tone="destructive">{error}</Alert>{/if}
        <Button size="touch" class="h-14 rounded-full" disabled={busy} onclick={send}>
          {busy ? m.store_phone_sending() : m.store_phone_send_code()}
        </Button>
      {:else}
        <Field.Root invalid={!!error}>
          <Field.Label>{m.store_phone_code_label()}</Field.Label>
          <OtpInput bind:value={code} autofocus disabled={busy} onComplete={(v) => verify(v)} aria-invalid={!!error} />
        </Field.Root>
        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
        <Button size="touch" class="h-14 rounded-full" disabled={busy || code.length !== 6} onclick={() => verify()}>
          {busy ? m.store_phone_verifying() : m.store_phone_verify()}
        </Button>
        <Button variant="ghost" class="rounded-full" disabled={busy} onclick={() => (step = 'phone')}>
          {m.store_phone_change_number()}
        </Button>
      {/if}
    </div>
  </Sheet.Content>
</Sheet.Root>
