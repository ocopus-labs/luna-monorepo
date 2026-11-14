<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Icon } from '@ocopus/ui';
  import {
    isAuthCode,
    normaliseBackupCode,
    postSignInPath,
    safeReturnTo,
    toPresentedAuthError,
    validateEmail,
    validateOtp,
    type PresentedError,
    type StaffUser,
  } from '@ocopus/client-core';
  import { Button, Checkbox, Field, Input, OtpInput, PasswordInput } from '@ocopus/ui';
  import { page } from '$app/state';
  import { goAfterSignIn } from '$lib/auth/after-sign-in';
  import AuthHeading from '$lib/auth/AuthHeading.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import OrDivider from '$lib/auth/OrDivider.svelte';
  import ResendCode from '$lib/auth/ResendCode.svelte';
  import { canPairHere } from '$lib/device/pairing';
  import { readShared } from '$lib/device/profile.svelte';
  import { APP_MODE_LABELS } from '@ocopus/domain/browser';
  import { publicEnv } from '$lib/env';
  import PricingLink from '$lib/auth/PricingLink.svelte';
  import { APP_HOME, IS_SPA } from '$lib/platform';
  import PwaHead from '$lib/pwa/PwaHead.svelte';
  import { alertText } from '$lib/forms/alert-text';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { afterSignIn, browserStaffAuth } from '$lib/session/staff';
  import { usesBearer } from '$lib/session/transport';
  import {
    NativeSignInError,
    googleSignInAvailable,
    signInWithGoogleNative,
    usesNativeGoogle,
  } from '$lib/auth/native-google';
  import GoogleIcon from '$lib/shell/GoogleIcon.svelte';
  import LanguagePicker from '$lib/i18n/LanguagePicker.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  const { PUBLIC_APP_NAME: appName, PUBLIC_SUPPORT_EMAIL: support } = publicEnv();
  const params = $derived(page.url.searchParams);
  const returnTo = $derived(safeReturnTo(params.get('returnTo'), APP_HOME));
  // The app (NAT-04): a shared device says what it is; any device can pair.
  const shared = IS_SPA ? readShared() : null;
  const offerPairing = canPairHere();

  type Step = 'password' | 'totp' | 'backup' | 'verify';
  let step = $state<Step>('password');

  const email = new FormField(page.url.searchParams.get('email') ?? '', validateEmail);
  const password = new FormField('', (v) => (v ? null : m.auth_password_required()));
  const code = new FormField('', (v) => validateOtp(v));
  const backup = new FormField('', (v) =>
    normaliseBackupCode(v).length >= 8 ? null : m.auth_backup_code_required(),
  );
  let rememberMe = $state(true);
  let trustDevice = $state(false);
  // The apps (bearer session): Google goes through the system browser
  // (TAURI-07), and "trust this device" isn't offered, because the device
  // key already identifies the install and the web's trust cookie can't
  // reach the app.
  const bearer = usesBearer();
  const offerGoogle = googleSignInAvailable();
  const nativeGoogle = usesNativeGoogle();
  let nativeGoogleError = $state<string | null>(null);
  let submitting = $state(false);
  let googleLoading = $state(false);
  let failure = $state<PresentedError | null>(null);
  let banned = $state<string | null>(null);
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

  const blocked = $derived(submitting || googleLoading || countdown.active);
  const googleError = $derived.by(() => {
    if (nativeGoogleError) return nativeGoogleError;
    const err = params.get('error');
    if (!err) return null;
    return err === 'access_denied' ? m.auth_google_cancelled() : m.auth_google_failed();
  });
  const pageNotice = $derived.by(() => {
    if (params.get('verified') === '1') return m.auth_login_notice_verified();
    if (params.get('reset') === '1') return m.auth_login_notice_reset();
    if (params.get('reason') === 'session-expired') return m.auth_login_notice_expired();
    return null;
  });

  function fail(error: unknown): PresentedError {
    const presented = toPresentedAuthError(error);
    failure = presented;
    if (presented.kind === 'rate-limited') countdown.start(presented.retryAfterSeconds ?? 30);
    return presented;
  }

  async function finish(user: StaffUser) {
    await afterSignIn(user);
    await goAfterSignIn(postSignInPath(user, returnTo));
  }

  async function signIn(event: SubmitEvent) {
    event.preventDefault();
    if (blocked) return;
    failure = null;
    banned = null;
    if (!validateFields([email, password])) return;
    submitting = true;
    try {
      const result = await browserStaffAuth().signInEmail({
        email: email.value.trim(),
        password: password.value,
        rememberMe,
      });
      if (result.kind === 'two-factor') {
        step = 'totp';
        notice = null;
      } else {
        await finish(result.user);
        return;
      }
    } catch (error) {
      const presented = fail(error);
      if (isAuthCode(presented, 'EMAIL_NOT_VERIFIED')) {
        failure = null;
        await startVerification();
      } else if (isAuthCode(presented, 'BANNED_USER')) {
        failure = null;
        banned = presented.message;
      } else if (isAuthCode(presented, 'INVALID_EMAIL_OR_PASSWORD')) {
        password.reset('');
        password.ref?.focus();
      }
    } finally {
      submitting = false;
    }
  }

  async function startVerification() {
    step = 'verify';
    code.reset('');
    try {
      await browserStaffAuth().sendVerificationOtp({
        email: email.value.trim(),
        type: 'email-verification',
      });
    } catch (error) {
      fail(error);
    }
  }

  async function resendVerification(): Promise<boolean> {
    failure = null;
    try {
      await browserStaffAuth().sendVerificationOtp({
        email: email.value.trim(),
        type: 'email-verification',
      });
      notice = m.auth_code_resent();
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  }

  async function verifyEmail(event?: SubmitEvent) {
    event?.preventDefault();
    if (blocked) return;
    failure = null;
    if (!validateFields([code])) return;
    submitting = true;
    try {
      const user = await browserStaffAuth().verifyEmailOtp({
        email: email.value.trim(),
        otp: code.value,
      });
      if (user) {
        await finish(user);
        return;
      }
      step = 'password';
      notice = m.auth_login_verified_reenter();
      password.reset('');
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

  async function verifySecondFactor(event?: SubmitEvent) {
    event?.preventDefault();
    if (blocked) return;
    failure = null;
    const field = step === 'totp' ? code : backup;
    if (!validateFields([field])) return;
    submitting = true;
    try {
      const auth = browserStaffAuth();
      const { user } =
        step === 'totp'
          ? await auth.verifyTotp({ code: code.value, trustDevice })
          : await auth.verifyBackupCode({ code: normaliseBackupCode(backup.value), trustDevice });
      await finish(user);
      return;
    } catch (error) {
      const presented = fail(error);
      if (isAuthCode(presented, 'INVALID_TWO_FACTOR_COOKIE', 'TWO_FACTOR_NOT_ENABLED')) {
        backToPassword();
        failure = presented;
      } else {
        field.reset('');
        field.ref?.focus();
      }
    } finally {
      submitting = false;
    }
  }

  function backToPassword() {
    step = 'password';
    code.reset('');
    backup.reset('');
    failure = null;
    notice = null;
  }

  async function signInWithGoogle() {
    if (blocked) return;
    googleLoading = true;
    failure = null;
    nativeGoogleError = null;
    if (nativeGoogle) {
      try {
        const user = await signInWithGoogleNative();
        await finish(user);
        return;
      } catch (error) {
        if (error instanceof NativeSignInError) {
          nativeGoogleError =
            error.reason === 'cancelled' ? m.auth_google_cancelled() : m.auth_google_failed();
        } else {
          fail(error);
        }
      } finally {
        googleLoading = false;
      }
      return;
    }
    try {
      // AUTH-FR-04: absolute, same-origin URLs only.
      const callbackURL = new URL(returnTo, window.location.origin).toString();
      const errorCallbackURL = new URL('/login', window.location.origin).toString();
      const { url } = await browserStaffAuth().signInSocial({
        provider: 'google',
        callbackURL,
        errorCallbackURL,
      });
      window.location.assign(url);
    } catch (error) {
      fail(error);
      googleLoading = false;
    }
  }

  const titles: Record<Step, () => string> = {
    password: m.auth_sign_in,
    totp: m.auth_totp_title,
    backup: m.auth_backup_title,
    verify: m.auth_verify_title,
  };
  const signupHref = $derived(
    params.get('returnTo') ? `/register?returnTo=${encodeURIComponent(returnTo)}` : '/register',
  );
</script>

<svelte:head><title>{m.auth_page_title({ page: titles[step](), app: appName })}</title></svelte:head
>
<!-- The installed app opened signed out lands here; it stays installable (pwa-brief §4.2). -->
<PwaHead />

{#if step === 'password'}
  {#if shared}
    <p
      class="-mb-2 flex items-center gap-2 text-sm text-muted-foreground"
      data-testid="shared-device"
    >
      <Icon name={shared.mode === 'captain' ? 'device-phone' : 'device-tablet'} size={16} />
      <span class="min-w-0 truncate"
        >{shared.name} · {APP_MODE_LABELS[shared.mode]} · {shared.business.name}</span
      >
    </p>
  {/if}
  <AuthHeading
    title={m.auth_login_title({ app: appName })}
    focusKey={step}
    focusOnMount={stepChanged}
  >
    {#if shared}
      {m.auth_login_lead_shared({ business: shared.business.name })}
    {:else if offerGoogle}
      {m.auth_login_lead_google()}
    {:else}
      {m.auth_login_lead()}
    {/if}
  </AuthHeading>
  <LanguagePicker variant="sign-in" />

  {#if banned}
    <FormAlert title={m.auth_banned_title()}>
      {banned}
      {#if support}
        <RichText text={m.auth_banned_support({ email: slot('email') })}>
          {#snippet part()}<a href="mailto:{support}">{support}</a>{/snippet}
        </RichText>
      {/if}
    </FormAlert>
  {:else if failure}
    <FormAlert message={failure.message}>
      {alertText(failure, countdown.remaining)}
    </FormAlert>
  {:else if googleError}
    <FormAlert message={googleError} />
  {:else if notice || pageNotice}
    <FormAlert
      tone={!notice && params.get('reason') === 'session-expired' ? 'info' : 'success'}
      message={notice ?? pageNotice}
    />
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={signIn} novalidate>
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
    <Field.Root>
      <div class="flex items-center justify-between gap-3">
        <Field.Label>{m.auth_password()}</Field.Label>
        <a
          href="/forgot-password{email.value
            ? `?email=${encodeURIComponent(email.value.trim())}`
            : ''}"
          class="-my-3 inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          {m.auth_forgot_link()}
        </a>
      </div>
      <PasswordInput
        required
        name="password"
        autocomplete="current-password"
        bind:value={password.value}
        bind:ref={password.ref}
        onblur={password.blur}
      />
      <Field.Error message={password.error} />
    </Field.Root>
    <Field.Root orientation="horizontal">
      <Checkbox bind:checked={rememberMe} name="rememberMe" />
      <Field.Label class="font-normal">{m.auth_remember()}</Field.Label>
      <Field.Description class="basis-full pl-8 text-xs">
        {m.auth_remember_hint()}
      </Field.Description>
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active || googleLoading}>
      {submitting ? m.auth_signing_in() : m.auth_sign_in()}
    </Button>
  </form>

  {#if offerGoogle}
    <OrDivider />

    <Button
      variant="outline"
      block
      loading={googleLoading}
      disabled={blocked}
      onclick={signInWithGoogle}
    >
      {#if !googleLoading}<GoogleIcon />{/if}
      {m.auth_google()}
    </Button>
  {/if}

  <p class="text-sm text-muted-foreground">
    {m.auth_new_here()}
    <a href={signupHref} class="font-medium text-primary underline-offset-4 hover:underline">
      {m.auth_create_account_link()}
    </a>
  </p>
  <PricingLink />
  {#if offerPairing && !shared}
    <p class="-mt-3 text-sm text-muted-foreground">
      {m.auth_pair_prompt()}
      <a href="/pair" class="font-medium text-primary underline-offset-4 hover:underline">
        {m.auth_pair_link()}
      </a>
    </p>
  {/if}
{:else if step === 'verify'}
  <AuthHeading title={m.auth_verify_title()} focusKey={step} focusOnMount={stepChanged}>
    <RichText text={m.auth_code_sent_to({ email: slot('email') })}>
      {#snippet part()}<span class="font-medium text-foreground">{email.value.trim()}</span
        >{/snippet}
    </RichText>
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message} />
  {:else if notice}
    <FormAlert tone="success" message={notice} />
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={verifyEmail} novalidate>
    <Field.Root>
      <Field.Label>{m.auth_verification_code()}</Field.Label>
      <OtpInput
        bind:value={code.value}
        bind:ref={code.ref}
        autofocus={!stepChanged}
        onComplete={() => verifyEmail()}
      />
      <Field.Error message={code.error} />
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? m.auth_verifying() : m.auth_verify_email()}
    </Button>
  </form>
  <ResendCode onResend={resendVerification} />
  <Button variant="ghost" class="self-start" onclick={backToPassword}>
    <Icon name="arrow-left" />
    {m.auth_different_email()}
  </Button>
{:else}
  <AuthHeading title={titles[step]()} focusKey={step} focusOnMount={stepChanged}>
    {#if step === 'totp'}
      {m.auth_totp_lead()}
    {:else}
      {m.auth_backup_lead()}
    {/if}
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message}>
      {alertText(failure, countdown.remaining)}
      {#if step === 'backup' && isAuthCode(failure, 'INVALID_BACKUP_CODE') && support}
        <RichText text={m.auth_backup_none_left({ email: slot('email') })}>
          {#snippet part()}<a href="mailto:{support}">{support}</a>{/snippet}
        </RichText>
      {/if}
    </FormAlert>
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={verifySecondFactor} novalidate>
    {#if step === 'totp'}
      <Field.Root>
        <Field.Label>{m.auth_totp_code()}</Field.Label>
        <OtpInput
          bind:value={code.value}
          bind:ref={code.ref}
          autofocus={!stepChanged}
          onComplete={() => verifySecondFactor()}
        />
        <Field.Error message={code.error} />
      </Field.Root>
    {:else}
      <Field.Root>
        <Field.Label>{m.auth_backup_code()}</Field.Label>
        <Input
          name="backup-code"
          autocomplete="one-time-code"
          autocapitalize="off"
          spellcheck={false}
          class="font-mono tracking-wide"
          placeholder="abcde-12345"
          bind:value={backup.value}
          bind:ref={backup.ref}
          onblur={backup.blur}
        />
        <Field.Error message={backup.error} />
      </Field.Root>
    {/if}
    {#if !bearer}
      <Field.Root orientation="horizontal">
        <Checkbox bind:checked={trustDevice} name="trustDevice" />
        <Field.Label class="font-normal">{m.auth_trust_device()}</Field.Label>
      </Field.Root>
    {/if}
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? m.auth_checking() : m.auth_verify()}
    </Button>
  </form>

  <div class="flex flex-col items-start gap-1">
    <Button
      variant="link"
      class="px-0"
      onclick={() => {
        step = step === 'totp' ? 'backup' : 'totp';
        failure = null;
        code.reset('');
        backup.reset('');
      }}
    >
      {step === 'totp' ? m.auth_use_backup() : m.auth_use_totp()}
    </Button>
    <Button variant="ghost" class="-ml-4" onclick={backToPassword}>
      <Icon name="arrow-left" />
      {m.auth_back_to_sign_in()}
    </Button>
  </div>
{/if}
