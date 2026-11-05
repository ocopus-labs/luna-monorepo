<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import Icon from '../icons/Icon.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import Input from '../input/Input.svelte';
  import { getFieldContext } from '../field/context';
  import { publicToken } from './config';
  import {
    createPlaceClient,
    type Place,
    type PlaceClient,
    type PlaceSuggestion,
    type SearchBias,
  } from './geocode';
  import {
    clearRecent,
    readRecent,
    rememberRecent,
    type RecentPlace,
    type RecentStore,
  } from './recent';

  /**
   * Place and address search on Mapbox Search Box (MAP-2): an ARIA 1.2
   * combobox (`role="combobox"` input, `aria-activedescendant` into a
   * listbox), keyboard-first: arrows move, Enter picks, Escape closes then
   * clears.
   *
   * - Debounced (`debounceMs`), only from `minChars`, and a new keystroke
   *   cancels the request in flight. Suggest + retrieve share one session
   *   token: one billed session per search.
   * - Biased to the business (`bias.proximity`, `bias.country`).
   * - Recent picks, only with a `recent` store from the app (`recent.ts`), shown on focus.
   * - Sends only the typed text (and the bias point): see `geocode.ts`.
   *
   * Inside a `Field.Root` the field's label names it; otherwise `label` does.
   */
  interface Props {
    /** Public `pk.` token (ignored when `client` is given). */
    token?: string;
    /** A client to use instead (tests, stories, a shared session). */
    client?: PlaceClient;
    bias?: SearchBias;
    /** The accessible name when not inside a `Field.Root`. */
    label?: string;
    placeholder?: string;
    minChars?: number;
    debounceMs?: number;
    /** Keep and show recent picks here (off when absent; see `recent.ts`). */
    recent?: RecentStore | null;
    disabled?: boolean;
    /** The person chose a place (retrieved, with its point and address). */
    onPick: (place: Place) => void;
    class?: string;
  }

  let {
    token = '',
    client: clientProp,
    bias = {},
    label,
    placeholder,
    minChars = 3,
    debounceMs = 250,
    recent: recentStore = null,
    disabled,
    onPick,
    class: className,
  }: Props = $props();

  type Status = 'idle' | 'searching' | 'done' | 'failed' | 'offline' | 'retrieving';

  const field = getFieldContext();
  const uid = $props.id();
  const listId = `place-list-${uid}`;
  const statusId = `place-status-${uid}`;
  const optionId = (i: number) => `place-opt-${uid}-${i}`;

  const client = $derived.by<PlaceClient | null>(() => {
    if (clientProp) return clientProp;
    const pk = publicToken(token);
    return pk ? createPlaceClient({ token: pk }) : null;
  });

  let query = $state('');
  let open = $state(false);
  let active = $state(-1);
  let status = $state<Status>('idle');
  let suggestions = $state<PlaceSuggestion[]>([]);
  let recents = $state<RecentPlace[]>(readRecent(untrack(() => recentStore)));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: AbortController | null = null;

  const showRecent = $derived(
    !!recentStore && query.trim().length < minChars && recents.length > 0,
  );
  type Row = { kind: 'suggestion'; s: PlaceSuggestion } | { kind: 'recent'; r: RecentPlace };
  const rows = $derived<Row[]>(
    showRecent
      ? recents.map((r) => ({ kind: 'recent', r }))
      : suggestions.map((s) => ({ kind: 'suggestion', s })),
  );
  const expanded = $derived(open && (rows.length > 0 || (status !== 'idle' && !showRecent)));

  const statusText = $derived.by(() => {
    if (!open) return status === 'retrieving' ? m.ui_place_search_retrieving() : '';
    if (showRecent) return m.ui_place_search_recent_count({ count: recents.length });
    switch (status) {
      case 'searching':
        return m.ui_place_search_searching();
      case 'retrieving':
        return m.ui_place_search_retrieving();
      case 'failed':
        return m.ui_place_search_failed();
      case 'offline':
        return m.ui_place_search_offline();
      case 'done':
        return suggestions.length
          ? m.ui_place_search_results({ count: suggestions.length })
          : m.ui_place_search_none();
      default:
        return '';
    }
  });

  /** Superseded by newer input (a fresh read: TS narrows `aborted` across awaits). */
  const stale = (ctrl: AbortController) => ctrl.signal.aborted;
  const offline = () => globalThis.navigator?.onLine === false;

  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
    inFlight?.abort();
    inFlight = null;
  }

  async function search(q: string) {
    if (!client) return;
    if (offline()) {
      status = 'offline';
      return;
    }
    const ctrl = new AbortController();
    inFlight = ctrl;
    status = 'searching';
    try {
      const found = await client.suggest(q, bias, ctrl.signal);
      if (ctrl.signal.aborted) return;
      suggestions = found;
      active = -1;
      status = 'done';
    } catch {
      if (stale(ctrl)) return;
      suggestions = [];
      status = offline() ? 'offline' : 'failed';
    } finally {
      if (inFlight === ctrl) inFlight = null;
    }
  }

  function onInput(value: string) {
    query = value;
    open = true;
    active = -1;
    cancel();
    const q = value.trim();
    if (q.length < minChars) {
      suggestions = [];
      status = 'idle';
      return;
    }
    status = 'searching';
    timer = setTimeout(() => void search(q), debounceMs);
  }

  async function choose(row: Row) {
    cancel();
    open = false;
    active = -1;
    if (row.kind === 'recent') {
      query = row.r.label;
      recents = rememberRecent(recentStore, row.r);
      onPick({
        placeId: row.r.placeId,
        at: row.r.at,
        name: '',
        label: row.r.label,
        address: emptyAddress(),
      });
      return;
    }
    if (!client) return;
    status = 'retrieving';
    const ctrl = new AbortController();
    inFlight = ctrl;
    try {
      const place = await client.retrieve(row.s.id, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (!place) {
        status = 'failed';
        open = true;
        return;
      }
      status = 'idle';
      query = place.label;
      recents = rememberRecent(recentStore, {
        placeId: place.placeId,
        label: place.label,
        at: place.at,
      });
      onPick(place);
    } catch {
      if (stale(ctrl)) return;
      status = 'failed';
      open = true;
    } finally {
      if (inFlight === ctrl) inFlight = null;
    }
  }

  const emptyAddress = () => ({
    line1: '',
    landmark: '',
    area: '',
    city: '',
    state: '',
    pincode: '',
    country: '',
  });

  function keydown(e: KeyboardEvent) {
    const n = rows.length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        open = true;
        if (n) active = (active + 1) % n;
        break;
      case 'ArrowUp':
        e.preventDefault();
        open = true;
        if (n) active = active <= 0 ? n - 1 : active - 1;
        break;
      case 'Home':
      case 'End':
        if (!expanded || !n) return;
        e.preventDefault();
        active = e.key === 'Home' ? 0 : n - 1;
        break;
      case 'Enter': {
        const row = expanded && active >= 0 ? rows[active] : undefined;
        if (row) {
          e.preventDefault();
          void choose(row);
        }
        break;
      }
      case 'Escape':
        if (expanded) {
          e.preventDefault();
          open = false;
          active = -1;
        } else if (query) {
          e.preventDefault();
          clear();
        }
        break;
      case 'Tab':
        open = false;
        break;
    }
  }

  function clear() {
    cancel();
    query = '';
    suggestions = [];
    status = 'idle';
    active = -1;
  }

  function forgetRecent() {
    clearRecent(recentStore);
    recents = [];
  }

  // Keep the active option in view while arrowing through a long list.
  $effect(() => {
    if (active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
  });

  onDestroy(cancel);
</script>

<div class={cn('relative', className)}>
  <div class="relative">
    <span
      class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
    >
      <Icon name="search" size={20} />
    </span>
    <Input
      type="search"
      value={query}
      oninput={(e) => onInput(e.currentTarget.value)}
      onkeydown={keydown}
      onfocus={() => (open = true)}
      onblur={() => {
        open = false;
        active = -1;
      }}
      role="combobox"
      aria-label={field ? undefined : (label ?? m.ui_place_search_label())}
      aria-autocomplete="list"
      aria-expanded={expanded}
      aria-controls={listId}
      aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
      aria-describedby={statusId}
      autocomplete="off"
      autocapitalize="off"
      spellcheck={false}
      enterkeyhint="search"
      maxlength={256}
      placeholder={placeholder ?? m.ui_place_search_placeholder()}
      {disabled}
      class="pr-11 pl-10 [&::-webkit-search-cancel-button]:hidden"
    />
    {#if query}
      <span class="absolute inset-y-0 right-0 flex items-center">
        <IconButton
          label={m.ui_place_search_clear()}
          icon="close"
          variant="ghost"
          size="sm"
          onpointerdown={(e) => e.preventDefault()}
          onclick={clear}
        />
      </span>
    {/if}
  </div>

  <div
    class={cn(
      'absolute inset-x-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg',
      !expanded && 'hidden',
    )}
  >
    {#if showRecent}
      <div class="flex items-center justify-between px-3 pt-2 pb-1">
        <p class="text-xs font-medium text-muted-foreground" aria-hidden="true">
          {m.ui_place_search_recent()}
        </p>
        <button
          type="button"
          class="cursor-pointer rounded text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          tabindex="-1"
          onpointerdown={(e) => e.preventDefault()}
          onclick={forgetRecent}
        >
          {m.ui_place_search_recent_clear()}
        </button>
      </div>
    {/if}
    <ul
      id={listId}
      role="listbox"
      aria-label={showRecent ? m.ui_place_search_recent() : m.ui_place_search_list()}
      class="max-h-72 overflow-y-auto p-1"
    >
      {#each rows as row, i (row.kind === 'recent' ? `r${i}` : row.s.id)}
        {@const title = row.kind === 'recent' ? row.r.label : row.s.name}
        {@const detail = row.kind === 'recent' ? '' : row.s.detail}
        <!-- Keys stay on the input (aria-activedescendant): an option is never focused. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id={optionId(i)}
          role="option"
          aria-selected={i === active}
          class={cn(
            'flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-3 py-2 text-sm select-none',
            i === active && 'bg-muted',
          )}
          onpointerdown={(e) => e.preventDefault()}
          onclick={() => void choose(row)}
          onpointermove={() => (active = i)}
        >
          <Icon
            name={row.kind === 'recent' ? 'history' : 'map-point'}
            size={16}
            class="mt-0.5 shrink-0 text-muted-foreground"
          />
          <span class="flex min-w-0 flex-col">
            <span class="truncate font-medium text-foreground">{title}</span>
            {#if detail}<span class="truncate text-xs text-muted-foreground">{detail}</span>{/if}
          </span>
        </li>
      {/each}
    </ul>
    {#if !showRecent && rows.length === 0 && statusText}
      <p class="px-3 py-3 text-sm text-muted-foreground" aria-hidden="true">{statusText}</p>
    {/if}
    {#if !showRecent && rows.length > 0}
      <!-- Mapbox's terms: search results off a Mapbox map carry its credit. -->
      <p class="border-t px-3 py-1.5 text-right text-[0.6875rem] text-muted-foreground">
        {m.ui_place_search_credit()}
      </p>
    {/if}
  </div>
  <p id={statusId} class="sr-only" aria-live="polite" aria-atomic="true">{statusText}</p>
</div>
