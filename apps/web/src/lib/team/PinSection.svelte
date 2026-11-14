<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { resetMemberPin, teamKeys, type TeamMember } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { formatDayKey, dateKey } from '@ocopus/client-core';
  import { getRoleRank, USER_ROLES } from '@ocopus/domain/browser';
  import { Button, ConfirmDialog, Skeleton, toast } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import SetOwnPinDialog from './SetOwnPinDialog.svelte';
  import { displayName } from './format';
  import { pinStatusQuery, refreshTeam, type TeamWorkspace } from './workspace';

  /**
   * The approval PIN (team-brief §5.6, TEAM-FR-52/-53; BE-POS-03/BE-TEAM-28).
   * On your own sheet (MANAGER+): its status and Set / Change
   * (`SetOwnPinDialog`). On someone else's (owners): Reset behind a confirm.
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
  let busy = $state(false);
  const changing = $derived(!!status.data?.set);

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
    <h3 id="pin-heading" class="text-[0.875rem] font-semibold text-foreground">
      {m.team_pin_heading()}
    </h3>
    {#if showOwn}
      {#if status.isPending}
        <Skeleton class="h-5 w-48" />
      {:else if status.isError}
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.team_pin_load_error()}
          <Button variant="link" class="h-auto p-0" onclick={() => status.refetch()}
            >{m.common_retry()}</Button
          >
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

<SetOwnPinDialog
  bind:open={dialogOpen}
  client={w.client}
  businessId={w.page.businessId}
  {changing}
  onSaved={() => queryClient.invalidateQueries({ queryKey: teamKeys.pinStatus(w.page.businessId) })}
/>

<ConfirmDialog
  bind:open={resetOpen}
  title={m.team_pin_reset_title({ name: displayName(member.user.name) })}
  description={m.team_pin_reset_desc({ name: displayName(member.user.name) })}
  confirmLabel={m.team_pin_reset()}
  tone="destructive"
  {busy}
  onConfirm={reset}
/>
