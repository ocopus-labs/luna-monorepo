<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, Icon, SettingsGroup, Switch, toast } from '@ocopus/ui';
  import { onMount } from 'svelte';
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
      toast.error(m.device_change_failed());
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
      updateError = m.device_update_check_failed();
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
      updateError = m.device_update_install_failed();
      busy = null;
    }
  }
</script>

{#if showStartup}
  <SettingsGroup class="pb-8" id="device-startup" title={m.device_startup_title()}>
    <div class="flex min-w-0 flex-col gap-5">
      <Field.Root
        orientation="horizontal"
        disabled={startup === null || busy === 'startup'}
        class="flex-nowrap items-start justify-between gap-6"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label>{m.device_startup_label()}</Field.Label>
          <Field.Description>
            {m.device_startup_description({ app: appName })}
          </Field.Description>
        </div>
        <Switch bind:checked={() => startup ?? false, setStartup} class="mt-0.5" />
      </Field.Root>
    </div>
  </SettingsGroup>
{/if}

<SettingsGroup
  class="pb-8"
  id="device-updates"
  title={m.device_updates_title()}
  description={m.device_updates_description()}
>
  <div class="flex min-w-0 flex-col gap-5">
    <div class="flex flex-col gap-0.5">
      <p class="text-sm font-medium text-foreground">
        {version
          ? m.device_updates_app_version({ app: appName, version })
          : m.device_updates_app({ app: appName })}
      </p>
      {#if update === null}
        <p class="text-sm text-muted-foreground">{m.device_updates_latest()}</p>
      {:else if update}
        <p class="text-sm text-pretty text-muted-foreground">
          {m.device_updates_ready({ version: update.version, app: appName })}
        </p>
      {/if}
    </div>
    <div class="flex flex-wrap gap-2">
      {#if update}
        <Button onclick={installUpdate} loading={busy === 'install'}
          >{m.device_updates_restart()}</Button
        >
      {:else}
        <Button variant="outline" onclick={checkUpdate} loading={busy === 'update'}>
          <Icon name="refresh" size={16} />{m.device_updates_check()}
        </Button>
      {/if}
    </div>
    {#if updateError}<Alert tone="destructive">{updateError}</Alert>{/if}
  </div>
</SettingsGroup>
