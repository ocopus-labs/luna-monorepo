<script lang="ts">
  import {
    offlinePinErrorCode,
    registerDevicePin,
    removeDevicePin,
    toPresentedError,
  } from '@ocopus/client-core';
  import { OFFLINE_PIN_LENGTH, offlinePinProblem } from '@ocopus/domain/browser';
  import type { OfflineWriteGate } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    Checkbox,
    ConfirmDialog,
    Field,
    Icon,
    Input,
    StatusBadge,
    toast,
  } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import AccountShell from '$lib/account/AccountShell.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { appLock } from '$lib/device/app-lock.svelte';
  import { publicEnv } from '$lib/env';
  import { devicePinsAvailable } from '$lib/offline/pin-bridge';
  import { offlineWrite } from '$lib/offline/write-gate.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Account › This device › Your PIN (OFF-02c, offline-write-brief §6.5).
   *
   * Each person sets their own 6-digit PIN on a device, here, while signed in
   * online. It unlocks the app on this device and, on a shared till, lets
   * them work when the internet is down. The PIN is hashed (Argon2id) and
   * checked by the app itself; it never leaves this device and the server
   * only records *that* this person has one here, so the next offline grant
   * lists them. Five wrong PINs lock it for 15 minutes (five more: until an
   * online sign-in). It goes when they sign out unless they choose to keep
   * it. While someone else has unlocked the app offline, nobody can change
   * the signed-in person's PIN (the app refuses it natively too).
   */
  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const available = $derived(data.app && devicePinsAvailable());

  let pin = $state('');
  let confirm = $state('');
  let keep = $state(false);
  let error = $state<string | null>(null);
  let busy = $state<'save' | 'remove' | 'lock' | 'refresh' | null>(null);
  let editing = $state(false);
  let confirmRemove = $state(false);
  // This page evaluates the gate for the paired business itself (the tenant
  // shell that keeps `offlineWrite.gate` isn't mounted here).
  let gate = $state<OfflineWriteGate | null>(null);
  async function evaluate() {
    if (data.shared) gate = await offlineWrite.evaluate(data.shared.business.id).catch(() => null);
  }

  onMount(() => {
    if (!available) return;
    void appLock.refresh().catch(() => undefined);
    void evaluate();
  });

  const mine = $derived(appLock.status?.users.find((u) => u.userId === data.user.id) ?? null);
  /** Someone else unlocked the app offline: this person's PIN can't be changed now. */
  const otherActive = $derived(!!appLock.activeUser && appLock.activeUser !== data.user.id);
  const showForm = $derived(editing || !mine);
  $effect(() => {
    if (mine && !editing) keep = mine.keep;
  });

  const inGrant = $derived(
    !!gate?.claims?.staff.some((s) => s.uid === data.user.id) ||
      (gate?.ok && gate.staff.uid === data.user.id),
  );
  const grantUntil = $derived.by(() => {
    const exp = gate?.ok ? gate.expiresAt : (gate?.expiresAt ?? null);
    if (!exp) return null;
    try {
      return new Intl.DateTimeFormat('en-IN', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: gate?.claims?.tz,
      }).format(exp);
    } catch {
      return null;
    }
  });

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, OFFLINE_PIN_LENGTH);

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const problem = offlinePinProblem(pin);
    if (problem === 'length') {
      error = `A PIN is ${OFFLINE_PIN_LENGTH} digits.`;
      return;
    }
    if (problem === 'weak') {
      error = 'That PIN is too easy to guess. Avoid repeats and runs like 123456.';
      return;
    }
    if (pin !== confirm) {
      error = 'The two PINs don’t match.';
      return;
    }
    busy = 'save';
    error = null;
    const had = !!mine;
    try {
      await appLock.setPin(data.user.id, pin, keep);
      if (data.shared) {
        try {
          // Only *that* a PIN exists reaches the server; the PIN never does.
          await registerDevicePin(browserStaffClient(), data.shared.deviceId);
        } catch (e) {
          if (!had) await appLock.clearPin(data.user.id).catch(() => undefined);
          throw e;
        }
        await offlineWrite.refreshGrant(data.shared.business.id);
        await evaluate();
      }
      editing = false;
      toast.success(had ? 'PIN changed' : 'PIN set');
    } catch (e) {
      const code = offlinePinErrorCode(e);
      error =
        code === 'PIN_USERS_FULL'
          ? 'This device already holds the most PINs it can. Ask someone who no longer uses it to remove theirs.'
          : code === 'UNKNOWN'
            ? toPresentedError(e).message
            : 'Couldn’t save the PIN. Try again.';
    } finally {
      pin = '';
      confirm = '';
      busy = null;
    }
  }

  async function remove() {
    busy = 'remove';
    try {
      await appLock.clearPin(data.user.id);
      if (data.shared) {
        await removeDevicePin(browserStaffClient(), data.shared.deviceId).catch(() => undefined);
        await offlineWrite.refreshGrant(data.shared.business.id);
        await evaluate();
      }
      toast.success('PIN removed from this device');
    } catch {
      toast.error('Couldn’t remove the PIN. Try again.');
    } finally {
      busy = null;
    }
  }

  async function lockNow() {
    busy = 'lock';
    try {
      await appLock.lockNow();
    } finally {
      busy = null;
    }
  }

  async function refreshGrant() {
    if (!data.shared) return;
    busy = 'refresh';
    try {
      const res = await offlineWrite.refreshGrant(data.shared.business.id);
      await evaluate();
      if (res?.kind === 'refused' && res.code === 'OFFLINE_GRANT_DISABLED') {
        toast.info('Offline mode is turned off for this business');
      } else if (res?.kind !== 'stored') {
        toast.error('Couldn’t refresh offline access. Check the connection and try again.');
      }
    } finally {
      busy = null;
    }
  }
