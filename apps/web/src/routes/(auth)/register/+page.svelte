<script lang="ts">
  import { PLAN_SLUG_TIERS } from '@ocopus/domain/browser';
  import {
    STORAGE_KEYS,
    browserStorage,
    isAuthCode,
    postSignInPath,
    rememberPlanIntent,
    rememberSignupSource,
    safeReturnTo,
    toPresentedAuthError,
    validateEmail,
    validateName,
    validatePassword,
    validatePasswordConfirm,
    writeStored,
    type PresentedError,
  } from '@ocopus/client-core';
  import { Button, Checkbox, Field, Input, PasswordInput } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import AuthHeading from '$lib/auth/AuthHeading.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import OrDivider from '$lib/auth/OrDivider.svelte';
  import { publicEnv } from '$lib/env';
  import { alertText } from '$lib/forms/alert-text';
  import { withQuery } from '$lib/url';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { afterSignIn, browserStaffAuth, type PendingSignupConsent } from '$lib/session/staff';
  import { goAfterSignIn } from '$lib/auth/after-sign-in';
  import {
    NativeSignInError,
    googleSignInAvailable,
    signInWithGoogleNative,
    usesNativeGoogle,
  } from '$lib/auth/native-google';
  import GoogleIcon from '$lib/shell/GoogleIcon.svelte';

  const appName = publicEnv().PUBLIC_APP_NAME;
  const returnTo = $derived(safeReturnTo(page.url.searchParams.get('returnTo')));

  const name = new FormField('', validateName);
  // An invitation link prefills the invited email (team-brief §5.4).
  const email = new FormField(page.url.searchParams.get('email') ?? '', validateEmail);
  const password = new FormField('', validatePassword);
  const confirm = new FormField('', (v) => validatePasswordConfirm(password.value, v));
  const terms = new FormField(false, (v) => (v ? null : 'Accept the terms to create an account.'));
  let marketing = $state(false);
  let submitting = $state(false);
  let googleLoading = $state(false);
  let failure = $state<PresentedError | null>(null);
  let exists = $state(false);
  const countdown = new RetryCountdown();
  $effect(() => () => countdown.stop());

  // AUTH-FR-10: keep a known `?plan=` from pricing for after the first launch.
  $effect(() => {
    rememberPlanIntent(
      browserStorage(),
      page.url.searchParams.get('plan'),
      Object.keys(PLAN_SLUG_TIERS),
    );
    // MKT-WEB-3: `src` + `utm_*` (allowlisted, no PII) until the first business.
    rememberSignupSource(browserStorage(), page.url.searchParams);
  });

  function holdConsent() {
    // AUTH-FR-09: recorded at the first authenticated session; no PII here.
    writeStored<PendingSignupConsent>(browserStorage(), STORAGE_KEYS.pendingSignupConsent, {
      marketing,
    });
  }

  async function register(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || countdown.active) return;
    failure = null;
    exists = false;
    if (!validateFields([name, email, password, confirm, terms])) return;
    submitting = true;
    try {
      await browserStaffAuth().signUpEmail({
        name: name.value.trim(),
        email: email.value.trim(),
        password: password.value,
      });
      holdConsent();
      await goto(
        withQuery('/verify-email', {
          email: email.value.trim(),
          returnTo: page.url.searchParams.get('returnTo') ? returnTo : null,
        }),
      );
    } catch (error) {
      const presented = toPresentedAuthError(error);
      if (isAuthCode(presented, 'USER_ALREADY_EXISTS', 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL')) {
        exists = true;
        email.setServerError(presented.message);
        email.ref?.focus();
      } else if (isAuthCode(presented, 'PASSWORD_TOO_SHORT', 'PASSWORD_TOO_LONG')) {
        password.setServerError(presented.message);
        password.ref?.focus();
      } else {
        failure = presented;
        if (presented.kind === 'rate-limited') countdown.start(presented.retryAfterSeconds ?? 30);
      }
    } finally {
      submitting = false;
    }
  }

  // The apps: Google through the system browser (TAURI-07), same account
  // rules as the web (a new Google account is created, then asked for
  // consent on first entry).
  const offerGoogle = googleSignInAvailable();
  const nativeGoogle = usesNativeGoogle();

  async function signUpWithGoogle() {
    googleLoading = true;
    failure = null;
    if (nativeGoogle) {
      try {
        const user = await signInWithGoogleNative();
        await afterSignIn(user);
        await goAfterSignIn(postSignInPath(user, returnTo));
        return;
      } catch (error) {
        if (!(error instanceof NativeSignInError && error.reason === 'cancelled')) {
          failure = toPresentedAuthError(error);
        }
      } finally {
        googleLoading = false;
      }
      return;
    }
    try {
      // Google sign-ups get the consent step on first entry (AUTH-FR-30).
      const { url } = await browserStaffAuth().signInSocial({
        provider: 'google',
        callbackURL: new URL(returnTo, window.location.origin).toString(),
        errorCallbackURL: new URL('/login', window.location.origin).toString(),
      });
      window.location.assign(url);
    } catch (error) {
      failure = toPresentedAuthError(error);
      googleLoading = false;
    }
  }

  const loginHref = $derived(
    withQuery('/login', {
      email: email.value.trim(),
      returnTo: page.url.searchParams.get('returnTo') ? returnTo : null,
    }),
  );
