<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { toPresentedError, updateDevice, type DeviceRow } from '@ocopus/client-core';
  import { DEVICE_LIMITS, type DeviceMode } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Input, RadioGroup } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import { businessVertical } from '$lib/i18n/vertical';
  import { modeOptionsFor } from './present';

  /**
   * Rename a device, or change what it opens as (TAURI-03). The device picks
   * the new mode up on its next heartbeat; nobody is signed out.
   */
  interface Props {
    target: DeviceRow | null;
    ws: SettingsWorkspace;
    onSaved: (device: DeviceRow) => void;
  }

  let { target = $bindable(null), ws, onSaved }: Props = $props();

  let name = $state('');
  let mode = $state<DeviceMode>('counter');
  let busy = $state(false);
  const modeOptions = $derived(modeOptionsFor(businessVertical(), target?.mode));
  let error = $state<string | null>(null);

  $effect.pre(() => {
    if (target) {
      name = target.name;
      mode = (target.mode ?? 'counter') as DeviceMode;
      error = null;
    }
  });

  const trimmed = $derived(name.trim());
  const nameError = $derived(
    trimmed.length === 0
      ? m.settings_dev_err_name()
      : trimmed.length > DEVICE_LIMITS.nameMaxLength
        ? m.settings_dev_err_name_long({ max: DEVICE_LIMITS.nameMaxLength })
        : '',
  );
  const changed = $derived(!!target && (trimmed !== target.name || mode !== target.mode));

  async function save() {
    if (!target || nameError || !changed) return;
    busy = true;
    error = null;
    try {
      const saved = await updateDevice(ws.client, ws.businessId, target.id, {
        ...(trimmed !== target.name ? { name: trimmed } : {}),
        ...(mode !== target.mode ? { mode } : {}),
      });
      target = null;
      onSaved(saved);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open={() => !!target, (next) => !next && (target = null)}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{m.settings_dev_edit_title()}</Dialog.Title>
      <Dialog.Description>{m.settings_dev_edit_desc()}</Dialog.Description>
    </Dialog.Header>
    <form
      class="flex flex-col gap-5"
      novalidate
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field.Root invalid={!!nameError}>
        <Field.Label>{m.common_name()}</Field.Label>
        <Input bind:value={name} maxlength={DEVICE_LIMITS.nameMaxLength} autocomplete="off" />
        <Field.Error message={nameError} />
      </Field.Root>
      {#if modeOptions.length > 1}
        <Field.Root>
          <Field.Label>{m.settings_dev_what_for()}</Field.Label>
          <RadioGroup
            options={modeOptions}
            value={mode}
            onValueChange={(v) => (mode = v as DeviceMode)}
            name="edit-device-mode"
          />
        </Field.Root>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (target = null)} disabled={busy}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" loading={busy} disabled={!!nameError || !changed}
          >{m.common_save()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
