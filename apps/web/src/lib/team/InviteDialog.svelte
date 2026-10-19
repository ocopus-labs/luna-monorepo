<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { inviteMember, teamKeys } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    getRolePermissions,
    TEAM_TEXT_MAX,
    type AssignableRole,
    type UserRole,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Icon,
    Input,
    RadioGroup,
    Skeleton,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { errorCode, teamErrorMessage } from './errors';
  import { roleDescription, roleLabel } from './format';
  import PermissionGroups from './PermissionGroups.svelte';
  import { permissionGroups, permissionLabeller } from './permissions';
  import { permissionTreeQuery, refreshTeam, type TeamWorkspace } from './workspace';

  /**
   * Invite by email (team-brief §5.4, TEAM-FR-19..21; D3, D12). Email, a role
   * as radio cards with the role's one-line description (managers see Staff
   * only), an optional message and a collapsed "Customise access". New and
   * existing accounts get the same accept link; the dialog says "Invitation
   * sent" either way. Every refusal is shown inline and keeps the dialog open.
   */
  interface Props {
    open: boolean;
    w: TeamWorkspace;
  }

  let { open = $bindable(false), w }: Props = $props();
  const queryClient = useQueryClient();
  const access = $derived(w.page.access);

  const roles = $derived<AssignableRole[]>([...access.assignableRoles]);
  let email = $state('');
  let role = $state<string>('staff');
  let message = $state('');
  let customise = $state(false);
  let busy = $state(false);
  let errors = $state<{ email?: string; role?: string; form?: string; plan?: boolean }>({});
  let emailRef = $state<HTMLInputElement | null>(null);

  const tree = createQuery(() => ({
    ...permissionTreeQuery(w),
    enabled: open && access.permissionTree && customise,
  }));
  const groups = $derived(tree.data ? permissionGroups(tree.data, role) : []);
  // What the inviter can hand out: their role's defaults (the API checks their effective set).
  const grantable = $derived(new Set(getRolePermissions(access.role as UserRole)));

  $effect(() => {
    if (open) {
      email = '';
      role = roles.includes('staff') ? 'staff' : (roles[0] ?? 'staff');
      message = '';
      customise = false;
      errors = {};
    }
  });

  // A new role starts from its defaults, limited to what the inviter holds.
  let selected = $derived(getRolePermissions(role as UserRole).filter((p) => grantable.has(p)));

  const options = $derived(
    roles.map((r) => ({ value: r, label: roleLabel(r), description: roleDescription(r) })),
  );
  const defaults = $derived(getRolePermissions(role as UserRole));
  const narrowed = $derived(customise && selected.length < defaults.length);

  function validate(): boolean {
    const e: typeof errors = {};
    const value = email.trim().toLowerCase();
    if (!value) e.email = m.team_invite_err_email_empty();
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) e.email = m.team_invite_err_email_invalid();
    if (customise && selected.length === 0)
      e.form = m.team_invite_err_none_on();
    errors = e;
    if (e.email) emailRef?.focus();
    return Object.keys(e).length === 0;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !validate()) return;
    busy = true;
    const to = email.trim().toLowerCase();
    try {
      await inviteMember(w.client, w.page.businessId, {
        email: to,
        role: role as AssignableRole,
        ...(narrowed ? { customPermissions: [...selected] } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
      });
      toast.success(m.team_invite_sent_toast({ email: to }), {
        description: m.team_invite_sent_desc(),
      });
      open = false;
      await refreshTeam(queryClient, w.page.businessId);
      void queryClient.invalidateQueries({ queryKey: teamKeys.invitations(w.page.businessId) });
      void goto('?view=invites', { replaceState: true, keepFocus: true, noScroll: true });
    } catch (failure) {
      const code = errorCode(failure);
      const text = teamErrorMessage(failure, {
        role,
        permissionLabel: permissionLabeller(tree.data),
      });
      if (code === 'TEAM_ALREADY_MEMBER' || code === 'TEAM_INVITATION_EXISTS')
        errors = { email: text };
      else if (code === 'TEAM_ROLE_ESCALATION' || code === 'TEAM_FRANCHISE_OUTRANKS')
        errors = { role: text };
      else if (code === 'PLAN_LIMIT_REACHED') errors = { form: text, plan: true };
      else errors = { form: text };
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="flex max-h-[calc(100dvh-2rem)] w-[min(35rem,calc(100%-2rem))] flex-col gap-0 p-0"
  >
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={submit} novalidate>
      <Dialog.Header class="px-6 pt-6 pb-2">
        <Dialog.Title>{m.team_invite_title({ business: w.page.businessName })}</Dialog.Title>
        <Dialog.Description
          >{m.team_invite_desc()}</Dialog.Description
        >
      </Dialog.Header>
      <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-4">
        <Field.Root invalid={!!errors.email}>
          <Field.Label>{m.team_invite_email()}</Field.Label>
          <Input
            bind:ref={emailRef}
            bind:value={email}
            type="email"
            inputmode="email"
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            placeholder={m.team_invite_email_placeholder()}
            maxlength={254}
          />
          {#if errors.email}<Field.Error>{errors.email}</Field.Error>{/if}
        </Field.Root>

        <Field.Root invalid={!!errors.role}>
          <Field.Label>{m.team_invite_role()}</Field.Label>
          {#if options.length === 1}
            <Field.Description
              >{m.team_invite_role_hint()}</Field.Description
            >
          {/if}
          <RadioGroup bind:value={role} {options} variant="card" />
          {#if errors.role}<Field.Error>{errors.role}</Field.Error>{/if}
        </Field.Root>

        <Field.Root>
          <Field.Label
            >{m.team_invite_message()}
            <span class="font-normal text-muted-foreground">{m.team_optional_paren()}</span></Field.Label
          >
          <Textarea
            bind:value={message}
            rows={3}
            maxlength={TEAM_TEXT_MAX}
            placeholder={m.team_invite_message_placeholder()}
          />
        </Field.Root>

        {#if access.permissionTree}
          <div class="flex flex-col gap-4 border-t pt-4">
            <Button
              type="button"
              variant="ghost"
              class="-mx-3 justify-between"
              aria-expanded={customise}
              onclick={() => (customise = !customise)}
            >
              <span class="flex flex-col items-start">
                <span class="text-[0.875rem] font-medium text-foreground">{m.team_invite_customise()}</span>
                <span class="text-[0.75rem] font-normal text-muted-foreground">
                  {narrowed
                    ? m.team_invite_customise_some({
                        selected: selected.length,
                        total: defaults.length,
                        role: roleLabel(role),
                      })
                    : m.team_invite_customise_all({ role: roleLabel(role) })}
                </span>
              </span>
              <Icon name={customise ? 'chevron-down' : 'chevron-right'} size={16} />
            </Button>
            {#if customise}
              {#if tree.isPending}
                <div class="flex flex-col gap-3">
                  {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-12 w-full" />{/each}
                </div>
              {:else if tree.isError}
                <Alert tone="destructive" title={m.team_perm_load_error()}>
                  {#snippet actions()}<Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onclick={() => tree.refetch()}>{m.common_retry()}</Button
                    >{/snippet}
                </Alert>
              {:else}
                <PermissionGroups
                  {groups}
                  {selected}
                  {grantable}
                  onToggle={(key, on) =>
                    (selected = on
                      ? [...new Set([...selected, key])]
                      : selected.filter((k) => k !== key))}
                />
              {/if}
            {/if}
          </div>
        {/if}

        {#if errors.form}
          <Alert tone="destructive">
            {errors.form}
            {#snippet actions()}
              {#if errors.plan && access.ownerPath}
                <Button href="/dashboard/billing" variant="outline" size="sm">{m.team_upgrade_plan()}</Button>
              {/if}
            {/snippet}
          </Alert>
        {/if}
      </div>
      <Dialog.Footer class="flex-row gap-2 border-t px-6 py-4 sm:justify-end">
        <Button type="button" variant="outline" class="max-sm:flex-1" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" class="max-sm:flex-1" loading={busy}>{m.team_invite_send()}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
