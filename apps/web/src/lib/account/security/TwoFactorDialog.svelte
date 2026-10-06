<script lang="ts">
  import {
    groupSecret,
    isAuthCode,
    parseTotpUri,
    toPresentedAuthError,
    validateOtp,
    type TotpKey,
  } from '@ocopus/client-core';
  import {
    Button,
    Checkbox,
    CopyButton,
    Dialog,
    Field,
    OtpInput,
    PasswordInput,
    QrCode,
  } from '@ocopus/ui';
  import { tick } from 'svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffAuth } from '$lib/session/staff';
  import BackupCodes from './BackupCodes.svelte';

  /**
   * Two-step verification flows in one dialog (PRD 01 AUTH-FR-17..19), each
   * with its own password prompt (never the change-password form's):
   *
   * - `enable`: password → scan the QR (or type the key) → 6-digit code →
   *   backup codes, finished only with "I've saved these". Closing before
   *   the code is verified leaves 2FA off.
   * - `regenerate`: password → new backup codes (the old ones stop working).
   * - `disable`: password → off.
   *
   * After any change the caller re-reads the session (AUTH-FR-20).
   */
  type Mode = 'enable' | 'regenerate' | 'disable';
  type Step = 'password' | 'scan' | 'codes';

  interface Props {
    open: boolean;
    mode: Mode;
    email: string;
    /** Something changed on the server (2FA turned on/off, codes replaced). */
    onChanged: () => void;
  }

  let { open = $bindable(false), mode, email, onChanged }: Props = $props();

  let step = $state<Step>('password');
  const password = new FormField<string>('', (v: string) => (v ? null : 'Enter your password.'));
  const code = new FormField<string>('', (v: string) => validateOtp(v));
  let key = $state<TotpKey | null>(null);
  let totpUri = $state('');
  let codes = $state<string[]>([]);
  let saved = $state(false);
  let savedError = $state<string | null>(null);
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let heading = $state<HTMLElement | null>(null);

  const STEPS: Record<Mode, Step[]> = {
    enable: ['password', 'scan', 'codes'],
    regenerate: ['password', 'codes'],
    disable: ['password'],
  };
  const steps = $derived(STEPS[mode]);
  const stepIndex = $derived(steps.indexOf(step));

  const TITLES: Record<Mode, Partial<Record<Step, string>>> = {
    enable: {
      password: 'Turn on two-step verification',
      scan: 'Scan with your authenticator app',
      codes: 'Save your backup codes',
    },
    regenerate: { password: 'Get new backup codes', codes: 'Save your new backup codes' },
    disable: { password: 'Turn off two-step verification' },
  };

  /** Forget everything secret whenever the dialog opens or closes (PRD 01 §8). */
  function reset() {
    step = 'password';
    password.reset('');
    code.reset('');
    key = null;
    totpUri = '';
    codes = [];
    saved = false;
    savedError = null;
    failure = null;
    busy = false;
  }

  async function goTo(next: Step) {
    step = next;
    failure = null;
    await tick();
    heading?.focus();
  }

  async function submitPassword(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    if (!validateFields([password])) return;
    busy = true;
    const auth = browserStaffAuth();
    try {
      if (mode === 'enable') {
        const result = await auth.enableTwoFactor({ password: password.value });
        key = parseTotpUri(result.totpURI);
        totpUri = result.totpURI;
        codes = result.backupCodes;
        password.reset('');
        await goTo('scan');
      } else if (mode === 'regenerate') {
        codes = await auth.generateBackupCodes({ password: password.value });
        password.reset('');
        onChanged();
        await goTo('codes');
      } else {
        await auth.disableTwoFactor({ password: password.value });
        password.reset('');
        onChanged();
        open = false;
      }
    } catch (error) {
      const presented = toPresentedAuthError(error);
      if (isAuthCode(presented, 'INVALID_PASSWORD')) {
        password.setServerError(presented.message);
        password.ref?.focus();
      } else {
        failure = presented.message;
      }
    } finally {
      busy = false;
    }
  }

  async function verify(event?: SubmitEvent) {
    event?.preventDefault();
    if (busy) return;
    failure = null;
    if (!validateFields([code])) return;
    busy = true;
    try {
      await browserStaffAuth().verifyTotp({ code: code.value });
      onChanged();
      await goTo('codes');
    } catch (error) {
      const presented = toPresentedAuthError(error);
      code.reset('');
      if (isAuthCode(presented, 'INVALID_CODE')) code.setServerError(presented.message);
      else failure = presented.message;
      code.ref?.focus();
    } finally {
      busy = false;
    }
  }

  function finish() {
    if (!saved) {
      savedError = 'Confirm you have saved the codes first.';
      return;
    }
    open = false;
  }

  // Start clean every time the dialog opens, however it was opened.
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) reset();
    wasOpen = open;
  });

  // On the codes step the user must confirm before leaving (AUTH-FR-17).
  const locked = $derived(step === 'codes');
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-w-xl"
    showClose={!locked}
    escapeKeydownBehavior={locked ? 'ignore' : 'close'}
    interactOutsideBehavior={locked ? 'ignore' : 'close'}
  >
    <Dialog.Header>
      {#if steps.length > 1}
        <p class="text-xs font-medium text-muted-foreground tabular-nums">
          Step {stepIndex + 1} of {steps.length}
        </p>
      {/if}
      <Dialog.Title>
        <span bind:this={heading} tabindex="-1" class="outline-none">{TITLES[mode][step]}</span>
      </Dialog.Title>
      <Dialog.Description>
        {#if step === 'password'}
          {mode === 'disable'
            ? 'Signing in will need only your password. Enter it to confirm.'
            : 'Enter your password to confirm it’s you.'}
        {:else if step === 'scan'}
          Open an authenticator app such as Google Authenticator, Microsoft Authenticator or
          1Password, add an account, and scan this code.
        {:else}
          {mode === 'regenerate'
            ? 'Your old codes stopped working just now.'
            : 'Two-step verification is on.'} If you lose your phone, each code signs you in once.
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    <FormAlert message={failure} />

    {#if step === 'password'}
      <form class="flex flex-col gap-5" novalidate onsubmit={submitPassword}>
        <Field.Root required>
          <Field.Label>Password</Field.Label>
          <PasswordInput
            name="current-password"
            autocomplete="current-password"
            bind:value={password.value}
            bind:ref={password.ref}
            onblur={password.blur}
          />
          <Field.Error message={password.error} />
        </Field.Root>
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
          <Button
            type="submit"
            variant={mode === 'disable' ? 'destructive' : 'primary'}
            loading={busy}
          >
            {#if mode === 'disable'}
              {busy ? 'Turning off…' : 'Turn off'}
            {:else}
              {busy ? 'Checking…' : 'Continue'}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    {:else if step === 'scan'}
      <form class="flex flex-col gap-6" novalidate onsubmit={verify}>
        <div class="grid items-start gap-6 sm:grid-cols-[auto_minmax(0,1fr)]">
          <QrCode
            value={totpUri}
            label="QR code for your authenticator app"
            size={168}
            class="justify-self-center p-1 sm:justify-self-start"
          />
          <div class="flex min-w-0 flex-col gap-2">
            <p class="text-sm font-medium text-foreground">Can’t scan it? Enter this key</p>
            <p
              class="text-base font-medium tracking-wide break-all text-foreground tabular-nums"
              data-testid="totp-secret"
            >
              {key ? groupSecret(key.secret) : ''}
            </p>
            <div>
              <CopyButton value={key?.secret ?? ''} label="Copy key" aria-label="Copy setup key" />
            </div>
            <p class="text-xs leading-5 text-muted-foreground">
              Pick “time-based” if the app asks. Account: {key?.account ?? email}.
            </p>
          </div>
        </div>
        <Field.Root required>
          <Field.Label>6-digit code from the app</Field.Label>
          <OtpInput bind:value={code.value} bind:ref={code.ref} onComplete={() => verify()} />
          <Field.Error message={code.error} />
        </Field.Root>
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
          <Button type="submit" loading={busy}>{busy ? 'Verifying…' : 'Verify and turn on'}</Button>
        </Dialog.Footer>
      </form>
    {:else}
      <div class="flex flex-col gap-5">
        <BackupCodes {codes} {email} />
        <div class="flex flex-col gap-1.5">
          <Field.Root orientation="horizontal" invalid={!!savedError}>
            <Checkbox
              bind:checked={
                () => saved,
                (v) => {
                  saved = v;
                  if (v) savedError = null;
                }
              }
            />
            <Field.Label>I’ve saved these codes somewhere safe</Field.Label>
          </Field.Root>
          {#if savedError}<p class="text-sm text-destructive" role="alert">{savedError}</p>{/if}
        </div>
        <Dialog.Footer>
          <Button onclick={finish}>Done</Button>
        </Dialog.Footer>
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>
