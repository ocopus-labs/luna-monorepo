<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    if (changing && !/^\d{4,8}$/.test(current)) e.current = m.team_pin_err_current();
    if (!PIN_PATTERN.test(pin)) e.pin = m.team_pin_err_length({ min: PIN_LENGTH.min, max: PIN_LENGTH.max });
    else if (isWeakPin(pin)) e.pin = m.team_err_pin_weak();
    else if (again !== pin) e.again = m.team_pin_err_match();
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
      toast.success(changing ? m.team_pin_changed() : m.team_pin_set_toast(), {
        description: m.team_pin_toast_desc(),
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
      toast.success(m.team_pin_reset_toast({ name: displayName(member.user.name) }));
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
    <h3 id="pin-heading" class="text-[0.875rem] font-semibold text-foreground">{m.team_pin_heading()}</h3>
    {#if showOwn}
      {#if status.isPending}
        <Skeleton class="h-5 w-48" />
      {:else if status.isError}
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.team_pin_load_error()}
          <Button variant="link" class="h-auto p-0" onclick={() => status.refetch()}>{m.common_retry()}</Button>
        </p>
      {:else}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-[0.8125rem] text-muted-foreground">
            {#if status.data?.locked}
              {m.team_pin_locked()}
            {:else if status.data?.set}
              {m.team_pin_set_on({ date: setOn(status.data.setAt) })}
            {:else}
              {m.team_pin_none_own()}
            {/if}
          </p>
          <Button
            variant="outline"
            size="sm"
            onclick={() => (dialogOpen = true)}
            disabled={access.graceReadOnly}
          >
            {status.data?.set ? m.team_pin_change() : m.team_pin_set()}
          </Button>
        </div>
      {/if}
    {:else if member.pin}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-[0.8125rem] text-muted-foreground">
          {#if member.pin.set}
            {member.pin.locked
              ? m.team_pin_set_on_locked({ date: setOn(member.pin.setAt) })
              : m.team_pin_set_on({ date: setOn(member.pin.setAt) })}
          {:else}
            {m.team_pin_none_yet()}
          {/if}
        </p>
        {#if canReset && member.pin.set}
          <Button
            variant="outline"
            size="sm"
            onclick={() => (resetOpen = true)}
            disabled={access.graceReadOnly}>{m.team_pin_reset()}</Button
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
        <Dialog.Title>{changing ? m.team_pin_change_title() : m.team_pin_set_title()}</Dialog.Title>
        <Dialog.Description
          >{m.team_pin_dialog_desc({ min: PIN_LENGTH.min, max: PIN_LENGTH.max })}</Dialog.Description
        >
      </Dialog.Header>
      {#if changing}
        <Field.Root invalid={!!errors.current}>
          <Field.Label>{m.team_pin_current()}</Field.Label>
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
        <Field.Label>{m.team_pin_new()}</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="new-password"
          maxlength={PIN_LENGTH.max}
          value={pin}
          oninput={(e) => (pin = digits(e.currentTarget.value))}
        />
        {#if errors.pin}<Field.Error>{errors.pin}</Field.Error>{:else}<Field.Description
            >{m.team_pin_hint()}</Field.Description
          >{/if}
      </Field.Root>
      <Field.Root invalid={!!errors.again}>
        <Field.Label>{m.team_pin_again()}</Field.Label>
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
          onclick={() => (dialogOpen = false)}>{m.common_cancel()}</Button
        >
        <Button type="submit" class="max-sm:flex-1" loading={busy}
          >{changing ? m.team_pin_change() : m.team_pin_set()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={resetOpen}
  title={m.team_pin_reset_title({ name: displayName(member.user.name) })}
  description={m.team_pin_reset_desc({ name: displayName(member.user.name) })}
  confirmLabel={m.team_pin_reset()}
  tone="destructive"
  {busy}
  onConfirm={reset}
/>
