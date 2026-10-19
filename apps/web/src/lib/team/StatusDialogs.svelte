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
  import { m } from '@ocopus/i18n/messages';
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
          title: m.team_suspend_title({ name }),
          body: m.team_suspend_body({ first, business: w.page.businessName }),
          confirm: m.team_suspend(),
          tone: 'destructive' as const,
        };
      case 'reactivate':
        return {
          title: m.team_reactivate_title({ name }),
          body: m.team_reactivate_body({ first }),
          confirm: m.team_reactivate(),
          tone: 'primary' as const,
        };
      case 'remove':
        return {
          title: m.team_remove_title({ name }),
          body: upcomingShifts
            ? m.team_remove_body_count({ first, count: upcomingShifts })
            : m.team_remove_body({ first }),
          confirm: m.common_remove(),
          tone: 'destructive' as const,
        };
      case 'leave':
        return {
          title: m.team_leave_business_title({ business: w.page.businessName }),
          body: m.team_leave_business_body({ business: w.page.businessName }),
          confirm: m.team_leave_business(),
          tone: 'destructive' as const,
        };
      case 'role':
        return {
          title:
            action.role === 'accountant'
              ? m.team_role_make_title_an({ name, role: roleLabel(action.role ?? '') })
              : m.team_role_make_title({ name, role: roleLabel(action.role ?? '') }),
          body: m.team_role_make_body({ role: roleLabel(action.role ?? '') }),
          confirm: m.team_role_change(),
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
        toast.success(m.team_suspended_toast({ name }));
      } else if (kind === 'reactivate') {
        await reactivateMember(w.client, w.page.businessId, member.id, asOwner);
        toast.success(m.team_reactivated_toast({ name }));
      } else if (kind === 'remove') {
        await removeMember(w.client, w.page.businessId, member.id);
        toast.success(m.team_removed_toast({ name }));
      } else if (kind === 'leave') {
        await leaveBusiness(w.client, w.page.businessId);
        toast.success(m.team_left_toast({ business: w.page.businessName }));
        action = null;
        await goto('/dashboard', { invalidateAll: true });
        return;
      } else if (kind === 'role' && action.role) {
        await changeMemberRole(w.client, w.page.businessId, member.id, action.role, asOwner);
        toast.success(
          action.role === 'accountant'
            ? m.team_role_now_an({ name, role: roleLabel(action.role) })
            : m.team_role_now({ name, role: roleLabel(action.role) }),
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
        >{m.common_reason()}
        <span class="font-normal text-muted-foreground">{m.team_optional_paren()}</span></Field.Label
      >
      <Textarea bind:value={reason} rows={2} maxlength={TEAM_TEXT_MAX} />
    </Field.Root>
  {/if}
  {#if error}<Alert tone="destructive">{error}</Alert>{/if}
</ConfirmDialog>
