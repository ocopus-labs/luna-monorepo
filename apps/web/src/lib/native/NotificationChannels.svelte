<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Skeleton, StatusBadge } from '@ocopus/ui';
  import { onMount } from 'svelte';

  /**
   * Account › Notifications in the Android app: the alert types (Android
   * notification channels, named in the device's language) and whether each
   * is on, each with a link to its own system settings page, where Android
   * keeps sound, pop-up and lock-screen choices. Read again when the person
   * comes back from settings.
   */
  type Channel = { id: string; name: string; enabled: boolean };
  let channels = $state<Channel[] | null>(null);

  async function load() {
    const shell = await import('./luna-shell');
    channels = await shell.notificationChannels().catch(() => channels ?? []);
  }

  onMount(() => {
    void load();
    const again = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  });

  async function open(id: string) {
    const shell = await import('./luna-shell');
    await shell.openNotificationSettings(id);
  }
</script>

<div class="flex flex-col gap-2" data-testid="device-push-channels">
  <h3 class="text-sm font-medium text-foreground">{m.device_channels_title()}</h3>
  <p class="text-sm text-pretty text-muted-foreground">{m.device_channels_lead()}</p>
  {#if channels === null}
    <div class="flex flex-col divide-y border-y" aria-busy="true" role="status">
      {#each [0, 1, 2] as i (i)}
        <div class="flex items-center justify-between gap-4 py-3">
          <Skeleton class="h-4 w-36" /><Skeleton class="h-8 w-20 rounded-md" />
        </div>
      {/each}
    </div>
  {:else if channels.length > 0}
    <ul class="flex flex-col divide-y border-y">
      {#each channels as channel (channel.id)}
        <li class="flex items-center justify-between gap-4 py-3">
          <span class="min-w-0 text-sm text-foreground">{channel.name}</span>
          <span class="flex shrink-0 items-center gap-3">
            <StatusBadge
              tone={channel.enabled ? 'success' : 'neutral'}
              label={channel.enabled ? m.device_channels_on() : m.device_channels_off()}
            />
            <Button
              variant="outline"
              size="sm"
              aria-label={m.device_channels_change_label({ name: channel.name })}
              onclick={() => open(channel.id)}>{m.device_channels_change()}</Button
            >
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>
