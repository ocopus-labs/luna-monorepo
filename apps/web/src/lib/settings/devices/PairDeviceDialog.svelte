<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    createPairingCode,
    fetchPairingStatus,
    formatCountdown,
    secondsLeft,
    toPresentedError,
    type DeviceRow,
    type PairingCode,
  } from '@ocopus/client-core';
  import { DEVICE_LIMITS, type DeviceMode } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    CopyButton,
    Dialog,
    Field,
    Icon,
    Input,
    QrCode,
    RadioGroup,
    Spinner,
  } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import { businessVertical } from '$lib/i18n/vertical';
  import { modeLabel, modeOptionsFor } from './present';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  /**
   * Pair a device (TAURI-03). Step one: what it opens as and, optionally, a
   * name. Step two: a single-use code for 10 minutes, typed or scanned in
   * the app on that device; the dialog polls until the device uses it. The
   * code lives only in this component's state, never in a store or the URL.
   */
  interface Props {
    open: boolean;
    ws: SettingsWorkspace;
    onPaired: (device: DeviceRow | null) => void;
  }

  let { open = $bindable(false), ws, onPaired }: Props = $props();

  let mode = $state<DeviceMode>('counter');
  const vertical = $derived(businessVertical());
  // Outside restaurants a device is a counter, so there is nothing to choose.
  const modeOptions = $derived(modeOptionsFor(vertical));
  let name = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let code = $state<PairingCode | null>(null);
  let paired = $state<DeviceRow | null>(null);
  let now = $state(Date.now());

  const left = $derived(code ? secondsLeft(code.expiresAt, now) : 0);
  const expired = $derived(!!code && !paired && left === 0);
  const nameError = $derived(
    name.trim().length > DEVICE_LIMITS.nameMaxLength
      ? m.settings_dev_err_name_long({ max: DEVICE_LIMITS.nameMaxLength })
      : '',
  );

  function reset() {
    mode = 'counter';
    name = '';
    busy = false;
    error = null;
    code = null;
    paired = null;
  }

  function close() {
    open = false;
    reset();
  }

  async function create() {
    if (nameError) return;
    busy = true;
    error = null;
    try {
      code = await createPairingCode(ws.client, ws.businessId, {
        mode,
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      now = Date.now();
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  // Tick the countdown and ask every 3 s whether the device used the code.
  $effect(() => {
    if (!open || !code || paired) return;
    const id = code.id;
    const tick = setInterval(() => (now = Date.now()), 1000);
    const poll = setInterval(async () => {
      if (secondsLeft(code?.expiresAt ?? '', Date.now()) === 0) return;
      try {
        const status = await fetchPairingStatus(ws.client, ws.businessId, id);
        if (status.status === 'used') {
          paired = status.device;
          onPaired(status.device);
        }
      } catch {
        /* a missed poll is retried on the next tick */
      }
    }, 3000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  });
</script>

<Dialog.Root bind:open={() => open, (next) => (next ? (open = true) : close())}>
  <Dialog.Content class="max-w-lg">
    {#if paired}
      <Dialog.Header>
        <Dialog.Title>{m.settings_dev_paired_title({ name: paired.name })}</Dialog.Title>
        <Dialog.Description>
          {m.settings_dev_paired_desc({ mode: modeLabel(paired.mode).toLowerCase() })}
        </Dialog.Description>
      </Dialog.Header>
      <div
        class="flex items-center gap-3 rounded-lg bg-success-soft px-4 py-3 text-success-soft-foreground"
      >
        <Icon name="check-circle" size={20} />
        <p class="text-sm font-medium">{m.settings_dev_connected_to({ name: ws.name })}</p>
      </div>
      <Dialog.Footer>
        <Button onclick={close}>{m.common_done()}</Button>
      </Dialog.Footer>
    {:else if code}
      <Dialog.Header>
        <Dialog.Title>{m.settings_dev_enter_code()}</Dialog.Title>
        <Dialog.Description>
          <RichText text={m.settings_dev_enter_code_desc({ pair: slot('pair') })}
            >{#snippet part()}<span class="font-medium text-foreground">{m.auth_pair_link()}</span
              >{/snippet}</RichText
          >
        </Dialog.Description>
      </Dialog.Header>

      <div class="flex flex-col items-center gap-5 sm:flex-row sm:items-center sm:gap-6">
        <QrCode
          value={code.qrValue}
          label={m.settings_dev_qr_label({ code: code.code })}
          size={152}
          class={expired ? 'opacity-30' : ''}
        />
        <div class="flex min-w-0 flex-col items-center gap-3 sm:items-start">
          <p
            class="font-mono text-3xl font-semibold tracking-[0.12em] text-foreground tabular-nums {expired
              ? 'line-through decoration-2 opacity-40'
              : ''}"
            aria-live="off"
          >
            {code.code}
          </p>
          {#if expired}
            <p class="text-sm font-medium text-destructive">{m.settings_dev_code_expired()}</p>
          {:else}
            <p class="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
              <Icon name="time" size={16} />
              <span
                ><RichText text={m.settings_dev_expires_in({ time: slot('time') })}
                  >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                      >{formatCountdown(left)}</span
                    >{/snippet}</RichText
                ></span
              >
            </p>
            <p class="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner label={null} class="size-4" />
              {m.settings_dev_waiting()}
            </p>
          {/if}
          {#if !expired}
            <CopyButton
              value={code.code}
              label={m.settings_dev_copy_code()}
              size="sm"
              variant="outline"
            />
          {/if}
        </div>
      </div>

      <p class="text-sm text-muted-foreground">
        <RichText
          text={code.name
            ? m.settings_dev_opens_as_named({ mode: slot('mode'), name: code.name })
            : m.settings_dev_opens_as({ mode: slot('mode') })}
          >{#snippet part()}<span class="font-medium text-foreground">{modeLabel(code!.mode)}</span
            >{/snippet}</RichText
        >
      </p>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        {#if expired}
          <Button variant="outline" onclick={close}>{m.common_close()}</Button>
          <Button onclick={create} loading={busy}>{m.settings_dev_new_code()}</Button>
        {:else}
          <Button variant="outline" onclick={close}>{m.common_close()}</Button>
        {/if}
      </Dialog.Footer>
    {:else}
      <Dialog.Header>
        <Dialog.Title>{m.settings_dev_pair()}</Dialog.Title>
        <Dialog.Description>
          {m.settings_u4o_dev_pair_desc({ vertical })}
        </Dialog.Description>
      </Dialog.Header>

      {#if modeOptions.length > 1}
        <Field.Root>
          <Field.Label>{m.settings_dev_what_for()}</Field.Label>
          <RadioGroup
            options={modeOptions}
            value={mode}
            onValueChange={(v) => (mode = v as DeviceMode)}
            name="device-mode"
          />
        </Field.Root>
      {/if}

      <Field.Root invalid={!!nameError}>
        <Field.Label
          >{m.common_name()}
          <span class="font-normal text-muted-foreground">{m.settings_paren_optional()}</span
          ></Field.Label
        >
        <Input
          bind:value={name}
          placeholder={mode === 'kitchen'
            ? m.settings_dev_ph_kitchen()
            : mode === 'captain'
              ? m.settings_dev_ph_captain()
              : m.settings_dev_ph_counter()}
          maxlength={DEVICE_LIMITS.nameMaxLength}
          autocomplete="off"
        />
        <Field.Description>{m.settings_dev_name_hint()}</Field.Description>
        <Field.Error message={nameError} />
      </Field.Root>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={close} disabled={busy}>{m.common_cancel()}</Button>
        <Button onclick={create} loading={busy} disabled={!!nameError}
          >{m.settings_dev_get_code()}</Button
        >
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
