<script lang="ts">
  import {
    ApiError,
    acknowledgeServiceCall,
    applyServiceCallEvent,
    browserStorage,
    fetchServiceCalls,
    markServiceCallSpam,
    muteTableCalls,
    ordersSocketManager,
    readFlag,
    resolveServiceCall,
    serviceRequestsKeys,
    toPresentedError,
    unmuteTableCalls,
    type ServiceCall,
    type ServiceCalls,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient, useRoom } from '@ocopus/client-core/svelte';
  import {
    SERVICE_REQUEST_SOCKET_EVENTS,
    type ServiceRequestSocketPayload,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, IconButton, cn, toast } from '@ocopus/ui';
  import { SvelteMap } from 'svelte/reactivity';
  import { browser } from '$app/environment';
  import { useAlertSounds } from '$lib/kds/surface.svelte';
  import { useMedia } from '$lib/tables/media.svelte';
  import { publicEnv } from '$lib/env';
  import { approvals } from '$lib/orders/approvals.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import {
    CALL_ICONS,
    callAgeSeconds,
    callIsLate,
    callSummary,
    formatCallAge,
    serviceCalls,
    spokenCallAge,
    type ServiceCallsAccess,
  } from './state.svelte';

  /**
   * Guest calls from the table QR, wherever staff are in the app (restroiq-
   * gaps-brief §2, S1): one card per table with what they asked for, how long
   * they've waited and **On my way**; a second call from the same table
   * updates its card. A short chime (distinct from the approval bell, D-WC-4)
   * plays once per new call and again while a call waits past 2 min, under
   * the same device mute as approvals. Owns the calls query and the socket
   * and fills `serviceCalls` for the floor, the table panel and the POS.
   */
  interface Props {
    businessId: string;
    userId: string;
    access: ServiceCallsAccess;
  }
  let { businessId, userId, access }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const storage = browserStorage();
  approvals.muted = readFlag(storage, 'approvalMuted');
  const sounds = useAlertSounds(() => approvals.muted);
  const now = useNow(1000);
  const key = $derived(serviceRequestsKeys.staff(businessId));

  function onEvent(isNew: boolean) {
    return (raw: unknown) => {
      const e = raw as ServiceRequestSocketPayload;
      if (!e?.id) return;
      queryClient.setQueryData<ServiceCalls>(key, (old) =>
        old ? { ...old, requests: applyServiceCallEvent(old.requests, e) } : old,
      );
      if (isNew && e.status === 'open') {
        sounds.engine.play('serviceCall', `call:${e.id}`);
        hidden.delete(e.tableId);
      }
    };
  }

  const room = useRoom(
    () => (browser ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => ({ kind: 'business', id: businessId }),
    () => ({
      [SERVICE_REQUEST_SOCKET_EVENTS.requested]: onEvent(true),
      [SERVICE_REQUEST_SOCKET_EVENTS.updated]: onEvent(false),
    }),
  );

  const calls = createQuery(() => ({
    queryKey: key,
    queryFn: () => fetchServiceCalls(client, businessId),
    // Live: a slow safety net for the sweep's expiries; otherwise poll.
    refetchInterval: room.state.live ? 60_000 : 10_000,
    refetchOnWindowFocus: true,
  }));

  // Back on the socket: catch up on anything missed while away.
  let wasLive = false;
  $effect(() => {
    const live = room.state.live;
    if (live && !wasLive) void calls.refetch();
    wasLive = live;
  });

  // Sound for calls first seen by a poll (no socket), once each.
  let seen: Set<string> | null = null;
  $effect(() => {
    const data = calls.data;
    if (!data) return;
    serviceCalls.calls = data.requests;
    serviceCalls.mutedTables = data.mutedTables;
    if (calls.dataUpdatedAt) {
      serviceCalls.skewMs = Date.parse(data.serverTime) - calls.dataUpdatedAt;
    }
    const ids = new Set(data.requests.map((c) => c.id));
    if (seen) {
      for (const c of data.requests) {
        if (c.status === 'open' && !seen.has(c.id)) {
          sounds.engine.play('serviceCall', `call:${c.id}`);
          hidden.delete(c.tableId);
        }
      }
    }
    seen = ids;
  });

  // A reminder while a call waits past the warning mark.
  $effect(() => {
    const id = setInterval(() => {
      if (serviceCalls.calls.some((c) => callIsLate(c, Date.now(), serviceCalls.skewMs))) {
        sounds.engine.play('serviceCall');
      }
    }, 60_000);
    return () => clearInterval(id);
  });

  // ── Actions, shared through `serviceCalls` ──
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  async function run(busyKey: string, work: () => Promise<unknown>, done?: () => string) {
    serviceCalls.busy = busyKey;
    try {
      await work();
      if (done) toast.success(done());
    } catch (err) {
      const p = toPresentedError(err);
      if (err instanceof ApiError && err.code === 'SERVICE_REQUEST_ALREADY_TAKEN') {
        toast.info(p.message);
      } else {
        toast.error(p.message);
      }
    } finally {
      serviceCalls.busy = null;
      await refresh();
    }
  }

  serviceCalls.acknowledge = (ids) =>
    run(ids[0] ?? '', async () => {
      for (const id of ids) {
        const updated = await acknowledgeServiceCall(client, businessId, id);
        patch(updated);
      }
    });
  serviceCalls.resolve = (ids) =>
    run(ids[0] ?? '', async () => {
      for (const id of ids) patch(await resolveServiceCall(client, businessId, id));
    });
  serviceCalls.spam = (id) =>
    run(
      id,
      async () => patch((await markServiceCallSpam(client, businessId, id)).request),
      m.calls_marked_prank,
    );
  serviceCalls.mute = (tableId) =>
    run(`table:${tableId}`, () => muteTableCalls(client, businessId, tableId), m.calls_muted_toast);
  serviceCalls.unmute = (tableId) =>
    run(`table:${tableId}`, () => unmuteTableCalls(client, businessId, tableId), m.calls_back_on);

  function patch(updated: ServiceCall) {
    queryClient.setQueryData<ServiceCalls>(key, (old) =>
      old
        ? {
            ...old,
            requests: applyServiceCallEvent(old.requests, updated),
          }
        : old,
    );
  }

  $effect(() => {
    serviceCalls.access = access;
    serviceCalls.userId = userId;
    serviceCalls.enabled = true;
    return () => {
      serviceCalls.enabled = false;
      serviceCalls.calls = [];
      serviceCalls.mutedTables = [];
    };
  });

  // ── The cards: one per table with a call nobody has taken ──
  // Hidden per table until that table makes a new call.
  const hidden = new SvelteMap<string, Set<string>>();
  const cards = $derived.by(() => {
    const groups: ServiceCall[][] = [];
    if (serviceCalls.listOpen || serviceCalls.inlineSurface) return groups;
    for (const c of serviceCalls.calls) {
      if (c.status !== 'open') continue;
      if (c.tableId === serviceCalls.focusTableId) continue;
      if (hidden.get(c.tableId)?.has(c.id)) continue;
      const group = groups.find((g) => g[0]!.tableId === c.tableId);
      if (group) group.push(c);
      else groups.push([c]);
    }
    return groups;
  });
  // Phones get one card (the longest wait) so the page stays usable.
  const narrow = useMedia('(max-width: 767px)');
  const shown = $derived(cards.slice(0, narrow.matches ? 1 : 3));
  const more = $derived(cards.length - shown.length);

  function hide(group: ServiceCall[]) {
    const t = group[0]!.tableId;
    hidden.set(t, new Set([...(hidden.get(t) ?? []), ...group.map((c) => c.id)]));
  }
</script>

{#if shown.length > 0}
  <section
    aria-label={m.calls_table_calls()}
    class={cn(
      'pointer-events-none fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top))] z-60 flex flex-col gap-2',
      'md:inset-x-auto md:top-auto md:right-4 md:bottom-4 md:w-[23rem] md:flex-col-reverse',
    )}
  >
    <ol aria-live="polite" class="flex flex-col gap-2">
      {#each shown as group (group[0]!.tableId)}
        {@const first = group[0]!}
        {@const age = callAgeSeconds(first, now.current, serviceCalls.skewMs)}
        {@const late = callIsLate(first, now.current, serviceCalls.skewMs)}
        <li
          class="pointer-events-auto flex flex-col gap-3 rounded-2xl border bg-popover p-3 pl-4 text-popover-foreground shadow-lg motion-safe:animate-toast-in"
          data-service-call={first.tableId}
        >
          <div class="flex items-start gap-3">
            <span
              class={cn(
                'mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full',
                late
                  ? 'bg-warning-soft text-warning-soft-foreground'
                  : 'bg-accent text-accent-foreground',
              )}
              aria-hidden="true"
            >
              <Icon name={CALL_ICONS[first.type]} size={20} variant="duotone" />
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
              <p class="text-[0.9375rem] leading-5 font-semibold">
                {first.tableLabel} · {callSummary(group)}
              </p>
              <p
                class={cn(
                  'text-[0.8125rem] leading-5 tabular-nums',
                  late ? 'font-medium text-warning-soft-foreground' : 'text-muted-foreground',
                )}
              >
                {m.calls_waiting()} <span aria-hidden="true">{formatCallAge(age)}</span><span class="sr-only"
                  >{spokenCallAge(age)}</span
                >
              </p>
            </div>
            <IconButton
              label={m.calls_hide_from({ table: first.tableLabel })}
              icon="close"
              size="sm"
              class="-my-1 -mr-1 shrink-0 text-muted-foreground"
              onclick={() => hide(group)}
            />
          </div>
          {#if access.act}
            <Button
              class="w-full"
              loading={serviceCalls.busy === first.id}
              disabled={serviceCalls.busy !== null}
              onclick={() => serviceCalls.acknowledge(group.map((c) => c.id))}
            >
              <Icon name="on-my-way" size={16} /> {m.calls_on_my_way()}
            </Button>
          {/if}
        </li>
      {/each}
    </ol>
    {#if more > 0}
      <p
        class="pointer-events-auto self-end rounded-full bg-popover px-3 py-1.5 text-[0.8125rem] text-muted-foreground shadow-md"
      >
        {m.calls_more_tables({ count: more })}
      </p>
    {/if}
  </section>
{/if}
