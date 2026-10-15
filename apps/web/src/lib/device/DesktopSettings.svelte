<script lang="ts">
  import { Alert, Button, Field, Icon, Switch, toast } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { publicEnv } from '$lib/env';
  import type { DesktopUpdate } from '$lib/native/tauri';

  /**
   * Account › This device, in the Windows desktop app (TAURI-04): start with
   * Windows and app updates (the device PIN has its own page in both apps,
   * `/device/offline-pin`, OFF-02c). Everything is held by the desktop app
   * itself (Windows Credential Manager, the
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
  let busy = $state<string | null>(null);
  let update = $state<DesktopUpdate | null | undefined>(undefined);
  let updateError = $state<string | null>(null);

  onMount(() => {
    void native()
      .then(async (n) => {
        version = (await n.appInfo()).version;
        startup = await n.autostart.get();
      })
      .catch(() => undefined);
  });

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
