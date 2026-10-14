<script lang="ts">
  import {
    formatDayKey,
    shiftTimesLong,
    formatDuration,
    memberEffectivePermissions,
    permissionsSavePayload,
    saveMemberPermissions,
    type OnDutyEntry,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { getRolePermissions, type UserRole } from '@ocopus/domain/browser';
  import {
    Alert,
    Avatar,
    Badge,
    Button,
    ErrorState,
    Icon,
    Select,
    Sheet,
    Skeleton,
    cn,
    toast,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { teamErrorMessage } from './errors';
  import {
    clockTime,
    dayLabel,
    displayName,
    joinedLabel,
    nextDayMark,
    roleLabel,
    statusMeta,
  } from './format';
  import PermissionGroups from './PermissionGroups.svelte';
  import { permissionGroups, permissionLabeller } from './permissions';
  import PinSection from './PinSection.svelte';
  import { rosterQuery, toneBar, upcomingRange } from './schedule';
  import { memberActions } from './rules';
  import type { PendingAction } from './StatusDialogs.svelte';
  import {
    clockHistoryQuery,
    memberQuery,
    permissionTreeQuery,
    refreshTeam,
    type TeamWorkspace,
  } from './workspace';

  /**
   * One person (team-brief §5.2, `?member=:id`, TEAM-FR-06): header, access
   * (role and "N of M permissions" → the editor), approval PIN, recent
   * attendance (MANAGER+) and the status actions — exactly the ones the API
   * will accept for this actor and target. Sections load and fail on their own.
   */
  interface Props {
    w: TeamWorkspace;
    memberId: string | null;
    activeOwnerCount: number;
    onDuty: OnDutyEntry | null;
    onAction: (action: PendingAction) => void;
    onClose: () => void;
  }

  let { w, memberId, activeOwnerCount, onDuty, onAction, onClose }: Props = $props();
  const queryClient = useQueryClient();
  const access = $derived(w.page.access);
  const tz = $derived(w.page.timezone);

  let open = $derived(!!memberId);

  const member = createQuery(() => memberQuery(w, memberId));
  const m = $derived(member.data ?? null);
  const allowed = $derived(m ? memberActions(access, w.page.userId, m, activeOwnerCount) : null);

  // ── Access editor ──
  let editing = $state(false);
  let selected = $state<string[]>([]);
  let saving = $state(false);
  let saveError = $state<string | null>(null);
  $effect(() => {
    if (!memberId) editing = false;
  });

  const tree = createQuery(() => ({
    ...permissionTreeQuery(w),
    enabled: !!m && !!allowed?.editAccess,
  }));
  const roleDefaults = $derived(m ? getRolePermissions(m.role as UserRole) : []);
  const effective = $derived(
    m && m.permissions ? memberEffectivePermissions(m.role, m.permissions) : null,
  );
  const groups = $derived(tree.data && m ? permissionGroups(tree.data, m.role) : []);
  const grantable = $derived(new Set(getRolePermissions(access.role as UserRole)));
  const payload = $derived(m ? permissionsSavePayload(selected, m.role) : null);

  function startEditing() {
    selected = effective ? [...effective] : [...roleDefaults];
    saveError = null;
    editing = true;
  }

  async function save() {
    if (!m || !payload || saving) return;
    saving = true;
    saveError = null;
    try {
      await saveMemberPermissions(
        w.client,
        w.page.businessId,
        m.id,
        payload,
        access.ownerPath,
        roleDefaults,
      );
      toast.success(`${displayName(m.user.name)}’s access saved`, {
        description: 'It applies on their next request.',
      });
      editing = false;
      await refreshTeam(queryClient, w.page.businessId);
    } catch (failure) {
      saveError = teamErrorMessage(failure, { permissionLabel: permissionLabeller(tree.data) });
      await member.refetch();
      if (member.data?.permissions)
        selected = memberEffectivePermissions(member.data.role, member.data.permissions);
    } finally {
      saving = false;
    }
  }

  // ── Recent attendance (MANAGER+) ──
  const history = createQuery(() =>
    clockHistoryQuery(
      w,
      { businessUserId: memberId ?? undefined, limit: 5 },
      !!m && access.attendance,
    ),
  );

  // ── Upcoming shifts (scheduling) ──
  const upcoming = createQuery(() =>
    rosterQuery(w, upcomingRange(w.today()), !!m && access.schedule.rota),
  );
  const nextShifts = $derived(
    ((upcoming.data ?? []).find((e) => e.businessUserId === memberId)?.shifts ?? [])
      .slice()
      .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)),
  );

  const status = $derived(m ? statusMeta(m.status) : null);
  const roleOptions = $derived(
    access.assignableRoles.map((r) => ({ value: r, label: roleLabel(r) })),
  );
  const disabledWrites = $derived(access.graceReadOnly);
