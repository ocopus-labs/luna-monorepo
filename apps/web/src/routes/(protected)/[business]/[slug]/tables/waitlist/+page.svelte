<script lang="ts">
  import {
    cancelWaitlistEntry,
    markWaitlistNoShow,
    minutesSince,
    notifyWaitlistEntry,
    seatWaitlistEntry,
    tablesKeys,
    waitlistTrackingUrl,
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
  import { getTablesWorkspace, refreshWaitlist, tablesQuery, waitlistQuery } from '$lib/tables/workspace';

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

  const queue = createQuery(() => waitlistQuery(w));
  const tables = createQuery(() => ({ ...tablesQuery(w), enabled: a.read && a.waitlist.write }));

  // Parties hidden during an undo window.
  let pending = $state<Record<string, { timer: ReturnType<typeof setTimeout>; kind: 'cancel' | 'no_show' }>>({});
  const rows = $derived((queue.data ?? []).filter((e) => !pending[e.id]));
  const waiting = $derived(rows.filter((e) => e.status === 'waiting').length);
  const notified = $derived(rows.filter((e) => e.status === 'notified').length);
  const nextQuote = $derived(rows.find((e) => e.status === 'waiting')?.quotedMin ?? null);

  let busy = $state<Record<string, string>>({});
  async function run(e: WaitlistEntryView, label: string, fn: () => Promise<unknown>, success: string, description?: string) {
    busy = { ...busy, [e.id]: label };
    try {
      await fn();
      toast.success(success, description ? { description } : undefined);
    } catch (failure) {
      toast.error("Couldn't update the waitlist", { description: writeMessage(failure) });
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
      'Notifying…',
      () => notifyWaitlistEntry(w.client, t.businessId, e.id),
      'Marked as notified — tell the guest in person.',
      'Their tracking page shows their table is ready.',
    );

  function remove(e: WaitlistEntryView, kind: 'cancel' | 'no_show') {
    const send = async () => {
      const { [e.id]: _gone, ...rest } = pending;
      void _gone;
      pending = rest;
      await run(
        e,
        'Removing…',
        () => (kind === 'cancel' ? cancelWaitlistEntry : markWaitlistNoShow)(w.client, t.businessId, e.id),
        kind === 'cancel' ? `${e.name} removed` : `${e.name} marked as a no-show`,
      );
    };
    const timer = setTimeout(() => void send(), 5000);
    pending = { ...pending, [e.id]: { timer, kind } };
    toast.info(kind === 'cancel' ? `Removing ${e.name}` : `Marking ${e.name} as a no-show`, {
      duration: 5000,
      action: {
        label: 'Undo',
        onClick: () => {
          clearTimeout(timer);
          const { [e.id]: _undone, ...rest } = pending;
          void _undone;
          pending = rest;
        },
      },
    });
  }
  // Leaving the page sends any removal still waiting out its undo.
  $effect(() => () => {
    for (const [id, p] of Object.entries(pending)) {
      clearTimeout(p.timer);
      void (p.kind === 'cancel' ? cancelWaitlistEntry : markWaitlistNoShow)(w.client, t.businessId, id).catch(() => {});
    }
  });

  // Seat (TBL-FR-36)
  let seatFor = $state<WaitlistEntryView | null>(null);
  let seatOpen = $state(false);
  let seatBusy = $state(false);
  let seatFailure = $state<string | null>(null);
  function seat(e: WaitlistEntryView) {
    if (!a.features.tables) {
      void run(e, 'Seating…', () => seatWaitlistEntry(w.client, t.businessId, e.id, null), `${e.name} seated`);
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
      toast.success(`${e.name} seated at ${table.name}`, {
        description: 'No order yet.',
        action: a.startOrder ? { label: 'Start order', onClick: () => goto(`${t.tenant}/pos?table=${table.id}`) } : undefined,
      });
    } catch (failure) {
      seatFailure = writeMessage(failure);
    } finally {
      seatBusy = false;
      refresh();
      void queryClient.invalidateQueries({ queryKey: tablesKeys.all(t.businessId) });
    }
  }

  const trackUrl = (e: WaitlistEntryView) =>
    e.trackingToken ? waitlistTrackingUrl(typeof location === 'undefined' ? '' : location.origin, e.trackingToken) : null;
  async function copyLink(e: WaitlistEntryView) {
    const url = trackUrl(e);
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied', { description: `Send it to ${e.name} so they can wait elsewhere.` });
    } catch {
      toast.error("Couldn't copy the link");
    }
  }
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  async function share(e: WaitlistEntryView) {
    const url = trackUrl(e);
    if (!url) return;
    try {
      await navigator.share({ title: `Your place at ${t.businessName}`, text: `Hi ${e.name.split(' ')[0]}, follow your place in line here:`, url });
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
      focusIndex = Math.max(0, Math.min(rows.length - 1, focusIndex + (event.key === 'ArrowDown' ? 1 : -1)));
      (document.querySelector(`[data-entry="${rows[focusIndex]?.id}"]`) as HTMLElement | null)?.focus();
    } else if (e && (event.key === 'r' || event.key === 'R') && e.status === 'waiting' && a.waitlist.write) void notify(e);
    else if (e && (event.key === 's' || event.key === 'S') && a.waitlist.write) seat(e);
    else if (e && (event.key === 'c' || event.key === 'C') && a.waitlist.write) remove(e, 'cancel');
  }
  const writes = $derived(a.waitlist.write && !a.graceReadOnly);
</script>

<svelte:window onkeydown={onKey} />

{#if !a.waitlist.read}
  {#if a.waitlist.reason === 'feature_disabled' || a.waitlist.reason === 'feature_unavailable_for_type'}
    <StateNotice icon="lock" title="The waitlist is turned off" body="An owner can turn on Reservations in Settings to use the waitlist." />
  {:else}
    <StateNotice icon="forbidden" title="You can't open the waitlist" body="The waitlist is for staff who seat guests. Ask an owner if you need it." />
  {/if}
{:else}
  <div class="flex flex-col gap-5 pb-24 lg:pb-8">
    <p class="text-[0.9375rem] text-muted-foreground tabular-nums">
      <span class="font-semibold text-foreground">{waiting}</span> waiting ·
      <span class="font-semibold text-foreground">{notified}</span> notified · next quote
      <span class="font-semibold text-foreground">{nextQuote !== null ? `about ${nextQuote} min` : '—'}</span>
    </p>

    {#if writes && desk.matches}
      <div class="rounded-2xl bg-muted/50 px-5 py-4">
        <AddPartyForm bind:this={addForm} {w} layout="band" onAdded={refresh} />
      </div>
    {/if}

    {#if queue.isPending}
      <div class="flex flex-col divide-y" aria-busy="true">
        <span class="sr-only">Loading the waitlist…</span>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-4"><Skeleton class="h-5 w-8" /><Skeleton class="h-5 w-48" /><Skeleton class="h-5 w-40" /><Skeleton class="ml-auto h-10 w-40" /></div>
        {/each}
      </div>
    {:else if queue.isError && !queue.data}
      <ErrorState title="Couldn't load the waitlist" message="Retrying every 15 seconds." onRetry={() => queue.refetch()} class="items-start text-left" />
    {:else if rows.length === 0}
      <EmptyState icon="waiting" align="start" title="No one waiting" description="Add a party when the floor is full. They show up here on every device." />
    {:else}
      <ul class="divide-y border-y" aria-label="Waitlist">
        {#each rows as e, i (e.id)}
          {@const waited = minutesSince(e.joinedAt, now.current) ?? 0}
          {@const tone = waitTone(waited, e.quotedMin)}
          {@const sinceNotified = minutesSince(e.notifiedAt, now.current)}
          {@const acts = waitlistActions(e.status)}
          <li
            data-entry={e.id}
            tabindex="-1"
            class={cn('relative flex flex-wrap items-center gap-x-4 gap-y-2 py-3 pl-4 outline-none focus-visible:bg-muted/50 sm:flex-nowrap', i === 0 && 'before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary-ink')}
            onfocus={() => (focusIndex = i)}
          >
            <span class="w-8 shrink-0 text-[0.9375rem] font-semibold text-muted-foreground tabular-nums">#{e.position}</span>
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex items-center gap-2">
                <span class="truncate text-[1rem] font-semibold text-foreground">{e.name}</span>
                <span class="flex shrink-0 items-center gap-1 text-[0.875rem] text-muted-foreground tabular-nums"><Icon name="party" size={16} />{e.partySize}</span>
                {#if e.status === 'notified'}<Badge tone="info">Notified</Badge>{/if}
              </span>
              <span class="flex flex-wrap gap-x-2 text-[0.8125rem] tabular-nums">
                {#if e.status === 'notified' && sinceNotified !== null}
                  <span class={cn(sinceNotified >= TABLE_THRESHOLDS.notifiedWarnMin ? 'font-medium text-warning-soft-foreground' : 'text-foreground')}>Notified {sinceNotified} min ago</span>
                  <span class="text-muted-foreground">· waited {waited} min</span>
                {:else}
                  <span class={cn(tone === 'critical' ? 'font-medium text-destructive' : tone === 'warning' ? 'font-medium text-warning-soft-foreground' : 'text-foreground')}>Waiting {waited} min</span>
                  <span class="text-muted-foreground">· {e.quotedMin !== null ? `quoted ~${e.quotedMin}` : 'no quote yet'}</span>
                {/if}
                {#if e.phone}<span class="text-muted-foreground">· {e.phone}</span>{/if}
                {#if e.notes}<span class="truncate text-muted-foreground">· “{e.notes}”</span>{/if}
              </span>
            </span>
            {#if writes}
              <div class="flex w-full shrink-0 items-center gap-2 sm:w-auto">
                {#if busy[e.id]}
                  <span class="flex h-12 items-center gap-2 px-3 text-[0.875rem] text-muted-foreground"><Spinner class="size-4" />{busy[e.id]}</span>
                {:else}
                  {#if acts.includes('notify')}
                    <Button variant="outline" size="touch" class="flex-1 sm:flex-none" onclick={() => notify(e)}><Icon name="bell" size={16} /> Notify</Button>
                  {/if}
                  {#if acts.includes('seat')}
                    <Button size="touch" class="flex-1 sm:flex-none" onclick={() => seat(e)}>Seat</Button>
                  {/if}
                {/if}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton {...props} size="touch" label="More for {e.name}" icon="more" />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    {#if e.trackingToken}
                      <DropdownMenu.Item onSelect={() => copyLink(e)}><Icon name="link" size={16} /> Copy tracking link</DropdownMenu.Item>
                      {#if canShare}<DropdownMenu.Item onSelect={() => share(e)}><Icon name="share" size={16} /> Share link</DropdownMenu.Item>{/if}
                      <DropdownMenu.Separator />
                    {/if}
                    {#if acts.includes('cancel')}<DropdownMenu.Item onSelect={() => remove(e, 'cancel')}>Remove from the list</DropdownMenu.Item>{/if}
                    {#if acts.includes('no_show')}<DropdownMenu.Item onSelect={() => remove(e, 'no_show')}>No-show</DropdownMenu.Item>{/if}
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if queue.isError}
        <p class="text-[0.8125rem] text-warning-soft-foreground">Couldn't refresh just now. Showing the last list; retrying.</p>
      {/if}
    {/if}
  </div>

  {#if writes && !desk.matches}
    <div class="fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30">
      <Button size="touch" class="shadow-lg" onclick={() => (addOpen = true)}><Icon name="user-add" size={20} /> Add a party</Button>
    </div>
    <Sheet.Root bind:open={addOpen}>
      <Sheet.Content side="bottom" class="gap-0 p-0">
        <Sheet.Header class="border-b px-5 pt-5 pb-3">
          <Sheet.Title>Add to waitlist</Sheet.Title>
        </Sheet.Header>
        <div class="overflow-y-auto px-5 py-4"><AddPartyForm {w} onAdded={() => { addOpen = false; refresh(); }} /></div>
      </Sheet.Content>
    </Sheet.Root>
  {/if}
{/if}

{#if seatFor}
  <SeatPicker
    bind:open={seatOpen}
    title="Seat {seatFor.name}"
    subtitle="{seatFor.partySize} guests · waiting {minutesSince(seatFor.joinedAt, now.current) ?? 0} min"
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
