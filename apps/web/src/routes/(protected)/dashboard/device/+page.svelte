<script lang="ts">
  import {
    APP_MODE_LABELS,
    DEVICE_MODES,
    type AppMode,
    type DeviceMode,
  } from '@ocopus/domain/browser';
  import { Alert, Button, Icon, toast } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { personalModes } from '$lib/device/mode';
  import ModePicker from '$lib/device/ModePicker.svelte';
  import { setSharedMode } from '$lib/device/pairing';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { publicEnv } from '$lib/env';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Account › This device (NAT-04): a shared device's business and mode (the
   * mode is saved on its device row, so Settings › Devices shows it too), or
   * a personal phone's mode (kept on the phone). A mode changes only where
   * the app opens and what the bottom nav puts first.
   */
  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  $effect.pre(() => {
    if (data.app) deviceProfile.load(data.user.id);
  });
  const shared = $derived(deviceProfile.shared);
  const modes = $derived<readonly AppMode[]>(shared ? DEVICE_MODES : personalModes(data.roles));
  const current = $derived<AppMode | null>(shared?.mode ?? deviceProfile.personal?.mode ?? null);
  let saving = $state(false);
  let error = $state<string | null>(null);

  async function choose(mode: AppMode) {
    if (mode === current || saving) return;
    error = null;
    if (!shared) {
      deviceProfile.setPersonal(data.user.id, { mode });
      toast.success(`Opens as ${APP_MODE_LABELS[mode]} from now on`);
      return;
    }
    saving = true;
    try {
      await setSharedMode(mode as DeviceMode);
      toast.success(`Opens as ${APP_MODE_LABELS[mode]} from now on`);
    } catch {
      error = "Couldn't save that. Check the connection and try again.";
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>This device · {appName}</title></svelte:head>

<PageHeader
  title="This device"
  lead="What this phone or tablet is, and the screen {appName} opens on."
/>

{#if !data.app}
  <StateNotice
    icon="device-phone"
    title="Device modes are part of the {appName} app"
    body="On a till, kitchen screen or waiter phone, install the app: it opens straight on the till, the kitchen display or the floor."
  />
{:else}
  <SettingsSection id="device-kind" title="What it is">
    {#if shared}
      <div class="flex items-start gap-3">
        <Icon name="device-tablet" class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">
            “{shared.name}”, a shared device of {shared.business.name}
          </p>
          <p class="text-sm text-pretty text-muted-foreground">
            Anyone on the team signs in here with their own account. To unpair it, a manager removes
            it in
            <a
              href="{tenantBase(shared.business.type, shared.business.slug)}/settings/devices"
              class="font-medium text-primary underline-offset-4 hover:underline"
              >Settings › Devices</a
            >.
          </p>
        </div>
      </div>
    {:else}
      <div class="flex items-start gap-3">
        <Icon name="device-phone" class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">Your own phone</p>
          <p class="text-sm text-pretty text-muted-foreground">
            It signs in as you and opens any of your businesses. A till, kitchen screen or waiter
            phone the whole team uses should be paired instead.
          </p>
        </div>
      </div>
      <Button href="/pair" variant="outline" class="self-start">Pair as a shared device</Button>
    {/if}
  </SettingsSection>

  <SettingsSection
    id="device-mode"
    title="Opens as"
    description={shared
      ? 'For everyone who signs in here. Each person can still do only what their role allows.'
      : 'Where the app opens on this phone. Everything your role allows stays in the menu.'}
  >
    <ModePicker
      {modes}
      value={current}
      onValueChange={choose}
      disabled={saving}
      aria-labelledby="device-mode-title"
    />
    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
  </SettingsSection>
{/if}
