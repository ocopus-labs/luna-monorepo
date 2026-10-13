<script lang="ts">
  import { Button } from '@ocopus/ui';
  import { detectRuntime } from '@ocopus/client-core';
  import { publicEnv } from '$lib/env';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';
  import { clientUpdate } from './client-update.svelte';

  /**
   * Blocks the app when the API says this build is below its minimum (426,
   * tauri-offline-brief §3.12; NAT-03 handles it on Android). SPA builds
   * only: the hosted web app always runs the current version.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const android = detectRuntime() === 'capacitor-android';

  async function openStore() {
    const native = await import('./capacitor');
    await native.openStoreListing();
  }
</script>

{#if clientUpdate.required}
  <div class="fixed inset-0 z-100">
    <StatusScreen
      icon="refresh"
      title={`Update ${appName} to keep going`}
      message="This version of the app is no longer supported. Install the update, then open the app again. Nothing on this device is lost."
    >
      {#snippet actions()}
        {#if android}
          <Button size="lg" onclick={openStore}>Open the store</Button>
        {/if}
      {/snippet}
    </StatusScreen>
  </div>
{/if}
