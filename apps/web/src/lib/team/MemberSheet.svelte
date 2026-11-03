<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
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
  const mem = $derived(member.data ?? null);
  const allowed = $derived(mem ? memberActions(access, w.page.userId, mem, activeOwnerCount) : null);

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
    enabled: !!mem && !!allowed?.editAccess,
  }));
  const roleDefaults = $derived(mem ? getRolePermissions(mem.role as UserRole) : []);
  const effective = $derived(
    mem && mem.permissions ? memberEffectivePermissions(mem.role, mem.permissions) : null,
  );
  const groups = $derived(tree.data && mem ? permissionGroups(tree.data, mem.role) : []);
  const grantable = $derived(new Set(getRolePermissions(access.role as UserRole)));
  const payload = $derived(mem ? permissionsSavePayload(selected, mem.role) : null);

  function startEditing() {
    selected = effective ? [...effective] : [...roleDefaults];
    saveError = null;
    editing = true;
  }

  async function save() {
    if (!mem || !payload || saving) return;
    saving = true;
    saveError = null;
    try {
      await saveMemberPermissions(
        w.client,
        w.page.businessId,
        mem.id,
        payload,
        access.ownerPath,
        roleDefaults,
      );
      toast.success(m.team_member_access_saved({ name: displayName(mem.user.name) }), {
        description: m.team_member_access_saved_desc(),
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
      !!mem && access.attendance,
    ),
  );

  // ── Upcoming shifts (scheduling) ──
  const upcoming = createQuery(() =>
    rosterQuery(w, upcomingRange(w.today()), !!mem && access.schedule.rota),
  );
  const nextShifts = $derived(
    ((upcoming.data ?? []).find((e) => e.businessUserId === memberId)?.shifts ?? [])
      .slice()
      .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)),
  );

  const status = $derived(mem ? statusMeta(mem.status) : null);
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
        <Sheet.Title class="sr-only">{m.team_member_loading()}</Sheet.Title>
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
    {:else if member.isError || !mem || !allowed || !status}
      <div class="px-6 pt-10">
        <Sheet.Title class="sr-only">{m.team_member_title()}</Sheet.Title>
        {#if member.error && 'status' in member.error && member.error.status === 404}
          <ErrorState
            title={m.team_member_gone_title()}
            message={m.team_member_gone_body()}
            level={3}
          />
          <Button variant="outline" class="mt-4" onclick={onClose}>{m.common_close()}</Button>
        {:else}
          <ErrorState
            title={m.team_member_load_error()}
            message={member.error?.message ?? ''}
            onRetry={() => member.refetch()}
            level={3}
          />
        {/if}
      </div>
    {:else if editing}
      <div class="flex items-center gap-2 border-b px-4 py-3">
        <Button variant="ghost" size="sm" onclick={() => (editing = false)}
          ><Icon name="arrow-left" size={16} />{m.common_back()}</Button
        >
        <Sheet.Title class="text-[0.9375rem]">{m.team_member_access_title({ name: displayName(mem.user.name) })}</Sheet.Title>
      </div>
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.team_member_access_hint({
            role: roleLabel(mem.role),
            first: displayName(mem.user.name).split(' ')[0] ?? '',
          })}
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
          <Alert tone="destructive" title={m.team_perm_load_error()}>
            {#snippet actions()}<Button variant="outline" size="sm" onclick={() => tree.refetch()}
                >{m.common_retry()}</Button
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
            {m.team_member_need_one()}
            {#if allowed.suspend}
              <Button
                variant="link"
                class="h-auto p-0"
                onclick={() => {
                  editing = false;
                  onAction({ kind: 'suspend', member: mem });
                }}>{m.team_member_suspend_instead()}</Button
              >
            {:else}{m.team_member_suspend_instead()}{/if}
          </p>
        {/if}
        <div class="flex gap-2">
          <Button
            variant="secondary"
            class="flex-1"
            disabled={saving || disabledWrites}
            onclick={() => (selected = [...roleDefaults])}>{m.team_member_reset_defaults()}</Button
          >
          <Button
            class="flex-1"
            loading={saving}
            disabled={!payload || disabledWrites}
            onclick={save}>{m.common_save()}</Button
          >
        </div>
        <p class="text-[0.75rem] text-muted-foreground">
          {m.team_member_changes_apply()}
        </p>
      </div>
    {:else}
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <header class="flex items-start gap-4 px-6 pt-8 pb-5">
          <Avatar
            name={displayName(mem.user.name, mem.user.email)}
            src={cloudImage(mem.user.image, 'avatar')}
            size="lg"
          />
          <div class="flex min-w-0 flex-col gap-0.5 pr-8">
            <Sheet.Title class="truncate text-[1.125rem] leading-7"
              >{displayName(mem.user.name, mem.user.email)}</Sheet.Title
            >
            {#if mem.user.email}<p class="truncate text-[0.8125rem] text-muted-foreground" data-private>
                {mem.user.email}
              </p>{/if}
            <p class="mt-1 flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-foreground">
              {roleLabel(mem.role)}
              <span aria-hidden="true" class="text-muted-foreground">·</span>
              <span class="inline-flex items-center gap-1.5"
                ><span class="size-1.5 rounded-full {status.dot}" aria-hidden="true"
                ></span>{status.label}</span
              >
              {#if onDuty}
                <span class="whitespace-nowrap"
                  ><span aria-hidden="true" class="mr-2 text-muted-foreground">·</span><span
                    class="font-medium text-primary"
                    >{m.team_member_on_duty_since({ time: clockTime(onDuty.clockInAt, tz) })}</span
                  ></span
                >
              {/if}
            </p>
            <Sheet.Description class="text-[0.75rem] text-muted-foreground"
              >{allowed.own
                ? m.team_member_joined_you({ joined: joinedLabel(mem.joinedAt, tz) })
                : joinedLabel(mem.joinedAt, tz)}</Sheet.Description
            >
          </div>
        </header>

        <section class="flex flex-col gap-3 border-t px-6 py-5" aria-labelledby="access-heading">
          <h3 id="access-heading" class="text-[0.875rem] font-semibold text-foreground">{m.team_member_access()}</h3>
          <div class="flex items-center justify-between gap-4">
            <span class="text-[0.8125rem] text-muted-foreground">{m.team_invite_role()}</span>
            {#if allowed.changeRole && roleOptions.length > 1}
              <Select
                value={roleOptions.some((o) => o.value === mem.role) ? mem.role : ''}
                placeholder={roleLabel(mem.role)}
                options={roleOptions}
                disabled={disabledWrites}
                aria-label={m.team_invite_role()}
                class="w-44"
                onValueChange={(v) => {
                  if (v && v !== mem.role)
                    onAction({
                      kind: 'role',
                      member: mem,
                      role: v as 'manager' | 'staff' | 'accountant',
                    });
                }}
              />
            {:else}
              <span class="text-[0.875rem] font-medium text-foreground">{roleLabel(mem.role)}</span>
            {/if}
          </div>
          {#if effective}
            <div class="flex items-center justify-between gap-4">
              <span class="text-[0.8125rem] text-muted-foreground">
                <RichText
                  text={m.team_member_perm_count({ count: slot('count'), total: roleDefaults.length })}
                  >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                      >{effective.length}</span
                    >{/snippet}</RichText
                >
              </span>
              {#if allowed.editAccess}
                <Button variant="outline" size="sm" onclick={startEditing}
                  ><Icon name="permission" size={16} />{m.team_member_edit_access()}</Button
                >
              {/if}
            </div>
          {/if}
          {#if allowed.reason && !allowed.own}<p class="text-[0.75rem] text-muted-foreground">
              {allowed.reason}
            </p>{/if}
        </section>

        <PinSection {w} member={mem} own={allowed.own} canReset={allowed.resetPin} />

        {#if access.attendance}
          <section
            class="flex flex-col gap-2 border-t px-6 py-5"
            aria-labelledby="attendance-heading"
          >
            <div class="flex items-baseline justify-between">
              <h3 id="attendance-heading" class="text-[0.875rem] font-semibold text-foreground">
                {m.team_member_attendance()}
              </h3>
              <Button
                href="{w.page.tenant}/team/attendance?member={mem.id}"
                variant="ghost"
                size="sm"
                class="-mr-3 text-primary">{m.team_see_all()}</Button
              >
            </div>
            {#if history.isPending}
              {#each [0, 1, 2] as i (i)}<Skeleton class="h-5 w-full" />{/each}
            {:else if history.isError}
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.team_member_attendance_error()}
                <Button variant="link" class="h-auto p-0" onclick={() => history.refetch()}
                  >{m.common_retry()}</Button
                >
              </p>
            {:else if (history.data?.shifts ?? []).length === 0}
              <p class="text-[0.8125rem] text-muted-foreground">{m.team_member_no_entries()}</p>
            {:else}
              <ul class="flex flex-col divide-y text-[0.8125rem]">
                {#each history.data?.shifts ?? [] as s (s.id)}
                  <li class="flex items-baseline gap-3 py-2 tabular-nums">
                    <span class="w-24 shrink-0 text-foreground">{dayLabel(s.clockInAt, tz)}</span>
                    <span class="flex-1 text-muted-foreground">
                      {clockTime(s.clockInAt, tz)} – {s.clockOutAt
                        ? `${clockTime(s.clockOutAt, tz)}${nextDayMark(s.clockInAt, s.clockOutAt, tz)}`
                        : m.team_now()}
                    </span>
                    {#if s.autoClosed && !s.edited}<Badge tone="warning">{m.team_auto_closed_check()}</Badge
                      >{/if}
                    <span class="font-medium text-foreground"
                      >{s.status === 'active' ? m.team_on_duty() : formatDuration(s.durationMins)}</span
                    >
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}

        {#if access.schedule.rota && mem.status === 'active'}
          <section
            class="flex flex-col gap-2 border-t px-6 py-5"
            aria-labelledby="upcoming-heading"
          >
            <div class="flex items-baseline justify-between">
              <h3 id="upcoming-heading" class="text-[0.875rem] font-semibold text-foreground">
                {m.team_member_upcoming()}
              </h3>
              <Button href="{w.page.tenant}/team/schedule" variant="link" size="sm" class="-mr-3"
                >{m.team_open_rota()}</Button
              >
            </div>
            {#if upcoming.isPending}
              {#each [0, 1, 2] as i (i)}<Skeleton class="h-12 w-full rounded-xl" />{/each}
            {:else if upcoming.isError}
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.team_member_shifts_error()}
                <Button variant="link" class="h-auto p-0" onclick={() => upcoming.refetch()}
                  >{m.common_retry()}</Button
                >
              </p>
            {:else if nextShifts.length === 0}
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.team_member_nothing_upcoming()}
              </p>
            {:else}
              <ul class="flex flex-col divide-y text-[0.8125rem]" aria-label={m.team_member_next_shifts()}>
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
                  {m.team_member_more_upcoming({ count: nextShifts.length - 5 })}
                </p>
              {/if}
            {/if}
          </section>
        {/if}

        {#if allowed.suspend || allowed.reactivate || allowed.remove || allowed.leave || allowed.lastOwner}
          <section class="mt-auto flex flex-col gap-3 border-t px-6 py-5" aria-label={m.team_status()}>
            {#if allowed.lastOwner && !allowed.own}
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.team_member_last_owner()}
              </p>
            {/if}
            <div class="flex flex-wrap items-center gap-2">
              {#if allowed.suspend && !allowed.lastOwner}
                <Button
                  variant="outline"
                  disabled={disabledWrites}
                  onclick={() => onAction({ kind: 'suspend', member: mem })}
                  ><Icon name="suspend" size={16} />{m.team_suspend()}</Button
                >
              {/if}
              {#if allowed.reactivate}
                <Button
                  variant="outline"
                  disabled={disabledWrites}
                  onclick={() => onAction({ kind: 'reactivate', member: mem })}
                  ><Icon name="reactivate" size={16} />{m.team_reactivate()}</Button
                >
              {/if}
              {#if allowed.remove && !allowed.lastOwner}
                <Button
                  variant="destructive-ghost"
                  class="ml-auto"
                  disabled={disabledWrites}
                  onclick={() => onAction({ kind: 'remove', member: mem })}>{m.team_member_remove()}</Button
                >
              {/if}
              {#if allowed.leave}
                {#if allowed.lastOwner}
                  <p class="text-[0.8125rem] text-muted-foreground">
                    {m.team_member_last_owner_self()}
                  </p>
                {:else}
                  <Button
                    variant="destructive-ghost"
                    onclick={() => onAction({ kind: 'leave', member: mem })}
                    ><Icon name="leave-business" size={16} />{m.team_leave_business()}</Button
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
