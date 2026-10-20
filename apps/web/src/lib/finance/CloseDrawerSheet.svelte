<script lang="ts">
  import {
    ApiError,
    closeDrawer,
    toMinorUnits,
    toPresentedError,
    uiDateLocale,
    type DrawerDeviceWarning,
    type DrawerSessionDetail,
    type PolicyClient,
  } from '@ocopus/client-core';
  import {
    denominationTotalMinor,
    denominationsFor,
    drawerNoteRequired,
    DRAWER_NOTE_MAX_LENGTH,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    DenominationCounter,
    Field,
    Icon,
    MoneyInput,
    SegmentedControl,
    Sheet,
    Textarea,
    cn,
  } from '@ocopus/ui';
  import { differenceView, money } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Close the drawer (finance-brief §5.2, FIN-FR-25/-26). Two modes, each
   * keeping its own value: count notes and coins, or enter the total. The
   * result line compares with the server's expected amount, except in a
   * blind count (D7): STAFF get no expected amount from the API, so they see
   * only what they counted, before and after closing. A note is required at
   * a difference of ₹100 or more (D6); in a blind count only the server knows,
   * and asks for the note without saying by how much. The server re-checks
   * all of it; a close that lost the race says "Someone else closed this
   * drawer".
   */
  interface Props {
    open: boolean;
    businessId: string;
    session: DrawerSessionDetail;
    currency: string;
    blind: boolean;
    client: PolicyClient;
    onClosed: (session: DrawerSessionDetail) => void;
    onConflict: () => void;
    /**
     * OFF-06 (offline-write-brief §8.3): tills that may still hold offline
     * sales (unsent commands, or not seen lately). Names and counts only.
     */
    devices?: DrawerDeviceWarning[];
    timezone?: string;
  }
  let {
    open = $bindable(false),
    businessId,
    session,
    currency,
    blind,
    client,
    onClosed,
    onConflict,
    devices = [],
    timezone = 'Asia/Kolkata',
  }: Props = $props();

  const seen = (iso: string | null) => {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat(uiDateLocale(), {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: timezone,
      }).format(Date.parse(iso));
    } catch {
      return '';
    }
  };

  const set = $derived(denominationsFor(currency));
  const rows = $derived(
    (set ?? []).map((d) => ({
      key: d.key,
      kind: d.kind,
      label: money(d.value, currency).replace(/\.00$/, ''),
    })),
  );

  let mode = $state<'count' | 'total'>('count');
  let counts = $state<Record<string, number>>({});
  let totalText = $state('');
  let notes = $state('');
  let step = $state<'count' | 'confirm'>('count');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let noteError = $state(false);
  /** Blind count: the server said this close needs a note. */
  let noteAsked = $state(false);
  let cancelRef = $state<HTMLButtonElement | null>(null);
  let noteRef = $state<HTMLTextAreaElement | null>(null);

  $effect(() => {
    if (open) {
      mode = set ? 'count' : 'total';
      counts = {};
      totalText = '';
      notes = '';
      step = 'count';
      error = null;
      noteError = false;
      noteAsked = false;
    }
  });

  /** What was counted, in minor units (the denomination sum is the shared domain rule the server re-checks). */
  const countedMinor = $derived.by<number | null>(() => {
    if (mode === 'count') return set ? denominationTotalMinor(counts, set) : null;
    try {
      return totalText.trim() ? Number(toMinorUnits(totalText, currency)) : null;
    } catch {
      return null;
    }
  });
  const expectedMinor = $derived(
    blind || session.expectedAmount === null ? null : Math.round(session.expectedAmount * 100),
  );
  const differenceMinor = $derived(
    countedMinor === null || expectedMinor === null ? null : countedMinor - expectedMinor,
  );
  const diff = $derived(
    differenceMinor === null ? null : differenceView(differenceMinor / 100, currency),
  );
  const needsNote = $derived(
    blind
      ? noteAsked
      : differenceMinor !== null && drawerNoteRequired(differenceMinor / 100, currency),
  );
  const toneText = {
    success: 'text-success',
    warning: 'text-warning-soft-foreground',
    destructive: 'text-destructive',
    neutral: 'text-muted-foreground',
  } as const;

  function review() {
    error = null;
    if (countedMinor === null) {
      error = mode === 'count' ? m.finance_close_count_error() : m.finance_close_total_error();
      return;
    }
    if (needsNote && !notes.trim()) {
      noteError = true;
      return;
    }
    step = 'confirm';
    queueMicrotask(() => cancelRef?.focus());
  }

  async function submit() {
    if (countedMinor === null || busy) return;
    if (needsNote && !notes.trim()) {
      noteError = true;
      return;
    }
    busy = true;
    error = null;
    try {
      const closed = await closeDrawer(client, businessId, {
        actualAmount: countedMinor / 100,
        ...(mode === 'count'
          ? { denominations: Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)) }
          : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        sessionId: session.id,
      });
      open = false;
      onClosed(closed);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DRAWER_NOT_OPEN') {
        open = false;
        onConflict();
      } else if (e instanceof ApiError && e.code === 'DRAWER_NOTE_REQUIRED') {
        noteAsked = true;
        noteError = true;
        error = blind ? null : toPresentedError(e).message;
        // The note field appears on this step for a blind count: take the user to it.
        if (blind) queueMicrotask(() => noteRef?.focus());
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <header class="flex flex-col gap-1 border-b px-6 pt-6 pb-4">
      <Sheet.Title class="text-[1.25rem] leading-7 font-semibold tracking-tight">
        {step === 'confirm' ? m.finance_close_confirm_title() : m.finance_close_title()}
      </Sheet.Title>
      <Sheet.Description class="text-[0.8125rem] text-muted-foreground">
        {#if step === 'confirm'}{blind
            ? m.finance_close_check_count()
            : m.finance_close_check_figures()}
        {:else if expectedMinor === null}{m.finance_close_blind_desc()}
        {:else}{m.finance_close_expected_desc({
            amount: money(expectedMinor / 100, currency),
          })}{/if}
      </Sheet.Description>
      {#if step === 'count' && session.openedBy?.name}
        <!-- QA P2-7: the difference is always the opener's shift. -->
        <p class="text-[0.8125rem] text-muted-foreground" data-close-opener>
          {m.finance_close_opened_by({ name: session.openedBy.name })}
        </p>
      {/if}
    </header>

    {#if step === 'count'}
      <div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {#if devices.length > 0}
          <div data-drawer-devices>
            <Alert tone="warning" role="none" title={m.finance_close_devices_title()}>
              <ul class="mt-1 flex flex-col gap-0.5">
                {#each devices as d (d.id)}
                  {@const device = `${d.name}${d.code ? ` (${d.code})` : ''}`}
                  <li>
                    {d.reason === 'unsynced'
                      ? m.finance_close_device_unsent({ device, count: d.outboxPending ?? 0 })
                      : m.finance_close_device_seen({ device, time: seen(d.lastSeenAt) })}
                  </li>
                {/each}
              </ul>
              <p class="mt-1">
                {m.finance_close_devices_note()}
              </p>
            </Alert>
          </div>
        {/if}
        {#if set}
          <SegmentedControl
            value={mode}
            size="touch"
            block
            options={[
              { value: 'count', label: m.finance_close_mode_count() },
              { value: 'total', label: m.finance_close_mode_total() },
            ]}
            onValueChange={(v) => (mode = v === 'total' ? 'total' : 'count')}
            aria-label={m.finance_close_mode_aria()}
          />
        {/if}
        {#if mode === 'count' && set}
          <DenominationCounter
            denominations={rows}
            bind:counts
            lineTotal={(k, n) => money((set.find((d) => d.key === k)?.value ?? 0) * n, currency)}
          />
        {:else}
          <Field.Root required>
            <Field.Label>{m.finance_close_counted_total()}</Field.Label>
            <MoneyInput bind:value={totalText} {currency} class="h-12 text-lg" />
            {#if !set}<Field.Description
                >{m.finance_close_no_denoms({ currency })}</Field.Description
              >{/if}
          </Field.Root>
        {/if}

        <Field.Root invalid={noteError && needsNote && !notes.trim()} required={needsNote}>
          <Field.Label
            >{needsNote ? m.finance_close_notes() : m.finance_close_notes_optional()}</Field.Label
          >
          <Textarea
            bind:value={notes}
            rows={3}
            maxlength={DRAWER_NOTE_MAX_LENGTH}
            placeholder={m.finance_close_notes_placeholder()}
          />
          {#if noteError && needsNote && !notes.trim()}
            <Field.Error
              >{blind
                ? m.finance_close_note_needed_blind()
                : m.finance_close_note_needed({ amount: money(100, currency) })}</Field.Error
            >
          {:else}
            <Field.Description>{notes.length}/{DRAWER_NOTE_MAX_LENGTH}</Field.Description>
          {/if}
        </Field.Root>
        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      </div>

      <footer class="flex flex-col gap-3 border-t px-6 py-4" aria-live="polite">
        <p
          class="flex flex-wrap items-baseline justify-between gap-2 text-[0.9375rem] tabular-nums"
        >
          <span class="text-muted-foreground"
            >{m.finance_close_counted_label()}
            <span class="font-semibold text-foreground"
              >{countedMinor === null ? '—' : money(countedMinor / 100, currency)}</span
            ></span
          >
          {#if !blind && diff}
            <span class={cn('inline-flex items-center gap-1 font-semibold', toneText[diff.tone])}>
              {#if diff.icon}<Icon name={diff.icon} size={16} />{/if}{diff.label}
            </span>
          {/if}
        </p>
        <div class="flex justify-end gap-2">
          <Button variant="outline" size="touch" onclick={() => (open = false)}
            >{m.common_cancel()}</Button
          >
          <Button size="touch" onclick={review}>{m.finance_close_title()}</Button>
        </div>
      </footer>
    {:else}
      <div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        <dl class="divide-y border-y text-[0.9375rem] tabular-nums">
          {#if expectedMinor !== null}
            <div class="flex justify-between py-3">
              <dt class="text-muted-foreground">{m.finance_close_expected()}</dt>
              <dd class="text-foreground">{money(expectedMinor / 100, currency)}</dd>
            </div>
          {/if}
          <div class="flex justify-between py-3">
            <dt class="text-muted-foreground">{m.finance_close_counted_label()}</dt>
            <dd class="text-foreground">{money((countedMinor ?? 0) / 100, currency)}</dd>
          </div>
          {#if diff}<div class="flex justify-between py-3">
              <dt class="font-medium text-foreground">{m.finance_difference()}</dt>
              <dd
                class={cn(
                  'inline-flex items-center gap-1 font-semibold',
                  diff ? toneText[diff.tone] : '',
                )}
              >
                {#if diff?.icon}<Icon name={diff.icon} size={16} />{/if}{diff?.label}
              </dd>
            </div>{/if}
        </dl>
        {#if blind && needsNote}
          <Field.Root invalid={noteError && !notes.trim()} required>
            <Field.Label>{m.finance_close_notes()}</Field.Label>
            <Textarea
              bind:value={notes}
              bind:ref={noteRef}
              rows={3}
              maxlength={DRAWER_NOTE_MAX_LENGTH}
              placeholder={m.finance_close_notes_placeholder()}
            />
            {#if noteError && !notes.trim()}<Field.Error
                >{m.finance_close_note_needed_blind()}</Field.Error
              >{/if}
          </Field.Root>
        {:else if notes.trim()}
          <p class="text-[0.875rem] text-muted-foreground">
            {m.finance_close_note_line({ note: notes.trim() })}
          </p>
        {/if}
        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      </div>
      <footer class="flex justify-end gap-2 border-t px-6 py-4">
        <Button bind:ref={cancelRef} variant="outline" size="touch" onclick={() => (step = 'count')}
          >{m.common_back()}</Button
        >
        <Button size="touch" disabled={busy} onclick={submit}
          >{busy ? m.finance_close_busy() : m.finance_close_title()}</Button
        >
      </footer>
    {/if}
  </Sheet.Content>
</Sheet.Root>
