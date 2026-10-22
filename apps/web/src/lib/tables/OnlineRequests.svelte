<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    confirmReservation,
    fetchReservations,
    formatDayKey,
    onlineBookingKeys,
    rejectReservation,
    type ReservationView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    ConfirmDialog,
    Field,
    Icon,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { TABLE_LIMITS } from '@ocopus/domain/browser';
  import { writeMessage } from './errors';
  import type { TablesWorkspace } from './workspace';

  /**
   * The online booking queue on Reservations (consumer-pages-plan v2 §8,
   * CX12): requests guests sent from the booking page that wait for staff,
   * soonest first. Confirm, or turn down with a reason the guest reads; a
   * manager can turn one down as spam (nothing is sent, and the guest's
   * phone and device can't book or order here for 30 days).
   *
   * Reservations have no live socket, so the queue re-reads every 30 s and
   * when the tab comes back; a new request is announced once. Hidden when
   * there is nothing waiting.
   */
  interface Props {
    w: TablesWorkspace;
    /** Confirm (the reservation write route). */
    canConfirm: boolean;
    canReject: boolean;
    canSpam: boolean;
    readOnly: boolean;
    onChanged: () => void;
  }
  let { w, canConfirm, canReject, canSpam, readOnly, onChanged }: Props = $props();

  const today = $derived(w.today());
  const queue = createQuery(() => ({
    queryKey: [...onlineBookingKeys.queue(w.page.businessId), today] as const,
    queryFn: () =>
      fetchReservations(
        w.client,
        w.page.businessId,
        {
          preset: 'upcoming',
          date: today,
          status: 'pending',
          source: 'online',
          search: null,
          limit: 50,
          offset: 0,
        },
        today,
      ),
    refetchInterval: 30_000,
    staleTime: 20_000,
    refetchOnWindowFocus: true,
  }));
  const rows = $derived(queue.data?.reservations ?? []);

  // A request that arrives while the page is open is said once (toast + live region).
  let seen: Set<string> | null = null;
  let announce = $state('');
  $effect(() => {
    const ids = rows.map((r) => r.id);
    if (!queue.data) return;
    if (seen) {
      const fresh = rows.filter((r) => !seen!.has(r.id));
      if (fresh.length === 1) {
        announce = m.tables_online_new({ name: fresh[0]!.name, time: fresh[0]!.time });
        toast.info(announce);
      } else if (fresh.length > 1) {
        announce = m.tables_online_new_many({ count: fresh.length });
        toast.info(announce);
      }
    }
    seen = new Set(ids);
  });

  const day = (r: ReservationView) => (r.date === today ? m.common_today() : formatDayKey(r.date));

  let busy = $state<string | null>(null);
  async function confirm(r: ReservationView) {
    busy = r.id;
    try {
      await confirmReservation(w.client, w.page.businessId, r.id);
      toast.success(m.tables_res_confirmed_toast({ name: r.name, time: r.time }));
    } catch (failure) {
      toast.error(m.tables_res_update_failed(), { description: writeMessage(failure) });
    } finally {
      busy = null;
      void queue.refetch();
      onChanged();
    }
  }

  let rejectFor = $state<ReservationView | null>(null);
  let rejectOpen = $state(false);
  let reason = $state('');
  let spam = $state(false);
  let rejecting = $state(false);
  let rejectError = $state<string | null>(null);
  function openReject(r: ReservationView) {
    rejectFor = r;
    reason = '';
    spam = false;
    rejectError = null;
    rejectOpen = true;
  }
  async function reject() {
    const r = rejectFor;
    if (!r) return;
    rejecting = true;
    rejectError = null;
    try {
      await rejectReservation(w.client, w.page.businessId, r.id, { reason, spam: canSpam && spam });
      rejectOpen = false;
      toast.success(
        spam
          ? m.tables_online_spam_done({ name: r.name })
          : m.tables_online_rejected({ name: r.name }),
      );
      void queue.refetch();
      onChanged();
    } catch (failure) {
      rejectError = writeMessage(failure);
    } finally {
      rejecting = false;
    }
  }
