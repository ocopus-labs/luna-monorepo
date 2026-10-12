<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import {
    isAuthCode,
    postSignInPath,
    safeReturnTo,
    toPresentedAuthError,
    validateEmail,
    validateOtp,
    type PresentedError,
  } from '@ocopus/client-core';
  import { Button, Field, Input, OtpInput } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { goAfterSignIn } from '$lib/auth/after-sign-in';
  import AuthHeading from '$lib/auth/AuthHeading.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import ResendCode from '$lib/auth/ResendCode.svelte';
  import { publicEnv } from '$lib/env';
  import { alertText } from '$lib/forms/alert-text';
  import { withQuery } from '$lib/url';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { afterSignIn, browserStaffAuth } from '$lib/session/staff';

  // PRD 01 AUTH-FR-11: verify with the emailed 6-digit code, then sign in.
  const appName = publicEnv().PUBLIC_APP_NAME;
  const initialEmail = page.url.searchParams.get('email')?.trim() ?? '';

  // Without an email in the URL, ask for it first.
  let step = $state<'email' | 'code'>(validateEmail(initialEmail) ? 'email' : 'code');
  const email = new FormField(initialEmail, validateEmail);
  const code = new FormField('', (v) => validateOtp(v));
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

  function fail(error: unknown): PresentedError {
    const presented = toPresentedAuthError(error);
    failure = presented;
    if (presented.kind === 'rate-limited') countdown.start(presented.retryAfterSeconds ?? 30);
    return presented;
  }

  async function send(): Promise<boolean> {
    failure = null;
    try {
      await browserStaffAuth().sendVerificationOtp({
        email: email.value.trim(),
        type: 'email-verification',
      });
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  }

  // Old emailed links (`?token=`) are completed by the API, which then
  // returns here to the sign-in page.
  $effect(() => {
    const token = page.url.searchParams.get('token');
    if (!token) return;
    const back = new URL(withQuery('/login', { verified: '1' }), window.location.origin);
    window.location.replace(browserStaffAuth().verifyEmailLinkUrl(token, back.toString()));
  });

  async function submitEmail(event: SubmitEvent) {
    event.preventDefault();
    if (!validateFields([email])) return;
    submitting = true;
    if (await send()) step = 'code';
    submitting = false;
  }

  async function verify(event?: SubmitEvent) {
    event?.preventDefault();
    if (submitting || countdown.active) return;
    failure = null;
    if (!validateFields([code])) return;
    submitting = true;
    try {
      const user = await browserStaffAuth().verifyEmailOtp({
        email: email.value.trim(),
        otp: code.value,
      });
      const returnTo = page.url.searchParams.get('returnTo');
      if (user) {
        // Verifying signs the user in: straight on, no second password entry.
        await afterSignIn(user);
        await goAfterSignIn(postSignInPath(user, returnTo));
        return;
      }
      await goto(
        withQuery('/login', {
          verified: '1',
          email: email.value.trim(),
          returnTo: returnTo ? safeReturnTo(returnTo) : null,
        }),
        { replaceState: true },
      );
    } catch (error) {
      const presented = fail(error);
      if (isAuthCode(presented, 'INVALID_OTP', 'OTP_EXPIRED', 'TOO_MANY_ATTEMPTS')) {
        code.reset('');
        code.ref?.focus();
      }
    } finally {
      submitting = false;
    }
  }

  async function resend(): Promise<boolean> {
    const ok = await send();
    if (ok) notice = 'We sent a new code.';
    return ok;
  }
</script>

<svelte:head><title>Verify your email · {appName}</title></svelte:head>

{#if step === 'email'}
  <AuthHeading title="Verify your email" focusKey={step} focusOnMount={stepChanged}>
    Enter the email you signed up with and we'll send you a 6-digit code.
  </AuthHeading>
  {#if failure}<FormAlert message={failure.message} />{/if}
  <form method="post" class="flex flex-col gap-5" onsubmit={submitEmail} novalidate>
    <Field.Root>
      <Field.Label>Email</Field.Label>
      <Input
        required
        type="email"
        name="email"
        autocomplete="email"
        inputmode="email"
        autocapitalize="off"
        spellcheck={false}
        placeholder="you@restaurant.in"
        bind:value={email.value}
        bind:ref={email.ref}
        onblur={email.blur}
      />
      <Field.Error message={email.error} />
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? 'Sending…' : 'Send code'}
    </Button>
  </form>
{:else}
  <AuthHeading title="Check your email" focusKey={step} focusOnMount={stepChanged}>
    Enter the 6-digit code we sent to
    <span class="font-medium break-all text-foreground">{email.value.trim()}</span>. It expires in
    5&nbsp;minutes.
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message}>
      {alertText(failure, countdown.remaining)}
    </FormAlert>
  {:else if notice}
    <FormAlert tone="success" message={notice} />
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={verify} novalidate>
    <Field.Root>
      <Field.Label>Verification code</Field.Label>
      <OtpInput
        bind:value={code.value}
        bind:ref={code.ref}
        autofocus={!stepChanged}
        onComplete={() => verify()}
      />
      <Field.Error message={code.error} />
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? 'Verifying…' : 'Verify email'}
    </Button>
  </form>
  <ResendCode onResend={resend} />
  <Button
    variant="ghost"
    class="-ml-4 self-start"
    onclick={() => {
      step = 'email';
      failure = null;
      notice = null;
      code.reset('');
    }}
  >
    <Icon name="arrow-left" /> Use a different email
  </Button>
{/if}

<p class="text-sm text-muted-foreground">
  Already verified?
  <a href="/login" class="font-medium text-primary underline-offset-4 hover:underline">Sign in</a>
</p>
