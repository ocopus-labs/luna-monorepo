<script lang="ts">
  import { absoluteGuestLink } from '$lib/guest-host';
  import { m } from '@ocopus/i18n/messages';
  import {
    cancelWaitlistEntry,
    markWaitlistNoShow,
    minutesSince,
    notifyWaitlistEntry,
    seatWaitlistEntry,
    tablesKeys,
    type TableView,
    type WaitlistEntryView,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { TABLE_THRESHOLDS, waitTone, waitlistActions } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    Sheet,
    Skeleton,
    Spinner,
    cn,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import AddPartyForm from '$lib/tables/AddPartyForm.svelte';
  import { writeMessage } from '$lib/tables/errors';
  import { inField, useMedia } from '$lib/tables/media.svelte';
  import SeatPicker from '$lib/tables/SeatPicker.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import {
    getTablesWorkspace,
    refreshWaitlist,
    tablesQuery,
    waitlistQuery,
  } from '$lib/tables/workspace';

  /**
   * The walk-in waitlist (tables-brief §6; PRD 05 TBL-FR-31..39). Live on the
   * `/waitlist` room with a 15 s uncached poll whenever the room isn't live.
   * Each party shows how long they've waited against the quote (T10). Notify
   * marks them notified (no SMS: the host tells them). Seat picks a free
   * table and starts its empty session. Cancel and No-show wait 5 s with an
   * undo before the request goes (D5).
   */
  const w = getTablesWorkspace();
  const t = $derived(w.page);
  const a = $derived(t.access);
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const desk = useMedia('(min-width: 1024px)');
  const refresh = () => refreshWaitlist(queryClient, t.businessId);
  /** Dial a guest (MANAGER+ only get a full number to call, CX13). */
  const call = (phone: string) => {
    window.location.href = `tel:${phone.replace(/[^+\d]/g, '')}`;
  };

  const queue = createQuery(() => waitlistQuery(w));
  const tables = createQuery(() => ({ ...tablesQuery(w), enabled: a.read && a.waitlist.write }));

  // Parties hidden during an undo window.
  let pending = $state<
    Record<string, { timer: ReturnType<typeof setTimeout>; kind: 'cancel' | 'no_show' }>
  >({});
  const rows = $derived((queue.data ?? []).filter((e) => !pending[e.id]));
  const waiting = $derived(rows.filter((e) => e.status === 'waiting').length);
  const notified = $derived(rows.filter((e) => e.status === 'notified').length);
  const nextQuote = $derived(rows.find((e) => e.status === 'waiting')?.quotedMin ?? null);

  let busy = $state<Record<string, string>>({});
  async function run(
    e: WaitlistEntryView,
    label: string,
    fn: () => Promise<unknown>,
    success: string,
    description?: string,
  ) {
    busy = { ...busy, [e.id]: label };
    try {
      await fn();
      toast.success(success, description ? { description } : undefined);
    } catch (failure) {
      toast.error(m.tables_wait_update_failed(), { description: writeMessage(failure) });
    } finally {
      const { [e.id]: _done, ...rest } = busy;
      void _done;
      busy = rest;
      refresh();
    }
  }

  const notify = (e: WaitlistEntryView) =>
    run(
      e,
      m.tables_wait_notifying(),
      () => notifyWaitlistEntry(w.client, t.businessId, e.id),
      m.tables_wait_notified_toast(),
      m.tables_wait_notified_toast_hint(),
    );

  function remove(e: WaitlistEntryView, kind: 'cancel' | 'no_show') {
    const send = async () => {
      const { [e.id]: _gone, ...rest } = pending;
      void _gone;
      pending = rest;
      await run(
        e,
        m.tables_wait_removing(),
        () =>
          (kind === 'cancel' ? cancelWaitlistEntry : markWaitlistNoShow)(
            w.client,
            t.businessId,
            e.id,
          ),
        kind === 'cancel'
          ? m.tables_wait_removed({ name: e.name })
          : m.tables_wait_marked_no_show({ name: e.name }),
      );
    };
    const timer = setTimeout(() => void send(), 5000);
    pending = { ...pending, [e.id]: { timer, kind } };
    toast.info(
      kind === 'cancel'
        ? m.tables_wait_removing_name({ name: e.name })
        : m.tables_wait_marking_no_show({ name: e.name }),
      {
        duration: 5000,
        action: {
          label: m.common_undo(),
          onClick: () => {
            clearTimeout(timer);
            const { [e.id]: _undone, ...rest } = pending;
            void _undone;
            pending = rest;
          },
        },
      },
    );
  }
  // Leaving the page sends any removal still waiting out its undo.
  $effect(() => () => {
    for (const [id, p] of Object.entries(pending)) {
      clearTimeout(p.timer);
      void (p.kind === 'cancel' ? cancelWaitlistEntry : markWaitlistNoShow)(
        w.client,
        t.businessId,
        id,
      ).catch(() => {});
    }
  });

  // Seat (TBL-FR-36)
  let seatFor = $state<WaitlistEntryView | null>(null);
  let seatOpen = $state(false);
  let seatBusy = $state(false);
  let seatFailure = $state<string | null>(null);
  function seat(e: WaitlistEntryView) {
    if (!a.features.tables) {
      void run(
        e,
        m.tables_seating(),
        () => seatWaitlistEntry(w.client, t.businessId, e.id, null),
        m.tables_wait_seated({ name: e.name }),
      );
      return;
    }
    seatFor = e;
    seatFailure = null;
    seatOpen = true;
  }
  async function seatAt(table: TableView) {
    const e = seatFor;
    if (!e) return;
    seatBusy = true;
    seatFailure = null;
    try {
      await seatWaitlistEntry(w.client, t.businessId, e.id, table.id);
      seatOpen = false;
      toast.success(m.tables_wait_seated_at({ name: e.name, table: table.name }), {
        description: m.tables_wait_no_order(),
        action: a.startOrder
          ? {
              label: m.tables_details_start_order(),
              onClick: () => goto(`${t.tenant}/pos?table=${table.id}`),
            }
          : undefined,
      });
    } catch (failure) {
      seatFailure = writeMessage(failure);
    } finally {
      seatBusy = false;
      refresh();
      void queryClient.invalidateQueries({ queryKey: tablesKeys.all(t.businessId) });
    }
  }

  // The guest's link: `/w/<token>` on the guest domain when one is set (CX3),
  // else this app's own `/waitlist/track/<token>` as before.
  const trackUrl = (e: WaitlistEntryView) =>
    e.trackingToken
      ? absoluteGuestLink(`/waitlist/track/${encodeURIComponent(e.trackingToken)}`)
      : null;
  async function copyLink(e: WaitlistEntryView) {
    const url = trackUrl(e);
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(m.tables_wait_link_copied(), {
        description: m.tables_wait_link_copied_hint({ name: e.name }),
      });
    } catch {
      toast.error(m.tables_wait_copy_failed());
    }
  }
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  async function share(e: WaitlistEntryView) {
    const url = trackUrl(e);
    if (!url) return;
    try {
      await navigator.share({
        title: m.tables_wait_share_title({ business: t.businessName }),
        text: m.tables_wait_share_text({ name: e.name.split(' ')[0] ?? '' }),
        url,
      });
    } catch {
      /* the guest-facing share sheet was closed */
    }
  }

  let addOpen = $state(false);
  let addForm = $state<{ focus: () => void } | null>(null);
  let focusIndex = $state(0);
  function onKey(event: KeyboardEvent) {
    if (inField(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    const e = rows[focusIndex];
    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      if (desk.matches) addForm?.focus();
      else addOpen = true;
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusIndex = Math.max(
        0,
        Math.min(rows.length - 1, focusIndex + (event.key === 'ArrowDown' ? 1 : -1)),
      );
      (
        document.querySelector(`[data-entry="${rows[focusIndex]?.id}"]`) as HTMLElement | null
      )?.focus();
    } else if (
      e &&
      (event.key === 'r' || event.key === 'R') &&
      e.status === 'waiting' &&
      a.waitlist.write
    )
      void notify(e);
    else if (e && (event.key === 's' || event.key === 'S') && a.waitlist.write) seat(e);
    else if (e && (event.key === 'c' || event.key === 'C') && a.waitlist.write) remove(e, 'cancel');
  }
  const writes = $derived(a.waitlist.write && !a.graceReadOnly);
</script>

<svelte:window onkeydown={onKey} />

{#if !a.waitlist.read}
  {#if a.waitlist.reason === 'feature_disabled' || a.waitlist.reason === 'feature_unavailable_for_type'}
    <StateNotice icon="lock" title={m.tables_wait_off_title()} body={m.tables_wait_off_body()} />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.tables_wait_role_title()}
      body={m.tables_wait_role_body()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-5 pb-24 lg:pb-8">
    <p class="text-[0.9375rem] text-muted-foreground tabular-nums">
      <RichText
        text={m.tables_wait_summary({
          waiting: slot('waiting'),
          notified: slot('notified'),
          quote: slot('quote'),
        })}
      >
        {#snippet part(name)}<span class="font-semibold text-foreground"
            >{name === 'waiting'
              ? waiting
              : name === 'notified'
                ? notified
                : nextQuote !== null
                  ? m.tables_wait_about({ minutes: String(nextQuote) })
                  : '—'}</span
          >{/snippet}
      </RichText>
    </p>

    {#if writes && desk.matches}
      <div class="rounded-2xl bg-muted/50 px-5 py-4">
        <AddPartyForm bind:this={addForm} {w} layout="band" onAdded={refresh} />
      </div>
    {/if}

    {#if queue.isPending}
      <div class="flex flex-col divide-y" aria-busy="true">
        <span class="sr-only">{m.tables_wait_loading()}</span>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-4">
            <Skeleton class="h-5 w-8" /><Skeleton class="h-5 w-48" /><Skeleton
              class="h-5 w-40"
            /><Skeleton class="ml-auto h-10 w-40" />
          </div>
        {/each}
      </div>
    {:else if queue.isError && !queue.data}
      <ErrorState
        title={m.tables_load_waitlist_failed()}
        message={m.tables_wait_retrying()}
        onRetry={() => queue.refetch()}
        class="items-start text-left"
      />
    {:else if rows.length === 0}
      <EmptyState
        icon="waiting"
        align="start"
        title={m.tables_wait_empty_title()}
        description={m.tables_wait_empty_body()}
      />
    {:else}
      <ul class="divide-y border-y" aria-label={m.tables_waitlist()}>
        {#each rows as e, i (e.id)}
          {@const waited = minutesSince(e.joinedAt, now.current) ?? 0}
          {@const tone = waitTone(waited, e.quotedMin)}
          {@const sinceNotified = minutesSince(e.notifiedAt, now.current)}
          {@const acts = waitlistActions(e.status)}
          <li
            data-entry={e.id}
            tabindex="-1"
            class={cn(
              'relative flex flex-wrap items-center gap-x-4 gap-y-2 py-3 pl-4 outline-none focus-visible:bg-muted/50 sm:flex-nowrap',
              i === 0 &&
                'before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary-ink',
            )}
            onfocus={() => (focusIndex = i)}
          >
            <span
              class="w-8 shrink-0 text-[0.9375rem] font-semibold text-muted-foreground tabular-nums"
              >#{e.position}</span
            >
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex items-center gap-2">
                <span class="truncate text-[1rem] font-semibold text-foreground">{e.name}</span>
                <span
                  class="flex shrink-0 items-center gap-1 text-[0.875rem] text-muted-foreground tabular-nums"
                  ><Icon name="party" size={16} />{e.partySize}</span
                >
                {#if e.status === 'notified'}<Badge tone="info"
                    >{m.tables_wait_status_notified()}</Badge
                  >{/if}
              </span>
              <span class="flex flex-wrap gap-x-2 text-[0.8125rem] tabular-nums">
                {#if e.status === 'notified' && sinceNotified !== null}
                  <span
                    class={cn(
                      sinceNotified >= TABLE_THRESHOLDS.notifiedWarnMin
                        ? 'font-medium text-warning-soft-foreground'
                        : 'text-foreground',
                    )}>{m.tables_wait_notified_ago({ minutes: String(sinceNotified) })}</span
                  >
                  <span class="text-muted-foreground"
                    >· {m.tables_wait_waited({ minutes: String(waited) })}</span
                  >
                {:else}
                  <span
                    class={cn(
                      tone === 'critical'
                        ? 'font-medium text-destructive'
                        : tone === 'warning'
                          ? 'font-medium text-warning-soft-foreground'
                          : 'text-foreground',
                    )}>{m.tables_wait_waiting_for({ minutes: String(waited) })}</span
                  >
                  <span class="text-muted-foreground"
                    >· {e.quotedMin !== null
                      ? m.tables_quoted({ minutes: String(e.quotedMin) })
                      : m.tables_wait_no_quote()}</span
                  >
                {/if}
                {#if e.phone || e.phoneMasked}<span
                    class="text-muted-foreground"
                    data-testid="wait-phone">· {e.phone ?? e.phoneMasked}</span
                  >{/if}
                {#if e.notes}<span class="truncate text-muted-foreground">· “{e.notes}”</span>{/if}
              </span>
            </span>
            {#if writes}
              <div class="flex w-full shrink-0 items-center gap-2 sm:w-auto">
                {#if busy[e.id]}
                  <span
                    class="flex h-12 items-center gap-2 px-3 text-[0.875rem] text-muted-foreground"
                    ><Spinner class="size-4" />{busy[e.id]}</span
                  >
                {:else}
                  {#if acts.includes('notify')}
                    <Button
                      variant="outline"
                      size="touch"
                      class="flex-1 sm:flex-none"
                      onclick={() => notify(e)}
                      ><Icon name="bell" size={16} /> {m.tables_wait_notify()}</Button
                    >
                  {/if}
                  {#if acts.includes('seat')}
                    <Button size="touch" class="flex-1 sm:flex-none" onclick={() => seat(e)}
                      >{m.tables_seat()}</Button
                    >
                  {/if}
                {/if}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton
                        {...props}
                        size="touch"
                        label={m.tables_details_more_for({ table: e.name })}
                        icon="more"
                      />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    {#if e.phone}
                      <!-- CX13 follow-up: the full number (and the call) is MANAGER+ only. -->
                      <DropdownMenu.Item onSelect={() => call(e.phone!)} data-testid="wait-call"
                        ><Icon name="phone" size={16} />
                        {m.tables_res_call({ name: e.name })}</DropdownMenu.Item
                      >
                      <DropdownMenu.Separator />
                    {/if}
                    {#if e.trackingToken}
                      <DropdownMenu.Item onSelect={() => copyLink(e)}
                        ><Icon name="link" size={16} />
                        {m.tables_wait_copy_tracking()}</DropdownMenu.Item
                      >
                      {#if canShare}<DropdownMenu.Item onSelect={() => share(e)}
                          ><Icon name="share" size={16} />
                          {m.tables_wait_share_link()}</DropdownMenu.Item
                        >{/if}
                      <DropdownMenu.Separator />
                    {/if}
                    {#if acts.includes('cancel')}<DropdownMenu.Item
                        onSelect={() => remove(e, 'cancel')}
                        >{m.tables_wait_remove()}</DropdownMenu.Item
                      >{/if}
                    {#if acts.includes('no_show')}<DropdownMenu.Item
                        onSelect={() => remove(e, 'no_show')}
                        >{m.tables_res_status_no_show()}</DropdownMenu.Item
                      >{/if}
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if queue.isError}
        <p class="text-[0.8125rem] text-warning-soft-foreground">
          {m.tables_wait_refresh_failed()}
        </p>
      {/if}
    {/if}
  </div>

  {#if writes && !desk.matches}
    <div class="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30">
      <Button size="touch" class="shadow-lg" onclick={() => (addOpen = true)}
        ><Icon name="user-add" size={20} /> {m.tables_add_party()}</Button
      >
    </div>
    <Sheet.Root bind:open={addOpen}>
      <Sheet.Content side="bottom" class="gap-0 p-0">
        <Sheet.Header class="border-b px-5 pt-5 pb-3">
          <Sheet.Title>{m.tables_add_to_waitlist()}</Sheet.Title>
        </Sheet.Header>
        <div class="overflow-y-auto px-5 py-4">
          <AddPartyForm
            {w}
            onAdded={() => {
              addOpen = false;
              refresh();
            }}
          />
        </div>
      </Sheet.Content>
    </Sheet.Root>
  {/if}
{/if}

{#if seatFor}
  <SeatPicker
    bind:open={seatOpen}
    title={m.tables_seat_name({ name: seatFor.name })}
    subtitle={m.tables_wait_seat_subtitle({
      count: String(seatFor.partySize),
      minutes: String(minutesSince(seatFor.joinedAt, now.current) ?? 0),
    })}
    partySize={seatFor.partySize}
    purpose="seat-waitlist"
    tables={tables.data}
    loading={tables.isPending}
    error={tables.error}
    busy={seatBusy}
    failure={seatFailure}
    onRetry={() => tables.refetch()}
    onPick={seatAt}
  />
{/if}