</script>

<svelte:head><title>Your PIN · This device · {appName}</title></svelte:head>

<AccountShell user={data.user} deletion={data.deletion}>
  <a
    href="/dashboard/device"
    class="-mt-2 mb-4 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md text-sm font-medium text-muted-foreground hover:text-foreground"
  >
    <Icon name="arrow-left" size={16} />This device
  </a>

  <PageHeader
    title="Your PIN"
    lead="Unlocks {appName} on this device for you, also without the internet. It never leaves this device."
  />

  {#if !available}
    <StateNotice
      icon="lock"
      title="Device PINs are part of the {appName} app"
      body="On a till or kitchen screen, install the app: each person sets their own PIN there, and it keeps working when the internet drops."
    />
  {:else}
    <SettingsSection
      id="pin"
      title="PIN"
      description="{OFFLINE_PIN_LENGTH} digits, just for you. Don’t reuse a bank or phone PIN."
    >
      {#snippet aside()}
        {#if mine}<StatusBadge tone="success" label="Set" />{/if}
      {/snippet}

      <p class="sr-only" role="status" aria-live="assertive">{error ?? ''}</p>
      {#if otherActive}
        <Alert tone="warning" title="Someone else is using the app offline">
          Your PIN can only be changed once you’re back in, online or with your own PIN.
        </Alert>
      {:else if mine && !showForm}
        <div class="flex items-start gap-3">
          <Icon name="lock" class="mt-0.5 shrink-0 text-muted-foreground" />
          <p class="text-sm text-pretty text-muted-foreground">
            {mine.keep
              ? 'Kept on this device after you sign out.'
              : 'Removed from this device when you sign out.'}
            Five wrong PINs lock it for 15 minutes; five more, until you sign in online.
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button size="touch" variant="outline" onclick={() => (editing = true)}>Change PIN</Button
          >
          <Button size="touch" variant="outline" onclick={lockNow} loading={busy === 'lock'}>
            <Icon name="lock" size={20} />Lock now
          </Button>
          <Button
            size="touch"
            variant="ghost"
            onclick={() => (confirmRemove = true)}
            loading={busy === 'remove'}>Remove PIN</Button
          >
        </div>
      {:else}
        <form class="flex max-w-sm flex-col gap-5" onsubmit={save} novalidate autocomplete="off">
          <Field.Root required invalid={!!error}>
            <Field.Label>{mine ? 'New PIN' : 'PIN'}</Field.Label>
            <Input
              type="password"
              inputmode="numeric"
              autocomplete="off"
              data-1p-ignore
              data-lpignore="true"
              maxlength={OFFLINE_PIN_LENGTH}
              bind:value={pin}
              oninput={(e) => (pin = digits(e.currentTarget.value))}
              class="h-12 text-lg tracking-[0.4em]"
            />
          </Field.Root>
          <Field.Root required invalid={!!error}>
            <Field.Label>Type it again</Field.Label>
            <Input
              type="password"
              inputmode="numeric"
              autocomplete="off"
              data-1p-ignore
              data-lpignore="true"
              maxlength={OFFLINE_PIN_LENGTH}
              bind:value={confirm}
              oninput={(e) => (confirm = digits(e.currentTarget.value))}
              class="h-12 text-lg tracking-[0.4em]"
            />
            {#if error}<Field.Error message={error} />{/if}
          </Field.Root>
          <Field.Root orientation="horizontal" class="min-h-12 flex-nowrap items-start gap-3">
            <Checkbox checked={keep} onCheckedChange={(v) => (keep = v === true)} class="mt-0.5" />
            <div class="flex min-w-0 flex-col">
              <Field.Label class="text-sm font-normal text-foreground"
                >Keep my PIN on this device after I sign out</Field.Label
              >
              <Field.Description>
                So you can unlock it offline even after someone else signs in here.
              </Field.Description>
            </div>
          </Field.Root>
          <div class="flex flex-wrap gap-2">
            <Button type="submit" size="touch" loading={busy === 'save'}>Save PIN</Button>
            {#if mine}
              <Button size="touch" variant="ghost" onclick={() => (editing = false)}>Cancel</Button>
            {/if}
          </div>
        </form>
      {/if}
    </SettingsSection>

    <ConfirmDialog
      bind:open={confirmRemove}
      title="Remove your PIN from this device?"
      description="You won’t be able to unlock this device offline until you set a new one."
      confirmLabel="Remove PIN"
      tone="destructive"
      onConfirm={() => {
        confirmRemove = false;
        void remove();
      }}
    />

    {#if data.shared}
      <SettingsSection
        id="offline"
        title="Working offline"
        description="On this shared device, people with a PIN here can keep working while the internet is down, for as long as the owner allows."
      >
        {#if !mine}
          <p class="text-sm text-pretty text-muted-foreground">
            Set your PIN above to be able to unlock this device offline.
          </p>
        {:else if gate?.ok || (inGrant && gate && !gate.ok && gate.reason !== 'grant-expired')}
          <div class="flex items-start gap-3">
            <Icon name="wifi-off" class="mt-0.5 shrink-0 text-muted-foreground" />
            <p class="text-sm text-pretty text-muted-foreground" data-offline-access="ready">
              You can unlock this device offline{grantUntil ? ` until ${grantUntil}` : ''}. It
              renews by itself every time the device is online.
            </p>
          </div>
        {:else if offlineWrite.lastRefresh?.kind === 'refused' && offlineWrite.lastRefresh.code === 'OFFLINE_GRANT_DISABLED'}
          <Alert tone="info"
            >Offline mode is turned off for this business in Settings › Offline.</Alert
          >
        {:else}
          <p class="text-sm text-pretty text-muted-foreground" data-offline-access="pending">
            Not ready yet. It updates when the device is online.
          </p>
        {/if}
        <Button
          size="touch"
          variant="outline"
          class="self-start"
          onclick={refreshGrant}
          loading={busy === 'refresh'}
        >
          <Icon name="refresh" size={20} />Refresh now
        </Button>
      </SettingsSection>
    {:else}
      <!-- OFF-04b: an owner's or manager's own device sells offline too. -->
      <SettingsSection
        id="offline"
        title="Working offline"
        description="On your own device, owners and managers can keep selling while the internet is down, for as long as the owner allows. Staff see what the device saved, read only."
      >
        <div class="flex items-start gap-3">
          <Icon name="wifi-off" class="mt-0.5 shrink-0 text-muted-foreground" />
          <p class="text-sm text-pretty text-muted-foreground" data-offline-access="personal">
            {mine
              ? 'It turns on by itself when you open a business where you are an owner or manager and offline selling is on. Unlock with this PIN when the internet is down.'
              : 'Set your PIN above first. Offline, you unlock with it.'}
          </p>
        </div>
      </SettingsSection>
    {/if}
  {/if}
</AccountShell>
