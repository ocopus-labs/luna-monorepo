<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import {
    postSignInPath,
    safeReturnTo,
    toPresentedError,
    type PresentedError,
  } from '@ocopus/client-core';
  import { Button, Checkbox, Field, Input, PasswordInput } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { browserStaffAuth } from '$lib/session/staff';
  import GoogleIcon from '$lib/shell/GoogleIcon.svelte';

  const appName = publicEnv().PUBLIC_APP_NAME;
  const returnTo = $derived(safeReturnTo(page.url.searchParams.get('returnTo')));
  const sessionExpired = $derived(page.url.searchParams.get('reason') === 'session-expired');

  let step = $state<'password' | 'two-factor'>('password');
  let email = $state('');
  let password = $state('');
  let rememberMe = $state(true);
  let code = $state('');
  let trustDevice = $state(false);
  let submitting = $state(false);
  let googleLoading = $state(false);
  let failure = $state<PresentedError | null>(null);
  const countdown = new RetryCountdown();

  $effect(() => () => countdown.stop());

  const blocked = $derived(submitting || googleLoading || countdown.active);

  function fail(error: unknown) {
    failure = toPresentedError(error);
    if (failure.kind === 'rate-limited') countdown.start(failure.retryAfterSeconds ?? 30);
  }

  async function finish(user: { role?: string | null }) {
    await goto(postSignInPath(user, returnTo), { invalidateAll: true, replaceState: true });
  }

  async function signIn(event: SubmitEvent) {
    event.preventDefault();
    if (blocked) return;
    submitting = true;
    failure = null;
    try {
      const result = await browserStaffAuth().signInEmail({ email, password, rememberMe });
      if (result.kind === 'two-factor') {
        step = 'two-factor';
        password = '';
      } else {
        await finish(result.user);
      }
    } catch (error) {
      fail(error);
    } finally {
      submitting = false;
    }
  }

  async function verify(event: SubmitEvent) {
    event.preventDefault();
    if (blocked) return;
    submitting = true;
    failure = null;
    try {
      const { user } = await browserStaffAuth().verifyTotp({ code: code.trim(), trustDevice });
      await finish(user);
    } catch (error) {
      fail(error);
    } finally {
      submitting = false;
    }
  }

  async function signInWithGoogle() {
    if (blocked) return;
    googleLoading = true;
    failure = null;
    try {
      // Better Auth returns to this absolute, same-origin URL after Google.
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
</script>

<svelte:head><title>Sign in · {appName}</title></svelte:head>

<div class="flex flex-col gap-8">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">
      {step === 'password' ? 'Sign in to your account' : 'Two-step verification'}
    </h1>
    <p class="text-sm text-muted-foreground">
      {step === 'password'
        ? 'Enter your email and password, or continue with Google.'
        : 'Enter the 6-digit code from your authenticator app.'}
    </p>
  </div>

  {#if sessionExpired && !failure}
    <p
      role="status"
      class="rounded-lg border border-info/30 bg-info-soft px-4 py-3 text-sm text-info-soft-foreground"
    >
      Your session expired. Sign in again to continue.
    </p>
  {/if}

  {#if failure}
    <p
      role="alert"
      class="rounded-lg border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive-soft-foreground"
    >
      {failure.message}
      {#if countdown.active}
        Try again in {countdown.remaining} s.
      {/if}
    </p>
  {/if}

  {#if step === 'password'}
    <form class="flex flex-col gap-5" onsubmit={signIn} novalidate>
      <Field.Root required>
        <Field.Label>Email</Field.Label>
        <Input
          type="email"
          name="email"
          autocomplete="username"
          inputmode="email"
          autocapitalize="off"
          spellcheck={false}
          bind:value={email}
        />
      </Field.Root>
      <Field.Root required>
        <div class="flex items-center justify-between gap-3">
          <Field.Label>Password</Field.Label>
          <a
            href="/forgot-password"
            class="-my-3 inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Forgot password?
          </a>
        </div>
        <PasswordInput name="password" autocomplete="current-password" bind:value={password} />
      </Field.Root>
      <Field.Root orientation="horizontal">
        <Checkbox bind:checked={rememberMe} name="rememberMe" />
        <Field.Label class="font-normal">Keep me signed in on this device</Field.Label>
      </Field.Root>
      <Button type="submit" block loading={submitting} disabled={blocked || !email || !password}>
        Sign in <ArrowRight />
      </Button>
    </form>

    <div class="flex items-center gap-3 text-xs text-muted-foreground">
      <span class="h-px flex-1 bg-border"></span>
      or continue with
      <span class="h-px flex-1 bg-border"></span>
    </div>

    <Button
      variant="outline"
      block
      loading={googleLoading}
      disabled={blocked}
      onclick={signInWithGoogle}
    >
      <GoogleIcon /> Sign in with Google
    </Button>

    <p class="text-sm text-muted-foreground">
      Don't have an account?
      <a href="/register" class="font-medium text-primary underline-offset-4 hover:underline">
        Sign up
      </a>
    </p>
  {:else}
    <form class="flex flex-col gap-5" onsubmit={verify} novalidate>
      <Field.Root required>
        <Field.Label>Authentication code</Field.Label>
        <Input
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength={6}
          pattern="[0-9]*"
          bind:value={code}
        />
      </Field.Root>
      <Field.Root orientation="horizontal">
        <Checkbox bind:checked={trustDevice} name="trustDevice" />
        <Field.Label class="font-normal">Trust this device for 30 days</Field.Label>
      </Field.Root>
      <Button type="submit" block loading={submitting} disabled={blocked || code.trim().length < 6}>
        Verify
      </Button>
      <Button
        variant="ghost"
        block
        onclick={() => {
          step = 'password';
          code = '';
          failure = null;
        }}
      >
        Use a different account
      </Button>
    </form>
  {/if}
</div>
