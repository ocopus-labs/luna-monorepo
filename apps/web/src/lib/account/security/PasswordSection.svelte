<script lang="ts">
  import {
    isAuthCode,
    toPresentedAuthError,
    validateOtp,
    validatePassword,
    validatePasswordConfirm,
  } from '@ocopus/client-core';
  import { Button, Checkbox, Field, Icon, OtpInput, PasswordInput, toast } from '@ocopus/ui';
  import { tick } from 'svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffAuth } from '$lib/session/staff';

  /**
   * Password (PRD 01 AUTH-FR-16). With a password: current, new, confirm and
   * "Sign out of other devices" (on by default). Google-only accounts have no
   * password yet; they set one with an emailed code (Better Auth's email-OTP
   * reset creates the password sign-in when there is none), which also
   * unlocks two-step verification.
   */
  interface Props {
    email: string;
    hasPassword: boolean;
    /** Sessions or sign-in methods changed; the page re-reads them. */
    onChanged: (what: { revokedOthers: boolean; passwordSet: boolean }) => void;
  }

  let { email, hasPassword, onChanged }: Props = $props();

  let open = $state(false);
  let stage = $state<'form' | 'code'>('form');
  const current = new FormField<string>('', (v: string) =>
    v ? null : 'Enter your current password.',
  );
  const next = new FormField<string>('', validatePassword);
  const confirm = new FormField<string>('', (v: string) => validatePasswordConfirm(next.value, v));
  const code = new FormField<string>('', (v: string) => validateOtp(v));
  let signOutOthers = $state(true);
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let firstField = $state<HTMLElement | null>(null);

  async function start() {
    open = true;
    stage = 'form';
    failure = null;
    for (const f of [current, next, confirm, code]) f.reset('');
    signOutOthers = true;
    await tick();
    (hasPassword ? current.ref : firstField)?.focus();
  }

  function close() {
    open = false;
    for (const f of [current, next, confirm, code]) f.reset('');
  }

  async function change(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    if (!validateFields([current, next, confirm])) return;
    busy = true;
    try {
      await browserStaffAuth().changePassword({
        currentPassword: current.value,
        newPassword: next.value,
        revokeOtherSessions: signOutOthers,
      });
      toast.success('Password changed', {
        description: signOutOthers ? 'Your other devices were signed out.' : undefined,
      });
      onChanged({ revokedOthers: signOutOthers, passwordSet: false });
      close();
    } catch (error) {
      const presented = toPresentedAuthError(error);
      if (isAuthCode(presented, 'INVALID_PASSWORD')) {
        current.setServerError('That isn’t your current password.');
        current.ref?.focus();
      } else if (isAuthCode(presented, 'PASSWORD_TOO_SHORT', 'PASSWORD_TOO_LONG')) {
        next.setServerError(presented.message);
        next.ref?.focus();
      } else {
        failure = presented.message;
      }
    } finally {
      busy = false;
    }
  }

  async function sendCode(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    busy = true;
    try {
      await browserStaffAuth().requestPasswordReset({ email });
      stage = 'code';
      await tick();
      code.ref?.focus();
    } catch (error) {
      failure = toPresentedAuthError(error).message;
    } finally {
      busy = false;
    }
  }

  async function setPassword(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    if (!validateFields([code, next, confirm])) return;
    busy = true;
    try {
      await browserStaffAuth().resetPassword({ email, otp: code.value, password: next.value });
      toast.success('Password set', { description: 'You can now sign in with your email too.' });
      onChanged({ revokedOthers: false, passwordSet: true });
      close();
    } catch (error) {
      const presented = toPresentedAuthError(error);
      if (isAuthCode(presented, 'INVALID_OTP', 'OTP_EXPIRED', 'TOO_MANY_ATTEMPTS')) {
        code.reset('');
        code.setServerError(presented.message);
        code.ref?.focus();
      } else {
        failure = presented.message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-5">
  <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <div class="flex min-w-0 items-start gap-3">
      <span
        class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
        aria-hidden="true"><Icon name="key" size={20} /></span
      >
      <div class="min-w-0">
        <p class="text-sm font-medium text-foreground">
          {hasPassword ? 'Password is set' : 'No password yet'}
        </p>
        <p class="text-sm text-muted-foreground">
          {hasPassword
            ? 'You sign in with your email and password.'
            : 'You sign in with Google. A password also lets you sign in with your email.'}
        </p>
      </div>
    </div>
    {#if !open}
      <Button variant="outline" onclick={start}>
        {hasPassword ? 'Change password' : 'Set a password'}
      </Button>
    {/if}
  </div>

  {#if open}
    <div class="border-t pt-5">
      <FormAlert message={failure} />
      {#if hasPassword}
        <form class="flex max-w-md flex-col gap-5" novalidate onsubmit={change}>
          <Field.Root required>
            <Field.Label>Current password</Field.Label>
            <PasswordInput
              name="current-password"
              autocomplete="current-password"
              bind:value={current.value}
              bind:ref={current.ref}
              onblur={current.blur}
            />
            <Field.Error message={current.error} />
          </Field.Root>
          {@render newPasswordFields()}
          <Field.Root orientation="horizontal">
            <Checkbox bind:checked={signOutOthers} />
            <Field.Label>Sign out of my other devices</Field.Label>
          </Field.Root>
          <div class="flex gap-3">
            <Button type="submit" loading={busy}>{busy ? 'Saving…' : 'Change password'}</Button>
            <Button variant="ghost" onclick={close}>Cancel</Button>
          </div>
        </form>
      {:else if stage === 'form'}
        <form class="flex max-w-md flex-col gap-4" novalidate onsubmit={sendCode}>
          <p class="text-sm leading-6 text-foreground">
            We’ll email a 6-digit code to <span class="font-medium">{email}</span> to check it’s you.
            It expires in 5&nbsp;minutes.
          </p>
          <div class="flex gap-3">
            <Button bind:ref={firstField} type="submit" loading={busy}>
              {busy ? 'Sending…' : 'Send code'}
            </Button>
            <Button variant="ghost" onclick={close}>Cancel</Button>
          </div>
        </form>
      {:else}
        <form class="flex max-w-md flex-col gap-5" novalidate onsubmit={setPassword}>
          <Field.Root required>
            <Field.Label>Code from the email</Field.Label>
            <OtpInput bind:value={code.value} bind:ref={code.ref} />
            <Field.Error message={code.error} />
          </Field.Root>
          {@render newPasswordFields()}
          <div class="flex gap-3">
            <Button type="submit" loading={busy}>{busy ? 'Saving…' : 'Set password'}</Button>
            <Button variant="ghost" onclick={close}>Cancel</Button>
          </div>
        </form>
      {/if}
    </div>
  {/if}
</div>

{#snippet newPasswordFields()}
  <Field.Root required>
    <Field.Label>New password</Field.Label>
    <PasswordInput
      name="new-password"
      autocomplete="new-password"
      bind:value={next.value}
      bind:ref={next.ref}
      onblur={next.blur}
    />
    {#if next.error}
      <Field.Error message={next.error} />
    {:else}
      <Field.Description>At least 8 characters.</Field.Description>
    {/if}
  </Field.Root>
  <Field.Root required>
    <Field.Label>Confirm new password</Field.Label>
    <PasswordInput
      name="confirm-password"
      autocomplete="new-password"
      bind:value={confirm.value}
      bind:ref={confirm.ref}
      onblur={confirm.blur}
    />
    <Field.Error message={confirm.error} />
  </Field.Root>
{/snippet}
