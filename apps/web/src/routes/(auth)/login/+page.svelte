<script lang="ts">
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

  const { PUBLIC_APP_NAME: appName, PUBLIC_SUPPORT_EMAIL: support } = publicEnv();
  const params = $derived(page.url.searchParams);
  const returnTo = $derived(safeReturnTo(params.get('returnTo'), APP_HOME));
  // The app (NAT-04): a shared device says what it is; any device can pair.
  const shared = IS_SPA ? readShared() : null;
  const offerPairing = canPairHere();

  type Step = 'password' | 'totp' | 'backup' | 'verify';
  let step = $state<Step>('password');

  const email = new FormField(page.url.searchParams.get('email') ?? '', validateEmail);
  const password = new FormField('', (v) => (v ? null : 'Enter your password.'));
  const code = new FormField('', (v) => validateOtp(v));
  const backup = new FormField('', (v) =>
    normaliseBackupCode(v).length >= 8 ? null : 'Enter one of your backup codes, like abcde-12345.',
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
    return err === 'access_denied'
      ? 'Google sign-in was cancelled. Try again, or use your email and password.'
      : "Google sign-in didn't finish. Try again, or use your email and password.";
  });
  const pageNotice = $derived.by(() => {
    if (params.get('verified') === '1') return 'Email verified. Sign in to continue.';
    if (params.get('reset') === '1') return 'Password updated. Sign in with your new password.';
    if (params.get('reason') === 'session-expired')
      return 'Your session expired. Sign in again to continue.';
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
      notice = 'We sent a new code.';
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
      notice = 'Email verified. Enter your password again to sign in.';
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
            error.reason === 'cancelled'
              ? 'Google sign-in was cancelled. Try again, or use your email and password.'
              : "Google sign-in didn't finish. Try again, or use your email and password.";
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

  const titles: Record<Step, string> = {
    password: 'Sign in',
    totp: 'Two-step verification',
    backup: 'Use a backup code',
    verify: 'Verify your email',
  };
  const signupHref = $derived(
    params.get('returnTo') ? `/register?returnTo=${encodeURIComponent(returnTo)}` : '/register',
  );
</script>

<svelte:head><title>{titles[step]} · {appName}</title></svelte:head>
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
  <AuthHeading title="Sign in to {appName}" focusKey={step} focusOnMount={stepChanged}>
    {#if shared}
      Sign in with your own account. This device opens {shared.business.name}.
    {:else if offerGoogle}
      Use the email you registered with, or continue with Google.
    {:else}
      Use the email you registered with.
    {/if}
  </AuthHeading>

  {#if banned}
    <FormAlert title="This account is suspended">
      {banned}
      {#if support}
        Write to <a href="mailto:{support}">{support}</a> if you think this is a mistake.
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
      <Field.Label>Email</Field.Label>
      <Input
        required
        type="email"
        name="email"
        autocomplete="username"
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
    <Field.Root>
      <div class="flex items-center justify-between gap-3">
        <Field.Label>Password</Field.Label>
        <a
          href="/forgot-password{email.value
            ? `?email=${encodeURIComponent(email.value.trim())}`
            : ''}"
          class="-my-3 inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Forgot password?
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
      <Field.Label class="font-normal">Keep me signed in</Field.Label>
      <Field.Description class="basis-full pl-8 text-xs">
        Untick on shared devices such as POS terminals and tablets.
      </Field.Description>
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active || googleLoading}>
      {submitting ? 'Signing in…' : 'Sign in'}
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
      {#if !googleLoading}<GoogleIcon />{/if} Continue with Google
    </Button>
  {/if}

  <p class="text-sm text-muted-foreground">
    New here?
    <a href={signupHref} class="font-medium text-primary underline-offset-4 hover:underline">
      Create an account
    </a>
  </p>
  {#if offerPairing && !shared}
    <p class="-mt-3 text-sm text-muted-foreground">
      A till, kitchen screen or waiter phone?
      <a href="/pair" class="font-medium text-primary underline-offset-4 hover:underline">
        Pair with a code
      </a>
    </p>
  {/if}
{:else if step === 'verify'}
  <AuthHeading title="Verify your email" focusKey={step} focusOnMount={stepChanged}>
    We sent a 6-digit code to <span class="font-medium text-foreground">{email.value.trim()}</span>.
    It expires in 5&nbsp;minutes.
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message} />
  {:else if notice}
    <FormAlert tone="success" message={notice} />
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={verifyEmail} novalidate>
    <Field.Root>
      <Field.Label>Verification code</Field.Label>
      <OtpInput
        bind:value={code.value}
        bind:ref={code.ref}
        autofocus={!stepChanged}
        onComplete={() => verifyEmail()}
      />
      <Field.Error message={code.error} />
    </Field.Root>
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? 'Verifying…' : 'Verify email'}
    </Button>
  </form>
  <ResendCode onResend={resendVerification} />
  <Button variant="ghost" class="self-start" onclick={backToPassword}>
    <Icon name="arrow-left" /> Use a different email
  </Button>
{:else}
  <AuthHeading title={titles[step]} focusKey={step} focusOnMount={stepChanged}>
    {#if step === 'totp'}
      Enter the 6-digit code from your authenticator app.
    {:else}
      Enter one of the backup codes you saved when you turned on two-step verification. Each code
      works once.
    {/if}
  </AuthHeading>

  {#if failure}
    <FormAlert message={failure.message}>
      {alertText(failure, countdown.remaining)}
      {#if step === 'backup' && isAuthCode(failure, 'INVALID_BACKUP_CODE') && support}
        No codes left? Write to <a href="mailto:{support}">{support}</a> to reset two-step verification.
      {/if}
    </FormAlert>
  {/if}

  <form method="post" class="flex flex-col gap-5" onsubmit={verifySecondFactor} novalidate>
    {#if step === 'totp'}
      <Field.Root>
        <Field.Label>Authentication code</Field.Label>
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
        <Field.Label>Backup code</Field.Label>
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
        <Field.Label class="font-normal">Trust this device for 30 days</Field.Label>
      </Field.Root>
    {/if}
    <Button type="submit" block loading={submitting} disabled={countdown.active}>
      {submitting ? 'Checking…' : 'Verify'}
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
      {step === 'totp' ? 'Use a backup code instead' : 'Use your authenticator app instead'}
    </Button>
    <Button variant="ghost" class="-ml-4" onclick={backToPassword}>
      <Icon name="arrow-left" /> Back to sign in
    </Button>
  </div>
{/if}
