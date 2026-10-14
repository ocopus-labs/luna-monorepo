<script lang="ts">
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Icon,
    Input,
    StatusBadge,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { publicEnv } from '$lib/env';
  import type { DesktopUpdate } from '$lib/native/tauri';
  import { appLock } from './app-lock.svelte';

  /**
   * Account › This device, in the Windows desktop app (TAURI-04): the device
   * PIN that locks the app, start with Windows, and app updates. Everything
   * is held by the desktop app itself (Windows Credential Manager, the
   * registry Run key, the signed updater), never by the page.
   */
  interface Props {
    /** The kiosk section already has the start-up switch (a till or kitchen screen). */
    showStartup: boolean;
  }

  let { showStartup }: Props = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const native = () => import('$lib/native/tauri');

  let version = $state<string | null>(null);
  let startup = $state<boolean | null>(null);
  let pinOpen = $state(false);
  let pin = $state('');
  let confirm = $state('');
  let pinError = $state<string | null>(null);
  let busy = $state<string | null>(null);
  let update = $state<DesktopUpdate | null | undefined>(undefined);
  let updateError = $state<string | null>(null);

  onMount(() => {
    void appLock.refresh().catch(() => undefined);
    void native()
      .then(async (n) => {
        version = (await n.appInfo()).version;
        startup = await n.autostart.get();
      })
      .catch(() => undefined);
  });

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  async function savePin(event: SubmitEvent) {
    event.preventDefault();
    if (!/^\d{4,6}$/.test(pin)) {
      pinError = 'A PIN is 4 to 6 digits.';
      return;
    }
    if (pin !== confirm) {
      pinError = 'The two PINs don’t match.';
      return;
    }
    busy = 'pin';
    pinError = null;
    try {
      const had = appLock.hasPin;
      await appLock.setPin(pin);
      pinOpen = false;
      toast.success(had ? 'PIN changed' : 'PIN set');
    } catch {
      pinError = 'Couldn’t save the PIN. Try again.';
    } finally {
      pin = '';
      confirm = '';
      busy = null;
    }
  }

  async function removePin() {
    busy = 'remove';
    try {
      await appLock.clearPin();
      toast.success('PIN removed');
    } catch {
      toast.error('Couldn’t remove the PIN. Try again.');
    } finally {
      busy = null;
    }
  }

  async function lockNow() {
    busy = 'lock';
    try {
      await appLock.lockNow();
    } finally {
      busy = null;
    }
  }

  async function setStartup(on: boolean) {
    busy = 'startup';
    try {
      startup = await (await native()).autostart.set(on);
    } catch {
      toast.error('Couldn’t change that. Try again.');
    } finally {
      busy = null;
    }
  }

  async function checkUpdate() {
    busy = 'update';
    updateError = null;
    try {
      update = await (await native()).updates.check();
    } catch {
      update = undefined;
      updateError = 'Couldn’t check for updates. Check the connection and try again.';
    } finally {
      busy = null;
    }
  }

  async function installUpdate() {
    busy = 'install';
    updateError = null;
    try {
      await (await native()).updates.install();
    } catch {
      // The app dropped the failed download (a bad signature lands here too):
      // check again for a fresh one.
      update = undefined;
      updateError = 'The update couldn’t be installed. Check for updates to try again.';
      busy = null;
    }
  }
</script>

<SettingsSection
  id="device-pin"
  title="Device PIN"
  description="Locks {appName} on this computer when you step away. It belongs to this sign-in and never leaves the computer."
>
  {#snippet aside()}
    {#if appLock.hasPin}<StatusBadge tone="success" label="On" />{/if}
  {/snippet}
  <div class="flex items-start gap-3">
    <Icon name="lock" class="mt-0.5 shrink-0 text-muted-foreground" />
    <p class="text-sm text-pretty text-muted-foreground">
      {appLock.hasPin
        ? `${appName} opens locked after a restart, and you can lock it any time. Five wrong PINs sign this computer out.`
        : 'No PIN yet: anyone at this computer can use your sign-in while it’s open.'}
    </p>
  </div>
  <div class="flex flex-wrap gap-2">
    <Button variant={appLock.hasPin ? 'outline' : 'primary'} onclick={() => (pinOpen = true)}>
      {appLock.hasPin ? 'Change PIN' : 'Set a PIN'}
    </Button>
    {#if appLock.hasPin}
      <Button variant="outline" onclick={lockNow} loading={busy === 'lock'}>
        <Icon name="lock" size={16} />Lock now
      </Button>
      <Button variant="ghost" onclick={removePin} loading={busy === 'remove'}>Remove PIN</Button>
    {/if}
  </div>
</SettingsSection>

{#if showStartup}
  <SettingsSection id="device-startup" title="Start-up">
    <Field.Root
      orientation="horizontal"
      disabled={startup === null || busy === 'startup'}
      class="flex-nowrap items-start justify-between gap-6"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label>Open when Windows starts</Field.Label>
        <Field.Description>
          For a counter or kitchen PC: after a restart or power cut, {appName} opens by itself.
        </Field.Description>
      </div>
      <Switch bind:checked={() => startup ?? false, setStartup} class="mt-0.5" />
    </Field.Root>
  </SettingsSection>
{/if}

<SettingsSection
  id="device-updates"
  title="App updates"
  description="Updates are signed by Ocopus Labs and checked before they install."
>
  <div class="flex flex-col gap-0.5">
    <p class="text-sm font-medium text-foreground">
      {appName} for Windows {version ? `version ${version}` : ''}
    </p>
    {#if update === null}
      <p class="text-sm text-muted-foreground">This is the latest version.</p>
    {:else if update}
      <p class="text-sm text-pretty text-muted-foreground">
        Version {update.version} is ready. Restarting closes {appName} for a moment, so do it between
        orders.
      </p>
    {/if}
  </div>
  <div class="flex flex-wrap gap-2">
    {#if update}
      <Button onclick={installUpdate} loading={busy === 'install'}>Restart to update</Button>
    {:else}
      <Button variant="outline" onclick={checkUpdate} loading={busy === 'update'}>
        <Icon name="refresh" size={16} />Check for updates
      </Button>
    {/if}
  </div>
  {#if updateError}<Alert tone="destructive">{updateError}</Alert>{/if}
</SettingsSection>

<Dialog.Root
  open={pinOpen}
  onOpenChange={(o) => {
    pinOpen = o;
    if (!o) {
      pin = '';
      confirm = '';
      pinError = null;
    }
  }}
>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>{appLock.hasPin ? 'Change PIN' : 'Set a PIN'}</Dialog.Title>
      <Dialog.Description>4 to 6 digits. Don’t reuse your till or bank PIN.</Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-5" onsubmit={savePin} novalidate autocomplete="off">
      <Field.Root required invalid={!!pinError}>
        <Field.Label>New PIN</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="off"
          data-1p-ignore
          data-lpignore="true"
          maxlength={6}
          bind:value={pin}
          oninput={(e) => (pin = digits(e.currentTarget.value))}
          class="h-12 text-lg tracking-[0.4em]"
        />
      </Field.Root>
      <Field.Root required invalid={!!pinError}>
        <Field.Label>Type it again</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="off"
          data-1p-ignore
          data-lpignore="true"
          maxlength={6}
          bind:value={confirm}
          oninput={(e) => (confirm = digits(e.currentTarget.value))}
          class="h-12 text-lg tracking-[0.4em]"
        />
        {#if pinError}<Field.Error message={pinError} />{/if}
      </Field.Root>
      <Dialog.Footer>
        <Button type="submit" loading={busy === 'pin'}>Save PIN</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
