<script lang="ts">
  import { Button } from '@ocopus/ui';
  import { detectRuntime } from '@ocopus/client-core';
  import { publicEnv } from '$lib/env';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';
  import { clientUpdate } from './client-update.svelte';

  /**
   * Blocks the app when the API says this build is below its minimum (426,
   * tauri-offline-brief §3.12; NAT-03 handles it on Android, TAURI-04 on the
   * desktop through the signed updater). SPA builds only: the hosted web app
   * always runs the current version.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const runtime = detectRuntime();
  const android = runtime === 'capacitor-android';
  const desktop = runtime === 'tauri';
  let updating = $state(false);
  let problem = $state<string | null>(null);

  async function openStore() {
    const native = await import('./capacitor');
    await native.openStoreListing();
  }

  async function updateDesktop() {
    updating = true;
    problem = null;
    try {
      const { updates } = await import('./tauri');
      const found = await updates.check();
      if (!found) {
        problem = 'No update is available yet. Try again in a while.';
        return;
      }
      await updates.install();
    } catch {
      problem = 'The update couldn’t be downloaded. Check the connection and try again.';
    } finally {
      updating = false;
    }
  }
</script>

{#if clientUpdate.required}
  <div class="fixed inset-0 z-100">
    <StatusScreen
      icon="refresh"
      title={`Update ${appName} to keep going`}
      message={problem ??
        'This version of the app is no longer supported. Install the update, then open the app again. Nothing on this device is lost.'}
    >
      {#snippet actions()}
        {#if android}
          <Button size="lg" onclick={openStore}>Open the store</Button>
        {:else if desktop}
          <Button size="lg" loading={updating} onclick={updateDesktop}>Update and restart</Button>
        {/if}
      {/snippet}
    </StatusScreen>
  </div>
{/if}
