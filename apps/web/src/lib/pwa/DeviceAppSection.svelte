<script lang="ts">
  import { Button, Icon, Popover } from '@ocopus/ui';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { publicEnv } from '$lib/env';
  import { currentInstallAction, startInstall } from './install.svelte';
  import { installInstructions } from './platform';
  import { pwa } from './pwa.svelte';

  /**
   * Account › Notifications › "This device" (pwa-brief §5.1, PWA-10). The
   * App row only for now; the push row joins it with web push (§6.8).
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const action = $derived(currentInstallAction());
</script>

<SettingsSection
  id="this-device"
  title="This device"
  description="How {appName} opens on the phone, tablet or computer you're using now."
>
  <ul class="flex flex-col divide-y border-y">
    <li
      class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
      data-testid="device-app-row"
    >
      <div class="flex min-w-0 flex-1 items-start gap-3">
        <Icon name="smartphone" class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">App on this device</p>
          <p class="text-sm text-pretty text-muted-foreground">
            {#if pwa.installed}
              Installed. You're using it now.
            {:else if action}
              Open the POS, orders and kitchen display like an app, full screen, from your home
              screen.
            {:else}
              This browser can't install apps. Chrome, Edge or Safari can.
            {/if}
          </p>
        </div>
      </div>
      {#if pwa.installed}
        <span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          <Icon name="check" size={16} class="text-success" />Installed
        </span>
      {:else if action === 'prompt'}
        <Button variant="outline" size="sm" onclick={startInstall}>Install</Button>
      {:else if action === 'ios-sheet'}
        <Button variant="outline" size="sm" onclick={startInstall}>How to install</Button>
      {:else if action === 'instructions'}
        <Popover.Root>
          <Popover.Trigger>
            {#snippet child({ props })}
              <Button {...props} variant="outline" size="sm">How to install</Button>
            {/snippet}
          </Popover.Trigger>
          <Popover.Content align="end" class="max-w-72 text-sm">
            {installInstructions(pwa.platform)}
          </Popover.Content>
        </Popover.Root>
      {/if}
    </li>
  </ul>
</SettingsSection>
