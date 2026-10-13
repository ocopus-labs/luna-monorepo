<script lang="ts" module>
  import type { TeamMember } from '@ocopus/client-core';

  export type MemberActionKind = 'suspend' | 'reactivate' | 'remove' | 'leave' | 'role';
  export interface PendingAction {
    readonly kind: MemberActionKind;
    readonly member: TeamMember;
    /** The new role, for `role`. */
    readonly role?: 'manager' | 'staff' | 'accountant';
  }
</script>

<script lang="ts">
  import {
    changeMemberRole,
    leaveBusiness,
    reactivateMember,
    removeMember,
    suspendMember,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { TEAM_TEXT_MAX } from '@ocopus/domain/browser';
  import { Alert, ConfirmDialog, Field, Textarea, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { teamErrorMessage } from './errors';
  import { displayName, roleLabel } from './format';
  import { refreshTeam, type TeamWorkspace } from './workspace';

  /**
   * Suspend, reactivate, remove, leave and role change, each behind a
   * confirm that says what happens (team-brief §5.5; D11). The result patches
   * the views by refetching every team query (TEAM-FR-07). Refusals show in
   * the dialog, which stays open.
   */
  interface Props {
    w: TeamWorkspace;
    action: PendingAction | null;
    /** Upcoming rostered shifts, when known (scheduling). */
    upcomingShifts?: number | null;
    onDone?: (kind: MemberActionKind) => void;
  }

  let { w, action = $bindable(null), upcomingShifts = null, onDone }: Props = $props();
  const queryClient = useQueryClient();
  const asOwner = $derived(w.page.access.ownerPath);

  let busy = $state(false);
  let reason = $state('');
  let error = $state<string | null>(null);
  let open = $state(false);

  $effect(() => {
    open = action !== null;
    if (action) {
      reason = '';
      error = null;
    }
  });

  const name = $derived(
    action ? displayName(action.member.user.name, action.member.user.email) : '',
  );
  const first = $derived(name.split(' ')[0] ?? name);

  const copy = $derived.by(() => {
    if (!action) return { title: '', body: '', confirm: '', tone: 'primary' as const };
    switch (action.kind) {
      case 'suspend':
        return {
          title: `Suspend ${name}?`,
          body: `${first} can’t sign in to ${w.page.businessName} until reactivated. If they’re clocked in, their shift is closed now. Their approval PIN stops working.`,
          confirm: 'Suspend',
          tone: 'destructive' as const,
        };
      case 'reactivate':
        return {
          title: `Reactivate ${name}?`,
          body: `${first} can sign in again with the same role and access as before.`,
          confirm: 'Reactivate',
          tone: 'primary' as const,
        };
      case 'remove':
        return {
          title: `Remove ${name} from the team?`,
          body: `${first} loses access. ${upcomingShifts ? `Their ${upcomingShifts} upcoming shift${upcomingShifts === 1 ? ' is' : 's are'} cancelled. ` : 'Upcoming shifts are cancelled. '}Past shifts, leave and clock history are kept.`,
          confirm: 'Remove',
          tone: 'destructive' as const,
        };
      case 'leave':
        return {
          title: `Leave ${w.page.businessName}?`,
          body: `You’ll lose access to ${w.page.businessName}. Your past shifts stay on its records.`,
          confirm: 'Leave business',
          tone: 'destructive' as const,
        };
      case 'role':
        return {
          title: `Make ${name} ${action.role === 'accountant' ? 'an' : 'a'} ${roleLabel(action.role ?? '')}?`,
          body: `Their access resets to the ${roleLabel(action.role ?? '')} defaults. You can narrow it afterwards.`,
          confirm: 'Change role',
          tone: 'primary' as const,
        };
    }
  });

  async function confirm() {
    if (!action || busy) return;
    busy = true;
    error = null;
    const { kind, member } = action;
    try {
      if (kind === 'suspend') {
        await suspendMember(
          w.client,
          w.page.businessId,
          member.id,
          reason.trim() || undefined,
          asOwner,
        );
        toast.success(`${name} suspended`);
      } else if (kind === 'reactivate') {
        await reactivateMember(w.client, w.page.businessId, member.id, asOwner);
        toast.success(`${name} reactivated`);
      } else if (kind === 'remove') {
        await removeMember(w.client, w.page.businessId, member.id);
        toast.success(`${name} removed from the team`);
      } else if (kind === 'leave') {
        await leaveBusiness(w.client, w.page.businessId);
        toast.success(`You left ${w.page.businessName}`);
        action = null;
        await goto('/dashboard', { invalidateAll: true });
        return;
      } else if (kind === 'role' && action.role) {
        await changeMemberRole(w.client, w.page.businessId, member.id, action.role, asOwner);
        toast.success(
          `${name} is now ${action.role === 'accountant' ? 'an' : 'a'} ${roleLabel(action.role)}`,
        );
      }
      action = null;
      await refreshTeam(queryClient, w.page.businessId);
      onDone?.(kind);
    } catch (failure) {
      error = teamErrorMessage(failure, { role: action?.role });
      void refreshTeam(queryClient, w.page.businessId);
    } finally {
      busy = false;
    }
  }
</script>

<ConfirmDialog
  bind:open
  title={copy.title}
  description={copy.body}
  confirmLabel={copy.confirm}
  tone={copy.tone}
  {busy}
  onConfirm={confirm}
  onCancel={() => (action = null)}
>
  {#if action?.kind === 'suspend'}
    <Field.Root>
      <Field.Label
        >Reason <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
      >
      <Textarea bind:value={reason} rows={2} maxlength={TEAM_TEXT_MAX} />
    </Field.Root>
  {/if}
  {#if error}<Alert tone="destructive">{error}</Alert>{/if}
</ConfirmDialog>