</script>

<p class="sr-only" aria-live="polite">{announce}</p>

{#if queue.isError && !queue.data}
  <!-- A failed read never looks like "nothing waiting". -->
  <div
    class="flex items-center justify-between gap-3 border-y py-3 text-sm"
    role="alert"
    data-testid="online-requests-error"
  >
    <p class="text-muted-foreground">{m.tables_online_load_failed()}</p>
    <Button variant="outline" size="sm" onclick={() => queue.refetch()}>{m.common_retry()}</Button>
  </div>
{:else if rows.length > 0}
  <section
    aria-labelledby="online-requests-title"
    class="flex flex-col"
    data-testid="online-requests"
  >
    <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b pb-2">
      <h2 id="online-requests-title" class="flex items-center gap-2 text-[1rem] font-semibold">
        {m.tables_online_title()}
        <Badge tone="warning" class="tabular-nums">{rows.length}</Badge>
      </h2>
      <p class="text-[0.8125rem] text-muted-foreground">{m.tables_online_hint()}</p>
    </div>
    <ul class="divide-y">
      {#each rows as r (r.id)}
        <li class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3" data-testid="online-request">
          <div class="flex w-24 shrink-0 flex-col">
            <span class="text-[0.8125rem] text-muted-foreground">{day(r)}</span>
            <span class="text-[1.0625rem] font-semibold tabular-nums">{r.time}</span>
          </div>
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-[0.9375rem] font-medium">{r.name}</span>
            <span class="truncate text-[0.8125rem] text-muted-foreground tabular-nums">
              {[m.tables_guests_count({ count: String(r.partySize) }), r.phone ?? r.phoneMasked]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {#if r.specialRequests}
              <span class="mt-0.5 line-clamp-2 text-[0.8125rem] text-foreground"
                >“{r.specialRequests}”</span
              >
            {/if}
          </div>
          {#if !readOnly && (canConfirm || canReject)}
            <div class="flex shrink-0 items-center gap-2">
              {#if canReject}
                <Button variant="outline" disabled={busy === r.id} onclick={() => openReject(r)}>
                  {m.tables_online_reject()}
                </Button>
              {/if}
              {#if canConfirm}
                <Button
                  class="min-w-24"
                  disabled={busy === r.id}
                  aria-busy={busy === r.id}
                  onclick={() => confirm(r)}
                >
                  <Icon name="check" size={16} />
                  {m.common_confirm()}
                </Button>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}

<ConfirmDialog
  bind:open={rejectOpen}
  title={rejectFor
    ? m.tables_online_reject_title({ name: rejectFor.name })
    : m.tables_online_reject()}
  description={spam ? m.tables_online_spam_body() : m.tables_online_reject_body()}
  confirmLabel={spam ? m.tables_online_spam_confirm() : m.tables_online_reject_confirm()}
  tone="destructive"
  busy={rejecting}
  onConfirm={reject}
>
  <div class="mt-3 flex flex-col gap-4">
    {#if !spam}
      <Field.Root>
        <Field.Label>{m.tables_online_reason()}</Field.Label>
        <Textarea
          bind:value={reason}
          rows={2}
          maxlength={TABLE_LIMITS.notesMax}
          placeholder={m.tables_online_reason_placeholder()}
        />
        <Field.Description>{m.tables_online_reason_hint()}</Field.Description>
      </Field.Root>
    {/if}
    {#if canSpam}
      <Field.Root orientation="horizontal" class="items-start gap-3">
        <Checkbox bind:checked={spam} data-testid="online-reject-spam" />
        <div class="flex flex-col gap-0.5">
          <Field.Label class="font-normal">{m.tables_online_spam()}</Field.Label>
          <Field.Description>{m.tables_online_spam_hint()}</Field.Description>
        </div>
      </Field.Root>
    {/if}
    {#if rejectError}<Alert tone="destructive">{rejectError}</Alert>{/if}
  </div>
</ConfirmDialog>
