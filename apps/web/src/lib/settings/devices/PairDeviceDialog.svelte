<script lang="ts">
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
  import { MODE_OPTIONS, modeLabel } from './present';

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
      ? `Keep it under ${DEVICE_LIMITS.nameMaxLength} characters.`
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
        <Dialog.Title>{paired.name} is paired</Dialog.Title>
        <Dialog.Description>
          It opens as {modeLabel(paired.mode).toLowerCase()}. Anyone on your team can now sign in on
          it with their own account.
        </Dialog.Description>
      </Dialog.Header>
      <div
        class="flex items-center gap-3 rounded-lg bg-success-soft px-4 py-3 text-success-soft-foreground"
      >
        <Icon name="check-circle" size={20} />
        <p class="text-sm font-medium">The device is connected to {ws.name}.</p>
      </div>
      <Dialog.Footer>
        <Button onclick={close}>Done</Button>
      </Dialog.Footer>
    {:else if code}
      <Dialog.Header>
        <Dialog.Title>Enter this code on the device</Dialog.Title>
        <Dialog.Description>
          Scan the QR with the device’s camera to open the app on it, or open the app, choose
          <span class="font-medium text-foreground">Pair with a code</span> and type the code. It works
          once.
        </Dialog.Description>
      </Dialog.Header>

      <div class="flex flex-col items-center gap-5 sm:flex-row sm:items-center sm:gap-6">
        <QrCode
          value={code.qrValue}
          label="Pairing link for code {code.code}"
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
            <p class="text-sm font-medium text-destructive">This code has expired.</p>
          {:else}
            <p class="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
              <Icon name="time" size={16} />
              <span
                >Expires in <span class="font-medium text-foreground tabular-nums"
                  >{formatCountdown(left)}</span
                ></span
              >
            </p>
            <p class="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner label={null} class="size-4" />
              Waiting for the device…
            </p>
          {/if}
          {#if !expired}
            <CopyButton value={code.code} label="Copy code" size="sm" variant="outline" />
          {/if}
        </div>
      </div>

      <p class="text-sm text-muted-foreground">
        It will open as <span class="font-medium text-foreground">{modeLabel(code.mode)}</span
        >{code.name
          ? `, named “${code.name}”. You can change both later.`
          : '. You can change it later.'}
      </p>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        {#if expired}
          <Button variant="outline" onclick={close}>Close</Button>
          <Button onclick={create} loading={busy}>New code</Button>
        {:else}
          <Button variant="outline" onclick={close}>Close</Button>
        {/if}
      </Dialog.Footer>
    {:else}
      <Dialog.Header>
        <Dialog.Title>Pair a device</Dialog.Title>
        <Dialog.Description>
          A till, kitchen screen or waiter phone with the app installed. You’ll get a code to enter
          on it.
        </Dialog.Description>
      </Dialog.Header>

      <Field.Root>
        <Field.Label>What it’s for</Field.Label>
        <RadioGroup
          options={MODE_OPTIONS}
          value={mode}
          onValueChange={(v) => (mode = v as DeviceMode)}
          name="device-mode"
        />
      </Field.Root>

      <Field.Root invalid={!!nameError}>
        <Field.Label
          >Name <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
        >
        <Input
          bind:value={name}
          placeholder={mode === 'kitchen'
            ? 'Kitchen, hot line'
            : mode === 'captain'
              ? 'Waiter phone 2'
              : 'Front counter'}
          maxlength={DEVICE_LIMITS.nameMaxLength}
          autocomplete="off"
        />
        <Field.Description
          >Shown here and on the device. Leave it empty to use the device’s own name.</Field.Description
        >
        <Field.Error message={nameError} />
      </Field.Root>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={close} disabled={busy}>Cancel</Button>
        <Button onclick={create} loading={busy} disabled={!!nameError}>Get a code</Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