</script>

<Sheet.Root
  bind:open
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    {#if member.isPending}
      <div class="flex flex-col gap-6 px-6 pt-8" aria-busy="true">
        <Sheet.Title class="sr-only">Loading the member…</Sheet.Title>
        <div class="flex items-center gap-4">
          <Skeleton class="size-14 rounded-full" />
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-5 w-40" /><Skeleton class="h-4 w-56" />
          </div>
        </div>
        {#each [0, 1, 2, 3] as i (i)}<div class="flex flex-col gap-2 border-t pt-5">
            <Skeleton class="h-4 w-24" /><Skeleton class="h-10 w-full" />
          </div>{/each}
      </div>
    {:else if member.isError || !m || !allowed || !status}
      <div class="px-6 pt-10">
        <Sheet.Title class="sr-only">Team member</Sheet.Title>
        {#if member.error && 'status' in member.error && member.error.status === 404}
          <ErrorState
            title="No longer on the team"
            message="This person was removed or left."
            level={3}
          />
          <Button variant="outline" class="mt-4" onclick={onClose}>Close</Button>
        {:else}
          <ErrorState
            title="Couldn’t load this member"
            message={member.error?.message ?? ''}
            onRetry={() => member.refetch()}
            level={3}
          />
        {/if}
      </div>
    {:else if editing}
      <div class="flex items-center gap-2 border-b px-4 py-3">
        <Button variant="ghost" size="sm" onclick={() => (editing = false)}
          ><Icon name="arrow-left" size={16} />Back</Button
        >
        <Sheet.Title class="text-[0.9375rem]">{displayName(m.user.name)}’s access</Sheet.Title>
      </div>
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <p class="text-[0.8125rem] text-muted-foreground">
          {roleLabel(m.role)} defaults. Turn one off to revoke it for {displayName(
            m.user.name,
          ).split(' ')[0]}.
        </p>
        {#if tree.isPending}
          {#each [0, 1, 2] as i (i)}
            <div class="flex flex-col gap-2">
              <Skeleton class="h-4 w-32" />{#each [0, 1, 2] as j (j)}<Skeleton
                  class="h-12 w-full"
                />{/each}
            </div>
          {/each}
        {:else if tree.isError}
          <Alert tone="destructive" title="Couldn’t load the permissions">
            {#snippet actions()}<Button variant="outline" size="sm" onclick={() => tree.refetch()}
                >Retry</Button
              >{/snippet}
          </Alert>
        {:else}
          <PermissionGroups
            {groups}
            {selected}
            {grantable}
            disabled={saving || disabledWrites}
            onToggle={(key, on) =>
              (selected = on
                ? [...new Set([...selected, key])]
                : selected.filter((k) => k !== key))}
          />
        {/if}
      </div>
      <div class="flex flex-col gap-2 border-t px-6 py-4">
        {#if saveError}<Alert tone="destructive">{saveError}</Alert>{/if}
        {#if !payload && tree.data}
          <p class="text-[0.8125rem] text-muted-foreground" role="status">
            A member needs at least one permission.
            {#if allowed.suspend}
              <Button
                variant="link"
                class="h-auto p-0"
                onclick={() => {
                  editing = false;
                  onAction({ kind: 'suspend', member: m });
                }}>Suspend them instead.</Button
              >
            {:else}Suspend them instead.{/if}
          </p>
        {/if}
        <div class="flex gap-2">
          <Button
            variant="secondary"
            class="flex-1"
            disabled={saving || disabledWrites}
            onclick={() => (selected = [...roleDefaults])}>Reset to role defaults</Button
          >
          <Button
            class="flex-1"
            loading={saving}
            disabled={!payload || disabledWrites}
            onclick={save}>Save</Button
          >
        </div>
        <p class="text-[0.75rem] text-muted-foreground">
          Changes apply on their next request; open devices may take a few minutes.
        </p>
      </div>
    {:else}
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <header class="flex items-start gap-4 px-6 pt-8 pb-5">
          <Avatar
            name={displayName(m.user.name, m.user.email)}
            src={cloudImage(m.user.image, 'avatar')}
            size="lg"
          />
          <div class="flex min-w-0 flex-col gap-0.5 pr-8">
            <Sheet.Title class="truncate text-[1.125rem] leading-7"
              >{displayName(m.user.name, m.user.email)}</Sheet.Title
            >
            {#if m.user.email}<p class="truncate text-[0.8125rem] text-muted-foreground">
                {m.user.email}
              </p>{/if}
            <p class="mt-1 flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-foreground">
              {roleLabel(m.role)}
              <span aria-hidden="true" class="text-muted-foreground">·</span>
              <span class="inline-flex items-center gap-1.5"
                ><span class="size-1.5 rounded-full {status.dot}" aria-hidden="true"
                ></span>{status.label}</span
              >
              {#if onDuty}
                <span class="whitespace-nowrap"
                  ><span aria-hidden="true" class="mr-2 text-muted-foreground">·</span><span
                    class="font-medium text-primary"
                    >On duty since {clockTime(onDuty.clockInAt, tz)}</span
                  ></span
                >
              {/if}
            </p>
            <Sheet.Description class="text-[0.75rem] text-muted-foreground"
              >{joinedLabel(m.joinedAt, tz)}{allowed.own ? ' · This is you' : ''}</Sheet.Description
            >
          </div>
        </header>

        <section class="flex flex-col gap-3 border-t px-6 py-5" aria-labelledby="access-heading">
          <h3 id="access-heading" class="text-[0.875rem] font-semibold text-foreground">Access</h3>
          <div class="flex items-center justify-between gap-4">
            <span class="text-[0.8125rem] text-muted-foreground">Role</span>
            {#if allowed.changeRole && roleOptions.length > 1}
              <Select
                value={roleOptions.some((o) => o.value === m.role) ? m.role : ''}
                placeholder={roleLabel(m.role)}
                options={roleOptions}
                disabled={disabledWrites}
                aria-label="Role"
                class="w-44"
                onValueChange={(v) => {
                  if (v && v !== m.role)
                    onAction({
                      kind: 'role',
                      member: m,
                      role: v as 'manager' | 'staff' | 'accountant',
                    });
                }}
              />
            {:else}
              <span class="text-[0.875rem] font-medium text-foreground">{roleLabel(m.role)}</span>
            {/if}
          </div>
          {#if effective}
            <div class="flex items-center justify-between gap-4">
              <span class="text-[0.8125rem] text-muted-foreground">
                <span class="font-medium text-foreground tabular-nums">{effective.length}</span> of {roleDefaults.length}
                permissions
              </span>
              {#if allowed.editAccess}
                <Button variant="outline" size="sm" onclick={startEditing}
                  ><Icon name="permission" size={16} />Edit access</Button
                >
              {/if}
            </div>
          {/if}
          {#if allowed.reason && !allowed.own}<p class="text-[0.75rem] text-muted-foreground">
              {allowed.reason}
            </p>{/if}
        </section>

        <PinSection {w} member={m} own={allowed.own} canReset={allowed.resetPin} />

        {#if access.attendance}
          <section
            class="flex flex-col gap-2 border-t px-6 py-5"
            aria-labelledby="attendance-heading"
          >
            <div class="flex items-baseline justify-between">
              <h3 id="attendance-heading" class="text-[0.875rem] font-semibold text-foreground">
                Attendance
              </h3>
              <Button
                href="{w.page.tenant}/team/attendance?member={m.id}"
                variant="ghost"
                size="sm"
                class="-mr-3 text-primary">See all</Button
              >
            </div>
            {#if history.isPending}
              {#each [0, 1, 2] as i (i)}<Skeleton class="h-5 w-full" />{/each}
            {:else if history.isError}
              <p class="text-[0.8125rem] text-muted-foreground">
                Couldn’t load attendance. <Button
                  variant="link"
                  class="h-auto p-0"
                  onclick={() => history.refetch()}>Retry</Button
                >
              </p>
            {:else if (history.data?.shifts ?? []).length === 0}
              <p class="text-[0.8125rem] text-muted-foreground">No clock entries yet.</p>
            {:else}
              <ul class="flex flex-col divide-y text-[0.8125rem]">
                {#each history.data?.shifts ?? [] as s (s.id)}
                  <li class="flex items-baseline gap-3 py-2 tabular-nums">
                    <span class="w-24 shrink-0 text-foreground">{dayLabel(s.clockInAt, tz)}</span>
                    <span class="flex-1 text-muted-foreground">
                      {clockTime(s.clockInAt, tz)} – {s.clockOutAt
                        ? `${clockTime(s.clockOutAt, tz)}${nextDayMark(s.clockInAt, s.clockOutAt, tz)}`
                        : 'now'}
                    </span>
                    {#if s.autoClosed && !s.edited}<Badge tone="warning">Auto-closed · check</Badge
                      >{/if}
                    <span class="font-medium text-foreground"
                      >{s.status === 'active' ? 'On duty' : formatDuration(s.durationMins)}</span
                    >
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}

        {#if access.schedule.rota && m.status === 'active'}
          <section
            class="flex flex-col gap-2 border-t px-6 py-5"
            aria-labelledby="upcoming-heading"
          >
            <div class="flex items-baseline justify-between">
              <h3 id="upcoming-heading" class="text-[0.875rem] font-semibold text-foreground">
                Upcoming shifts
              </h3>
              <Button href="{w.page.tenant}/team/schedule" variant="link" size="sm" class="-mr-3"
                >Open rota</Button
              >
            </div>
            {#if upcoming.isPending}
              {#each [0, 1, 2] as i (i)}<Skeleton class="h-12 w-full rounded-xl" />{/each}
            {:else if upcoming.isError}
              <p class="text-[0.8125rem] text-muted-foreground">
                Couldn’t load shifts. <Button
                  variant="link"
                  class="h-auto p-0"
                  onclick={() => upcoming.refetch()}>Retry</Button
                >
              </p>
            {:else if nextShifts.length === 0}
              <p class="text-[0.8125rem] text-muted-foreground">
                Nothing on the rota for the next six weeks.
              </p>
            {:else}
              <ul class="flex flex-col divide-y text-[0.8125rem]" aria-label="Next shifts">
                {#each nextShifts.slice(0, 5) as s (s.id)}
                  <li class="flex items-baseline gap-3 py-2 tabular-nums">
                    <span
                      class={cn(
                        'h-3.5 w-0.75 shrink-0 self-center rounded-full',
                        toneBar(s.template?.color),
                      )}
                      aria-hidden="true"
                    ></span>
                    <span class="w-24 shrink-0 text-foreground">{formatDayKey(s.date)}</span>
                    <span class="font-medium text-foreground"
                      >{shiftTimesLong(s.startTime, s.endTime)}{#if s.overnight}<span
                          class="ml-1 font-normal text-muted-foreground">+1</span
                        >{/if}</span
                    >
                    {#if s.template}<span class="ml-auto truncate text-muted-foreground"
                        >{s.template.name}</span
                      >{/if}
                  </li>
                {/each}
              </ul>
              {#if nextShifts.length > 5}
                <p class="text-[0.75rem] text-muted-foreground tabular-nums">
                  and {nextShifts.length - 5} more in the next six weeks
                </p>
              {/if}
            {/if}
          </section>
        {/if}

        {#if allowed.suspend || allowed.reactivate || allowed.remove || allowed.leave || allowed.lastOwner}
          <section class="mt-auto flex flex-col gap-3 border-t px-6 py-5" aria-label="Status">
            {#if allowed.lastOwner && !allowed.own}
              <p class="text-[0.8125rem] text-muted-foreground">
                The only active owner can’t be suspended or removed. Add another owner first.
              </p>
            {/if}
            <div class="flex flex-wrap items-center gap-2">
              {#if allowed.suspend && !allowed.lastOwner}
                <Button
                  variant="outline"
                  disabled={disabledWrites}
                  onclick={() => onAction({ kind: 'suspend', member: m })}
                  ><Icon name="suspend" size={16} />Suspend</Button
                >
              {/if}
              {#if allowed.reactivate}
                <Button
                  variant="outline"
                  disabled={disabledWrites}
                  onclick={() => onAction({ kind: 'reactivate', member: m })}
                  ><Icon name="reactivate" size={16} />Reactivate</Button
                >
              {/if}
              {#if allowed.remove && !allowed.lastOwner}
                <Button
                  variant="destructive-ghost"
                  class="ml-auto"
                  disabled={disabledWrites}
                  onclick={() => onAction({ kind: 'remove', member: m })}>Remove from team</Button
                >
              {/if}
              {#if allowed.leave}
                {#if allowed.lastOwner}
                  <p class="text-[0.8125rem] text-muted-foreground">
                    You’re the only active owner, so you can’t leave. Add another owner first.
                  </p>
                {:else}
                  <Button
                    variant="destructive-ghost"
                    onclick={() => onAction({ kind: 'leave', member: m })}
                    ><Icon name="leave-business" size={16} />Leave business</Button
                  >
                {/if}
              {/if}
            </div>
          </section>
        {/if}
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
