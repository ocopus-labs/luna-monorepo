<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Icon } from '@ocopus/ui';
  import {
    isAuthCode,
    toPresentedAuthError,
    validateEmail,
    validateOtp,
    validatePassword,
    validatePasswordConfirm,
    type PresentedError,
  } from '@ocopus/client-core';
  import { Button, Field, Input, OtpInput, PasswordInput } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import AuthHeading from '$lib/auth/AuthHeading.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import ResendCode from '$lib/auth/ResendCode.svelte';
  import { publicEnv } from '$lib/env';
  import { alertText } from '$lib/forms/alert-text';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { browserStaffAuth } from '$lib/session/staff';

  // PRD 01 AUTH-FR-12: one page, two steps. Step 1 never says whether an
  // account exists (G5): every outcome except 429 and network errors shows
  // the same confirmation.
  const appName = publicEnv().PUBLIC_APP_NAME;
  const legacyLink = page.url.searchParams.get('notice') === 'link-retired';

  let step = $state<'request' | 'reset'>('request');
  const email = new FormField(page.url.searchParams.get('email') ?? '', validateEmail);
  const code = new FormField('', (v) => validateOtp(v));
  const password = new FormField('', validatePassword);
  const confirm = new FormField('', (v) => validatePasswordConfirm(password.value, v));
  let submitting = $state(false);
  let failure = $state<PresentedError | null>(null);
  let notice = $state<string | null>(null);
  const countdown = new RetryCountdown();
  // After the first step change, each new step heading takes focus (PRD 01 §8).
  let stepChanged = $state(false);
  let firstStep = true;
  $effect(() => {
    void step;
    if (firstStep) firstStep = false;
    else stepChanged = true;
  });
  $effect(() => () => countdown.stop());

  /** True when the step may advance (anything but rate limits and network errors). */
  async function requestCode(): Promise<boolean> {
    failure = null;
    try {
      await browserStaffAuth().requestPasswordReset({ email: email.value.trim() });
      return true;
    } catch (error) {
      const presented = toPresentedAuthError(error);
      if (presented.kind === 'rate-limited') {
        failure = presented;
        countdown.start(presented.retryAfterSeconds ?? 30);
        return false;
      }
      if (presented.kind === 'network' || presented.kind === 'server') {
        failure = presented;
        return false;
      }
      return true;
    }
  }

  async function submitRequest(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || countdown.active) return;
    if (!validateFields([email])) return;
    submitting = true;
    if (await requestCode()) {
      step = 'reset';
      notice = null;
    }
    submitting = false;
  }

  async function submitReset(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || countdown.active) return;
    failure = null;
    if (!validateFields([code, password, confirm])) return;
    submitting = true;
    try {
      await browserStaffAuth().resetPassword({
        email: email.value.trim(),
        otp: code.value,
        password: password.value,
      });
      await goto(`/login?reset=1&email=${encodeURIComponent(email.value.trim())}`, {
        replaceState: true,
      });
    } catch (error) {
      const presented = toPresentedAuthError(error);
      if (isAuthCode(presented, 'PASSWORD_TOO_SHORT', 'PASSWORD_TOO_LONG')) {
        password.setServerError(presented.message);
        password.ref?.focus();
      } else if (isAuthCode(presented, 'INVALID_OTP', 'OTP_EXPIRED', 'TOO_MANY_ATTEMPTS')) {
        failure = presented;
        code.reset('');
        code.ref?.focus();
      } else {
        failure = presented;
        if (presented.kind === 'rate-limited') countdown.start(presented.retryAfterSeconds ?? 30);
      }
    } finally {
      submitting = false;
    }
  }

  async function resend(): Promise<boolean> {
    const ok = await requestCode();
    if (ok) notice = m.auth_forgot_resent();
    return ok;
  }
</script>

<svelte:head
  ><title>{m.auth_page_title({ page: m.auth_forgot_title(), app: appName })}</title></svelte:head
>

{#if step === 'request'}
  <AuthHeading title={m.auth_forgot_title()} focusKey={step} focusOnMount={stepChanged}>
    {m.auth_forgot_lead()}
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message}>
      {alertText(failure, countdown.remaining)}
    </FormAlert>
  {:else if legacyLink}
    <FormAlert tone="info" message={m.auth_forgot_legacy_link()} />
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={submitRequest} novalidate>
    <Field.Root>
      <Field.Label>{m.auth_email()}</Field.Label>
      <Input
        required
        type="email"
        name="email"
        autocomplete="username"
        inputmode="email"
        autocapitalize="off"
        spellcheck={false}
        placeholder="you@yourbusiness.in"
        bind:value={email.value}
        bind:ref={email.ref}
        onblur={email.blur}
      />
      <Field.Error message={email.error} />
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? m.auth_sending() : m.auth_send_code()}
    </Button>
  </form>
{:else}
  <AuthHeading title={m.auth_reset_title()} focusKey={step} focusOnMount={stepChanged}>
    <RichText text={m.auth_reset_lead({ email: slot('email') })}>
      {#snippet part()}<span class="font-medium break-all text-foreground"
          >{email.value.trim()}</span
        >{/snippet}
    </RichText>
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message}>
      {alertText(failure, countdown.remaining)}
    </FormAlert>
  {:else if notice}
    <FormAlert tone="success" message={notice} />
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={submitReset} novalidate>
    <Field.Root required>
      <Field.Label>{m.auth_code()}</Field.Label>
      <OtpInput bind:value={code.value} bind:ref={code.ref} autofocus={!stepChanged} />
      <Field.Error message={code.error} />
    </Field.Root>
    <Field.Root required>
      <Field.Label>{m.auth_new_password()}</Field.Label>
      <PasswordInput
        name="new-password"
        autocomplete="new-password"
        bind:value={password.value}
        bind:ref={password.ref}
        onblur={password.blur}
      />
      {#if password.error}
        <Field.Error message={password.error} />
      {:else}
        <Field.Description>{m.auth_password_hint()}</Field.Description>
      {/if}
    </Field.Root>
    <Field.Root required>
      <Field.Label>{m.auth_confirm_new_password()}</Field.Label>
      <PasswordInput
        name="confirm-password"
        autocomplete="new-password"
        bind:value={confirm.value}
        bind:ref={confirm.ref}
        onblur={confirm.blur}
      />
      <Field.Error message={confirm.error} />
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? m.auth_updating() : m.auth_update_password()}
    </Button>
  </form>
  <ResendCode onResend={resend} />
  <Button
    variant="ghost"
    class="-ml-4 self-start"
    onclick={() => {
      step = 'request';
      failure = null;
      code.reset('');
    }}
  >
    <Icon name="arrow-left" />
    {m.auth_different_email()}
  </Button>
{/if}

<p class="text-sm text-muted-foreground">
  <a
    href="/login"
    class="inline-flex min-h-11 items-center gap-1.5 font-medium text-primary underline-offset-4 hover:underline"
  >
    <Icon name="arrow-left" class="size-4" />
    {m.auth_back_to_sign_in()}
  </a>
</p>