</script>

<svelte:head><title>Create an account · {appName}</title></svelte:head>

<AuthHeading title="Create your account">
  You'll set up your restaurant, cafe, bar or food truck next. It takes about 10 minutes.
</AuthHeading>

{#if failure}
  <FormAlert message={failure.message}>
    {alertText(failure, countdown.remaining)}
  </FormAlert>
{/if}

<form method="post" class="flex flex-col gap-5" onsubmit={register} novalidate>
  <Field.Root required>
    <Field.Label>Your name</Field.Label>
    <Input
      name="name"
      autocomplete="name"
      maxlength={100}
      placeholder="Asha Rao"
      bind:value={name.value}
      bind:ref={name.ref}
      onblur={name.blur}
    />
    <Field.Error message={name.error} />
  </Field.Root>
  <Field.Root required>
    <Field.Label>Work email</Field.Label>
    <Input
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
    {#if email.error}
      <Field.Error>
        {email.error}
        {#if exists}
          <a href={loginHref} class="underline underline-offset-2">Sign in</a> or
          <a
            href="/forgot-password?email={encodeURIComponent(email.value.trim())}"
            class="underline underline-offset-2">reset your password</a
          >.
        {/if}
      </Field.Error>
    {/if}
  </Field.Root>
  <Field.Root required>
    <Field.Label>Password</Field.Label>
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
      <Field.Description>At least 8 characters.</Field.Description>
    {/if}
  </Field.Root>
  <Field.Root required>
    <Field.Label>Confirm password</Field.Label>
    <PasswordInput
      name="confirm-password"
      autocomplete="new-password"
      bind:value={confirm.value}
      bind:ref={confirm.ref}
      onblur={confirm.blur}
    />
    <Field.Error message={confirm.error} />
  </Field.Root>

  <div class="flex flex-col gap-3">
    <Field.Root orientation="horizontal" required>
      <Checkbox bind:checked={terms.value} name="terms" />
      <Field.Label class="font-normal">
        I agree to the <a
          href="/terms"
          class="font-medium text-primary underline-offset-4 hover:underline">Terms</a
        >
        and have read the
        <a href="/privacy" class="font-medium text-primary underline-offset-4 hover:underline"
          >Privacy notice</a
        >
      </Field.Label>
      <Field.Error class="basis-full pl-8" message={terms.error} />
    </Field.Root>
    <Field.Root orientation="horizontal">
      <Checkbox bind:checked={marketing} name="marketing" />
      <Field.Label class="font-normal">Send me product news, about once a month</Field.Label>
    </Field.Root>
  </div>

  <Button type="submit" block loading={submitting} disabled={countdown.active || googleLoading}>
    {submitting ? 'Creating account…' : 'Create account'}
  </Button>
</form>

{#if offerGoogle}
  <OrDivider />

  <Button
    variant="outline"
    block
    loading={googleLoading}
    disabled={submitting}
    onclick={signUpWithGoogle}
  >
    {#if !googleLoading}<GoogleIcon />{/if} Continue with Google
  </Button>
{/if}

<p class="text-sm text-muted-foreground">
  Already have an account?
  <a href={loginHref} class="font-medium text-primary underline-offset-4 hover:underline">Sign in</a
  >
</p>
