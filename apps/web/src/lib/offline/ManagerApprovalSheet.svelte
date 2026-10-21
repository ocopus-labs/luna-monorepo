<script lang="ts">
  import {
    OFFLINE_PIN_LENGTH,
    offlineApprovalOf,
    offlineApproverChoices,
    type OfflineApproval,
  } from '@ocopus/domain/browser';
  import { uiDateLocale } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, Field, Input, Keypad, RadioGroup } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { appLock } from '$lib/device/app-lock.svelte';
  import { offlineOutbox } from './outbox.svelte';
  import { offlineWrite } from './write-gate.svelte';

  /**
   * A manager approves on the cashier's screen (OFF-07, offline-write-brief
   * §9): they pick themselves and type their own device PIN, the one they
   * set on this device while online. The PIN is checked natively (Argon2id)
   * and never leaves the device; it is not the server's till PIN. Whoever is
   * using the till stays the actor; the command records
   * `approval: { approverUserId, method: 'device_pin', at }` inside its
   * signature. Five wrong PINs lock that manager's PIN for 15 minutes.
   *
   * Only people in this device's grant who may approve (MANAGER+ with
   * `approveOffline`) and have a PIN here are listed. Nobody → "Needs a
   * manager online". No money totals are shown (staff money rule).
   */
  interface Props {
    open: boolean;
    /** What is being approved, in a few words ("A 30 % discount on A1-0042"). */
    summary: string;
    onApproved: (approval: OfflineApproval) => void;
    onClose: () => void;
  }
  let { open, summary, onApproved, onClose }: Props = $props();

  const claims = $derived(offlineOutbox.claims);
  const actor = $derived(offlineWrite.gate?.ok ? offlineWrite.gate.staff.uid : null);
  const pinUsers = $derived(appLock.status?.users ?? []);
  const choices = $derived(
    claims
      ? offlineApproverChoices(
          claims,
          actor,
          pinUsers.map((u) => u.userId),
        )
      : [],
  );

  let chosen = $state('');
  let pin = $state('');
  let error = $state<string | null>(null);
  let lockedUntil = $state<number | null>(null);
  let needsOnline = $state(false);
  let busy = $state(false);

  // Fresh PIN state each time the sheet opens (refreshed once, not on every
  // status change: the refresh itself updates the status).
  $effect(() => {
    if (!open) {
      untrack(() => {
        pin = '';
        error = null;
        lockedUntil = null;
        needsOnline = false;
      });
      return;
    }
    untrack(() => void appLock.refresh().catch(() => undefined));
  });
  $effect(() => {
    if (open && !choices.some((c) => c.uid === chosen)) chosen = choices[0]?.uid ?? '';
  });

  const chosenUser = $derived(pinUsers.find((u) => u.userId === chosen) ?? null);
  const chosenNeedsOnline = $derived(needsOnline || chosenUser?.needsOnline === true);
  let now = $state(Date.now());
  const chosenLock = $derived.by(() => {
    const until = lockedUntil ?? chosenUser?.lockedUntil ?? null;
    return until && until > now ? until : null;
  });
  // A lock ends on screen when its time is up (no tap needed), as on the
  // lock screen.
  $effect(() => {
    const until = lockedUntil ?? chosenUser?.lockedUntil ?? null;
    if (!open || !until || until <= now) return;
    const t = setTimeout(
      () => {
        now = Date.now();
        lockedUntil = null;
        void appLock.refresh().catch(() => undefined);
      },
      until - Date.now() + 250,
    );
    return () => clearTimeout(t);
  });

  const at = (ms: number) => {
    try {
      return new Intl.DateTimeFormat(uiDateLocale(), {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(ms);
    } catch {
      return '';
    }
  };

  function pick(uid: string) {
    chosen = uid;
    pin = '';
    error = null;
    lockedUntil = null;
    needsOnline = false;
  }

  async function submit(event?: SubmitEvent) {
    event?.preventDefault();
    if (!chosen || busy) return;
    if (!new RegExp(`^\\d{${OFFLINE_PIN_LENGTH}}$`).test(pin)) {
      error = m.offline_pin_enter({ length: OFFLINE_PIN_LENGTH });
      return;
    }
    busy = true;
    error = null;
    const entered = pin;
    pin = '';
    try {
      const outcome = await appLock.verifyApprover(chosen, entered);
      if (outcome.kind === 'wrong') {
        error =
          outcome.remaining === 1
            ? m.offline_pin_wrong_last()
            : m.offline_pin_wrong_left({ count: outcome.remaining });
        return;
      }
      if (outcome.kind === 'locked-out') {
        now = Date.now();
        lockedUntil = outcome.until;
        // Uploaded as an `audit.event` for the manager (§6.5).
        offlineOutbox.noteLockout(chosen);
        return;
      }
      if (outcome.kind === 'needs-online') {
        needsOnline = true;
        return;
      }
      const approvedAt = appLock.clock?.now ?? Date.now();
      onApproved(offlineApprovalOf(chosen, approvedAt));
    } catch {
      error = m.offline_pin_check_failed();
    } finally {
      busy = false;
    }
  }

  function key(k: string) {
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k !== '00' && pin.length < OFFLINE_PIN_LENGTH) pin += k;
    if (pin.length === OFFLINE_PIN_LENGTH && !busy) void submit();
  }
</script>

<Dialog.Root {open} onOpenChange={(o) => !o && onClose()}>
  <Dialog.Content class="max-w-md" data-manager-approval data-private>
    <Dialog.Header>
      <Dialog.Title>{m.offline_approval_title()}</Dialog.Title>
      <Dialog.Description>{summary}</Dialog.Description>
    </Dialog.Header>
    <p class="sr-only" role="status" aria-live="assertive">{error ?? ''}</p>

    {#if choices.length === 0}
      <div data-approval-none>
        <Alert tone="warning" role="status" title={m.offline_approval_none_title()}>
          {m.offline_approval_none_body()}
        </Alert>
      </div>
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={onClose}>{m.common_close()}</Button>
      </Dialog.Footer>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
        {#if choices.length > 1}
          <RadioGroup
            variant="card"
            value={chosen}
            options={choices.map((c) => ({
              value: c.uid,
              label: c.name || m.offline_approval_manager(),
            }))}
            onValueChange={pick}
            aria-label={m.offline_approval_who()}
          />
        {:else}
          <p class="text-sm text-muted-foreground">
            {choices[0]!.name
              ? m.offline_approval_enters_pin({ name: choices[0]!.name })
              : m.offline_approval_manager_enters_pin()}
          </p>
        {/if}

        {#if chosenNeedsOnline}
          <Alert tone="warning" role="none" title={m.offline_pin_locked_title()}>
            {m.offline_pin_locked_online()}
          </Alert>
        {:else if chosenLock}
          <Alert tone="warning" role="none" title={m.offline_pin_locked_title()}>
            {m.offline_pin_locked_until({ time: at(chosenLock) })}
          </Alert>
        {:else}
          <Field.Root invalid={!!error} required>
            <Field.Label>{m.offline_approval_pin_label()}</Field.Label>
            <Input
              type="password"
              inputmode="numeric"
              autocomplete="off"
              data-1p-ignore
              data-lpignore="true"
              maxlength={OFFLINE_PIN_LENGTH}
              value={pin}
              oninput={(e) =>
                (pin = e.currentTarget.value.replace(/\D/g, '').slice(0, OFFLINE_PIN_LENGTH))}
              class="h-12 text-lg tracking-[0.4em]"
              data-approval-pin
            />
            {#if error}<Field.Error message={error} />{/if}
          </Field.Root>
          <Keypad label="PIN" pin onKey={key} disabled={busy} />
        {/if}
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={onClose}>{m.common_cancel()}</Button>
          <Button
            type="submit"
            size="touch"
            loading={busy}
            disabled={chosenNeedsOnline || !!chosenLock}>{m.offline_approve()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
