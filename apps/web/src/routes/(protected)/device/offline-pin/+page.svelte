<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    offlinePinErrorCode,
    registerDevicePin,
    removeDevicePin,
    toPresentedError,
    uiDateLocale,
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
    PageHeader,
    SettingsGroup,
    StatusBadge,
    toast,
  } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import AccountShell from '$lib/account/AccountShell.svelte';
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
      return new Intl.DateTimeFormat(uiDateLocale(), {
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
      error = m.device_pin_length({ length: OFFLINE_PIN_LENGTH });
      return;
    }
    if (problem === 'weak') {
      error = m.device_pin_weak();
      return;
    }
    if (pin !== confirm) {
      error = m.device_pin_mismatch();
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
      toast.success(had ? m.device_pin_changed() : m.device_pin_set());
    } catch (e) {
      const code = offlinePinErrorCode(e);
      error =
        code === 'PIN_USERS_FULL'
          ? m.device_pin_full()
          : code === 'UNKNOWN'
            ? toPresentedError(e).message
            : m.device_pin_save_failed();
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
      toast.success(m.device_pin_removed());
    } catch {
      toast.error(m.device_pin_remove_failed());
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
        toast.info(m.device_pin_offline_disabled());
      } else if (res?.kind !== 'stored') {
        toast.error(m.device_pin_refresh_failed());
      }
    } finally {
      busy = null;
    }
  }
</script>

<svelte:head><title>{m.device_pin_page_title({ app: appName })}</title></svelte:head>

<AccountShell user={data.user} deletion={data.deletion}>
  <a
    href="/dashboard/device"
    class="-mt-2 mb-4 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md text-sm font-medium text-muted-foreground hover:text-foreground"
  >
    <Icon name="arrow-left" size={16} />{m.pwa_section_title()}
  </a>

  <PageHeader
    class="pb-8 sm:pb-10"
    title={m.device_pin_title()}
    description={m.device_pin_lead({ app: appName })}
  />

  {#if !available}
    <StateNotice
      icon="lock"
      title={m.device_pin_app_only_title({ app: appName })}
      body={m.device_pin_app_only_body()}
    />
  {:else}
    <SettingsGroup
      class="pb-8"
      id="pin"
      title="PIN"
      description={m.device_pin_section_description({ length: OFFLINE_PIN_LENGTH })}
    >
      {#snippet aside()}
        {#if mine}<StatusBadge tone="success" label={m.device_pin_set_badge()} />{/if}
      {/snippet}
      <div class="flex min-w-0 flex-col gap-5">
        <p class="sr-only" role="status" aria-live="assertive">{error ?? ''}</p>
        {#if otherActive}
          <Alert tone="warning" title={m.device_pin_other_active_title()}>
            {m.device_pin_other_active_body()}
          </Alert>
        {:else if mine && !showForm}
          <div class="flex items-start gap-3">
            <Icon name="lock" class="mt-0.5 shrink-0 text-muted-foreground" />
            <p class="text-sm text-pretty text-muted-foreground">
              {mine.keep ? m.device_pin_kept() : m.device_pin_not_kept()}
              {m.device_pin_lock_rule()}
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button size="touch" variant="outline" onclick={() => (editing = true)}
              >{m.device_pin_change()}</Button
            >
            <Button size="touch" variant="outline" onclick={lockNow} loading={busy === 'lock'}>
              <Icon name="lock" size={20} />{m.device_pin_lock_now()}
            </Button>
            <Button
              size="touch"
              variant="ghost"
              onclick={() => (confirmRemove = true)}
              loading={busy === 'remove'}>{m.device_pin_remove()}</Button
            >
          </div>
        {:else}
          <form
            class="flex max-w-sm flex-col gap-5"
            onsubmit={save}
            novalidate
            autocomplete="off"
            data-private="pause"
          >
            <Field.Root required invalid={!!error}>
              <Field.Label>{mine ? m.device_pin_new() : 'PIN'}</Field.Label>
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
              <Field.Label>{m.device_pin_again()}</Field.Label>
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
              <Checkbox
                checked={keep}
                onCheckedChange={(v) => (keep = v === true)}
                class="mt-0.5"
              />
              <div class="flex min-w-0 flex-col">
                <Field.Label class="text-sm font-normal text-foreground"
                  >{m.device_pin_keep_label()}</Field.Label
                >
                <Field.Description>
                  {m.device_pin_keep_description()}
                </Field.Description>
              </div>
            </Field.Root>
            <div class="flex flex-wrap gap-2">
              <Button type="submit" size="touch" loading={busy === 'save'}
                >{m.device_pin_save()}</Button
              >
              {#if mine}
                <Button size="touch" variant="ghost" onclick={() => (editing = false)}
                  >{m.common_cancel()}</Button
                >
              {/if}
            </div>
          </form>
        {/if}
      </div>
    </SettingsGroup>

    <ConfirmDialog
      bind:open={confirmRemove}
      title={m.device_pin_remove_title()}
      description={m.device_pin_remove_body()}
      confirmLabel={m.device_pin_remove()}
      tone="destructive"
      onConfirm={() => {
        confirmRemove = false;
        void remove();
      }}
    />

    {#if data.shared}
      <SettingsGroup
        class="pb-8"
        id="offline"
        title={m.device_pin_offline_title()}
        description={m.device_pin_offline_shared_description()}
      >
        <div class="flex min-w-0 flex-col gap-5">
          {#if !mine}
            <p class="text-sm text-pretty text-muted-foreground">
              {m.device_pin_offline_set_first()}
            </p>
          {:else if gate?.ok || (inGrant && gate && !gate.ok && gate.reason !== 'grant-expired')}
            <div class="flex items-start gap-3">
              <Icon name="wifi-off" class="mt-0.5 shrink-0 text-muted-foreground" />
              <p class="text-sm text-pretty text-muted-foreground" data-offline-access="ready">
                {grantUntil
                  ? m.device_pin_offline_ready_until({ time: grantUntil })
                  : m.device_pin_offline_ready()}
              </p>
            </div>
          {:else if offlineWrite.lastRefresh?.kind === 'refused' && offlineWrite.lastRefresh.code === 'OFFLINE_GRANT_DISABLED'}
            <Alert tone="info">{m.device_pin_offline_off()}</Alert>
          {:else}
            <p class="text-sm text-pretty text-muted-foreground" data-offline-access="pending">
              {m.device_pin_offline_pending()}
            </p>
          {/if}
          <Button
            size="touch"
            variant="outline"
            class="self-start"
            onclick={refreshGrant}
            loading={busy === 'refresh'}
          >
            <Icon name="refresh" size={20} />{m.device_pin_refresh_now()}
          </Button>
        </div>
      </SettingsGroup>
    {:else}
      <!-- OFF-04b: an owner's or manager's own device sells offline too. -->
      <SettingsGroup
        class="pb-8"
        id="offline"
        title={m.device_pin_offline_title()}
        description={m.device_pin_offline_personal_description()}
      >
        <div class="flex min-w-0 flex-col gap-5">
          <div class="flex items-start gap-3">
            <Icon name="wifi-off" class="mt-0.5 shrink-0 text-muted-foreground" />
            <p class="text-sm text-pretty text-muted-foreground" data-offline-access="personal">
              {mine ? m.device_pin_personal_on() : m.device_pin_personal_set_first()}
            </p>
          </div>
        </div>
      </SettingsGroup>
    {/if}
  {/if}
</AccountShell>
