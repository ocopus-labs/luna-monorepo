<script lang="ts">
  import { resetMemberPin, setOwnPin, teamKeys, type TeamMember } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { formatDayKey, dateKey } from '@ocopus/client-core';
  import {
    getRoleRank,
    isWeakPin,
    PIN_LENGTH,
    PIN_PATTERN,
    USER_ROLES,
  } from '@ocopus/domain/browser';
  import { Alert, Button, ConfirmDialog, Dialog, Field, Input, Skeleton, toast } from '@ocopus/ui';
  import { errorCode, teamErrorMessage } from './errors';
  import { displayName } from './format';
  import { pinStatusQuery, refreshTeam, type TeamWorkspace } from './workspace';

  /**
   * The approval PIN (team-brief §5.6, TEAM-FR-52/-53; BE-POS-03/BE-TEAM-28).
   * On your own sheet (MANAGER+): its status and Set / Change, entered twice,
   * masked, 4–6 digits, weak PINs refused. On someone else's (owners): Reset
   * behind a confirm. The PIN is never stored, logged or prefilled.
   */
  interface Props {
    w: TeamWorkspace;
    member: TeamMember;
    own: boolean;
    canReset: boolean;
  }

  let { w, member, own, canReset }: Props = $props();
  const queryClient = useQueryClient();
  const access = $derived(w.page.access);
  const holdsPin = (role: string) => getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER);

  const showOwn = $derived(own && access.pinSet && holdsPin(member.role));
  const showOther = $derived(!own && access.pinStatus && holdsPin(member.role) && !!member.pin);
  const status = createQuery(() => pinStatusQuery(w, showOwn));

  const setOn = (instant: string | null | undefined) =>
    instant ? formatDayKey(dateKey(instant, { timeZone: w.page.timezone })) : '';

  let dialogOpen = $state(false);
  let resetOpen = $state(false);
  let current = $state('');
  let pin = $state('');
  let again = $state('');
  let busy = $state(false);
  let errors = $state<{ current?: string; pin?: string; again?: string; form?: string }>({});
  const changing = $derived(!!status.data?.set);

  $effect(() => {
    if (dialogOpen) {
      current = '';
      pin = '';
      again = '';
      errors = {};
    }
  });

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, PIN_LENGTH.max);

  function validate(): boolean {
    const e: typeof errors = {};
    if (changing && !/^\d{4,8}$/.test(current)) e.current = 'Enter your current PIN.';
    if (!PIN_PATTERN.test(pin)) e.pin = `A PIN is ${PIN_LENGTH.min} to ${PIN_LENGTH.max} digits.`;
    else if (isWeakPin(pin)) e.pin = 'Choose a less predictable PIN.';
    else if (again !== pin) e.again = 'The PINs don’t match.';
    errors = e;
    return Object.keys(e).length === 0;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !validate()) return;
    busy = true;
    try {
      await setOwnPin(w.client, w.page.businessId, pin, changing ? current : undefined);
      dialogOpen = false;
      toast.success(changing ? 'PIN changed' : 'PIN set', {
        description: 'Use it to approve discounts at the till.',
      });
      await queryClient.invalidateQueries({ queryKey: teamKeys.pinStatus(w.page.businessId) });
    } catch (failure) {
      const code = errorCode(failure);
      const text = teamErrorMessage(failure);
      if (code === 'MANAGER_PIN_INVALID') errors = { current: text };
      else if (code === 'MANAGER_PIN_WEAK') errors = { pin: text };
      else errors = { form: text };
    } finally {
      pin = '';
      again = '';
      current = '';
      busy = false;
    }
  }

  async function reset() {
    busy = true;
    try {
      await resetMemberPin(w.client, w.page.businessId, member.id);
      resetOpen = false;
      toast.success(`${displayName(member.user.name)}’s PIN was reset`);
      await refreshTeam(queryClient, w.page.businessId);
    } catch (failure) {
      toast.error(teamErrorMessage(failure));
    } finally {
      busy = false;
    }
  }
</script>

