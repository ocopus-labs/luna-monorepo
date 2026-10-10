<script lang="ts">
  import { ITEM_STATUS_META, KDS_THRESHOLDS, ageBand } from '@ocopus/domain';
  import { onMount } from 'svelte';
  import { advanceLine, bump, clock, RUSH_START_SEC, tick, type Ticket } from './service-core';
  import { service, started_, track } from './service.svelte';

  const open = $derived(service.tickets.filter((t) => !t.bumped));
  let announce = $state('');
  let seen = new Set(service.tickets.map((t) => t.kot));

  const BAND_LABEL = { normal: 'On time', warning: 'Waiting', critical: 'Late' } as const;
  const band = (t: Ticket) => ageBand(t.ageSec * 1000);
  const where = (t: Ticket) => (t.table ? `Table ${t.table}` : 'Takeaway');
  const from = (t: Ticket) => (t.source === 'guest' ? 'Guest QR' : t.source === 'counter' ? 'Counter' : null);

  // Announce arrivals from the other demos.
  $effect(() => {
    for (const t of service.tickets) {
      if (seen.has(t.kot)) continue;
      seen = new Set(seen).add(t.kot);
      announce = `New ticket: KOT ${t.kot}, ${where(t)}, from the ${t.source === 'guest' ? 'guest’s phone' : 'counter'}.`;
    }
  });

  let root: HTMLElement;

  onMount(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.hasAttribute('data-lite');
    // M5: replay the rush ticket's last minutes, once per visit.
    const rush = service.tickets.find((t) => t.rush && !t.bumped);
    if (rush && !reduce) rush.ageSec = RUSH_START_SEC;

    let visible = false;
    const io = new IntersectionObserver(([e]) => (visible = !!e?.isIntersecting));
    io.observe(root);
    const id = setInterval(() => {
      if (visible && document.visibilityState === 'visible') tick(service, 1);
    }, 1000);
    return () => {
      clearInterval(id);
      io.disconnect();
    };
  });

  function step(t: Ticket, i: number) {
    started_('kds');
    const next = advanceLine(service, t.kot, i);
    const l = t.lines[i];
    if (next && l) announce = `${l.qty} ${l.name}: ${ITEM_STATUS_META[next].label}.`;
  }

  function complete(t: Ticket) {
    started_('kds');
    if (!bump(service, t.kot)) return;
    announce = `KOT ${t.kot} complete.`;
    track('demo_complete', { demo: 'kds' });
    if (t.source !== 'seed') track('demo_chain');
  }
</script>

<div bind:this={root} class="kds">
  {#if open.length === 0}
    <p class="kds-empty">The pass is clear. Send an order from the counter or a guest’s phone.</p>
  {:else}
    <ul class="kds-grid" role="list">
      {#each open as t (t.kot)}
        {@const b = band(t)}
        <li class="kot" data-band={b}>
          <div class="kot-head">
            <span>
              <span class="font-bold">#{t.kot}</span> · {where(t)}
              {#if from(t)}<span class="kot-src">{from(t)}</span>{/if}
            </span>
            <span class="kot-age tabular" aria-label={`Waiting ${clock(t.ageSec)} minutes, ${BAND_LABEL[b]}`}>
              {#if b === 'critical'}<span class="kot-late">Late</span>{/if}
              {clock(t.ageSec)}
            </span>
          </div>
          <ul class="kot-lines" role="list">
            {#each t.lines as l, i (i)}
              <li>
                <button
                  type="button"
                  class="kot-line"
                  data-status={l.status}
                  disabled={l.status === 'ready'}
                  aria-label={`${l.qty} ${l.name}${l.note ? `, ${l.note}` : ''}: ${ITEM_STATUS_META[l.status].label}${l.status === 'ready' ? '' : '. Tap to move on'}`}
                  onclick={() => step(t, i)}
                >
                  <span><span class="font-bold">{l.qty} ×</span> {l.name}{#if l.note}<span class="kot-note">{l.note}</span>{/if}</span>
                  <span class="kot-status">{ITEM_STATUS_META[l.status].label}</span>
                </button>
              </li>
            {/each}
          </ul>
          <button type="button" class="kot-done" onclick={() => complete(t)}>Complete</button>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="kds-foot">
    Tap a line to start it, tap again when it’s ready. Tickets turn amber at {KDS_THRESHOLDS.warnMinutes} minutes and
    red at {KDS_THRESHOLDS.criticalMinutes}. The timers run faster here than in a real kitchen.
  </p>
  <p class="sr-only" aria-live="polite">{announce}</p>
</div>
