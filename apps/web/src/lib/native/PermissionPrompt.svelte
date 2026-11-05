<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { ConfirmDialog } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { permissionPrompt } from './permission-prompt.svelte';
  import type { PermissionName, RationaleMode } from './permissions';

  /**
   * Why Luna wants a permission, shown just before Android's own dialog (or,
   * once refused for good, with a way to Android settings). Mounted once by
   * the root layout in the Android app; `permissionPrompt.explain()` opens it.
   */
  const app = publicEnv().PUBLIC_APP_NAME;
  const current = $derived(permissionPrompt.current);

  function title(name: PermissionName, mode: RationaleMode): string {
    if (mode === 'location-off') return m.device_perm_location_off_title();
    switch (name) {
      case 'location':
        return m.device_perm_location_title();
      case 'notifications':
        return m.device_perm_notifications_title();
      case 'camera':
        return m.device_perm_camera_title();
      default:
        return m.device_perm_nearby_title();
    }
  }

  function why(name: PermissionName): string {
    switch (name) {
      case 'location':
        return m.device_perm_location_body({ app });
      case 'notifications':
        return m.device_perm_notifications_body({ app });
      case 'camera':
        return m.device_perm_camera_body({ app });
      default:
        return m.device_perm_nearby_body({ app });
    }
  }

  function description(name: PermissionName, mode: RationaleMode): string {
    if (mode === 'location-off') return m.device_perm_location_off_body();
    if (mode === 'settings') return `${why(name)} ${m.device_perm_blocked_hint({ app })}`;
    return why(name);
  }

  function confirmLabel(mode: RationaleMode): string {
    if (mode === 'settings') return m.device_perm_open_settings();
    if (mode === 'location-off') return m.device_perm_turn_on_location();
    return m.device_perm_continue();
  }
</script>

{#if current}
  <ConfirmDialog
    open
    title={title(current.name, current.mode)}
    description={description(current.name, current.mode)}
    confirmLabel={confirmLabel(current.mode)}
    cancelLabel={m.device_perm_not_now()}
    onConfirm={() => permissionPrompt.answer(true)}
    onCancel={() => permissionPrompt.answer(false)}
  />
{/if}