{#if showOwn || showOther}
  <section class="flex flex-col gap-3 border-t px-6 py-5" aria-labelledby="pin-heading">
    <h3 id="pin-heading" class="text-[0.875rem] font-semibold text-foreground">Approval PIN</h3>
    {#if showOwn}
      {#if status.isPending}
        <Skeleton class="h-5 w-48" />
      {:else if status.isError}
        <p class="text-[0.8125rem] text-muted-foreground">
          Couldn’t load your PIN.
          <Button variant="link" class="h-auto p-0" onclick={() => status.refetch()}>Retry</Button>
        </p>
      {:else}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-[0.8125rem] text-muted-foreground">
            {#if status.data?.locked}
              Locked after too many wrong PINs. Try again in 15 minutes, or ask an owner to reset
              it.
            {:else if status.data?.set}
              PIN set on {setOn(status.data.setAt)}.
            {:else}
              No PIN: you can’t approve discounts at the till.
            {/if}
          </p>
          <Button
            variant="outline"
            size="sm"
            onclick={() => (dialogOpen = true)}
            disabled={access.graceReadOnly}
          >
            {status.data?.set ? 'Change PIN' : 'Set PIN'}
          </Button>
        </div>
      {/if}
    {:else if member.pin}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-[0.8125rem] text-muted-foreground">
          {#if member.pin.set}
            PIN set on {setOn(member.pin.setAt)}{member.pin.locked ? ' · locked' : ''}.
          {:else}
            No PIN yet.
          {/if}
        </p>
        {#if canReset && member.pin.set}
          <Button
            variant="outline"
            size="sm"
            onclick={() => (resetOpen = true)}
            disabled={access.graceReadOnly}>Reset PIN</Button
          >
        {/if}
      </div>
    {/if}
  </section>
{/if}

<Dialog.Root bind:open={dialogOpen}>
  <Dialog.Content class="w-[min(26rem,calc(100%-2rem))]">
    <form class="flex flex-col gap-5" onsubmit={save} novalidate autocomplete="off">
      <Dialog.Header>
        <Dialog.Title>{changing ? 'Change your PIN' : 'Set your approval PIN'}</Dialog.Title>
        <Dialog.Description
          >{PIN_LENGTH.min} to {PIN_LENGTH.max} digits. You enter it on the till to approve discounts.</Dialog.Description
        >
      </Dialog.Header>
      {#if changing}
        <Field.Root invalid={!!errors.current}>
          <Field.Label>Current PIN</Field.Label>
          <Input
            type="password"
            inputmode="numeric"
            autocomplete="current-password"
            maxlength={8}
            value={current}
            oninput={(e) => (current = e.currentTarget.value.replace(/\D/g, '').slice(0, 8))}
          />
          {#if errors.current}<Field.Error>{errors.current}</Field.Error>{/if}
        </Field.Root>
      {/if}
      <Field.Root invalid={!!errors.pin}>
        <Field.Label>New PIN</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="new-password"
          maxlength={PIN_LENGTH.max}
          value={pin}
          oninput={(e) => (pin = digits(e.currentTarget.value))}
        />
        {#if errors.pin}<Field.Error>{errors.pin}</Field.Error>{:else}<Field.Description
            >Not 1111 or 1234: pick digits that aren’t a run.</Field.Description
          >{/if}
      </Field.Root>
      <Field.Root invalid={!!errors.again}>
        <Field.Label>New PIN again</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="new-password"
          maxlength={PIN_LENGTH.max}
          value={again}
          oninput={(e) => (again = digits(e.currentTarget.value))}
        />
        {#if errors.again}<Field.Error>{errors.again}</Field.Error>{/if}
      </Field.Root>
      {#if errors.form}<Alert tone="destructive">{errors.form}</Alert>{/if}
      <Dialog.Footer class="flex-row gap-2 sm:justify-end">
        <Button
          type="button"
          variant="outline"
          class="max-sm:flex-1"
          onclick={() => (dialogOpen = false)}>Cancel</Button
        >
        <Button type="submit" class="max-sm:flex-1" loading={busy}
          >{changing ? 'Change PIN' : 'Set PIN'}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={resetOpen}
  title="Reset {displayName(member.user.name)}’s PIN?"
  description="{displayName(member.user.name)} must set a new PIN before approving discounts."
  confirmLabel="Reset PIN"
  tone="destructive"
  {busy}
  onConfirm={reset}
/>
