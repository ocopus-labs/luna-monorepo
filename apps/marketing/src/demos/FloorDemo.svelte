<script lang="ts">
  import { TABLE_STATUS_META, chairPositions, type Chair } from '@ocopus/domain';
  import { seat, type FloorTable } from './service-core';
  import { service, started_, track } from './service.svelte';

  const W = 1000;
  const H = 640;
  let picked = $state<string | null>(null);
  let guests = $state(2);
  let announce = $state('');

  const pickedTable = $derived(service.tables.find((t) => t.id === picked) ?? null);

  type Look = 'free' | 'seated' | 'ordered' | 'booked';
  const LOOKS: readonly Look[] = ['free', 'seated', 'ordered', 'booked'];
  const look = (t: FloorTable): Look =>
    t.status === 'reserved' ? 'booked' : t.status === 'available' ? 'free' : t.ordered ? 'ordered' : 'seated';
  const LABEL: Record<Look, string> = {
    free: TABLE_STATUS_META.available.label,
    seated: TABLE_STATUS_META.occupied.label,
    ordered: 'Ordered',
    booked: TABLE_STATUS_META.reserved.label,
  };
  const chairs = (t: FloorTable): Chair[] => chairPositions(t.shape, t.capacity, { width: t.width, height: t.height });
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;

  // Announce tables that turn "ordered" because of another demo.
  let prev = new Map(service.tables.map((t) => [t.id, look(t)]));
  $effect(() => {
    for (const t of service.tables) {
      const now = look(t);
      if (prev.get(t.id) !== now && now === 'ordered') announce = `Table ${t.label} has ordered.`;
    }
    prev = new Map(service.tables.map((t) => [t.id, look(t)]));
  });

  function choose(t: FloorTable) {
    started_('tables');
    if (t.status !== 'available') {
      announce = `Table ${t.label}: ${LABEL[look(t)]}${t.guests ? `, ${t.guests} guests` : ''}.`;
      picked = null;
      return;
    }
    picked = t.id;
    guests = Math.min(4, t.capacity);
  }

  function confirmSeat() {
    if (!pickedTable) return;
    const t = seat(service, pickedTable.id, guests);
    if (!t) return;
    announce = `Seated ${t.guests} at table ${t.label}.`;
    track('demo_complete', { demo: 'tables' });
    picked = null;
  }
</script>

<div class="floor">
  <div class="floor-plan" style={`aspect-ratio: ${W} / ${H}`}>
    <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
      <rect x="1" y="1" width={W - 2} height={H - 2} rx="10" class="floor-room" />
      <rect x={W - 150} y={H - 40} width="120" height="10" rx="3" class="floor-fixture" />
      <text x={W - 90} y={H - 50} text-anchor="middle" class="floor-fixture-label">Entrance</text>
      <rect x="30" y={H - 22} width="220" height="10" rx="3" class="floor-fixture" />
      <text x="140" y={H - 30} text-anchor="middle" class="floor-fixture-label">Pass</text>
      {#each service.tables as t (t.id)}
        {@const lk = look(t)}
        <g transform={`translate(${t.x} ${t.y})`} class="floor-table" data-look={lk}>
          {#each chairs(t) as c, i (i)}
            <rect
              x={-(c.kind === 'bench' ? (c.length ?? 60) : c.kind === 'stool' ? 24 : 34) / 2}
              y={-(c.kind === 'stool' ? 24 : 24) / 2}
              width={c.kind === 'bench' ? (c.length ?? 60) : c.kind === 'stool' ? 24 : 34}
              height={c.kind === 'stool' ? 24 : 24}
              rx={c.kind === 'stool' ? 12 : 6}
              transform={`translate(${c.x} ${c.y}) rotate(${c.angle})`}
              class="floor-chair"
            />
          {/each}
          {#if t.shape === 'round' || t.shape === 'high_top'}
            <circle r={t.width / 2} class="floor-top" />
          {:else if t.shape === 'oval'}
            <ellipse rx={t.width / 2} ry={t.height / 2} class="floor-top" />
          {:else}
            <rect x={-t.width / 2} y={-t.height / 2} width={t.width} height={t.height} rx="10" class="floor-top" />
          {/if}
          <text y="-4" text-anchor="middle" class="floor-num">{t.label}</text>
          <text y="20" text-anchor="middle" class="floor-state">{LABEL[lk]}{t.guests && lk !== 'free' ? ` · ${t.guests}` : ''}</text>
        </g>
      {/each}
    </svg>
    {#each service.tables as t (t.id)}
      <button
        type="button"
        class="floor-hit"
        style={`left:${pct(t.x - t.width / 2 - 20, W)};top:${pct(t.y - t.height / 2 - 20, H)};width:${pct(t.width + 40, W)};height:${pct(t.height + 40, H)}`}
        aria-label={`Table ${t.label}, ${t.capacity} seats, ${LABEL[look(t)]}${t.status === 'available' ? '. Seat a walk-in' : ''}`}
        aria-pressed={picked === t.id}
        onclick={() => choose(t)}
      ></button>
    {/each}
  </div>

  <div class="floor-bar">
    {#if pickedTable}
      <div role="group" aria-label={`Seat a walk-in at table ${pickedTable.label}`} class="flex flex-wrap items-center gap-2">
        <span class="font-semibold">Seat at {pickedTable.label}:</span>
        {#each Array.from({ length: pickedTable.capacity }, (_, i) => i + 1) as n (n)}
          <button type="button" class="demo-btn guests" aria-pressed={guests === n} aria-label={`${n} ${n === 1 ? 'guest' : 'guests'}`} onclick={() => (guests = n)}>{n}</button>
        {/each}
        <button type="button" class="demo-btn demo-go" onclick={confirmSeat}>Seat {guests}</button>
        <button type="button" class="demo-reset" onclick={() => (picked = null)}>Cancel</button>
      </div>
    {:else}
      <ul class="floor-legend" role="list" aria-label="Legend">
        {#each LOOKS as k (k)}
          <li><span class="floor-key" data-look={k} aria-hidden="true"></span>{LABEL[k]}</li>
        {/each}
      </ul>
      <p class="text-[0.875rem] text-ink-muted">Tap a free table to seat a walk-in.</p>
    {/if}
  </div>
  <p class="sr-only" aria-live="polite">{announce}</p>
</div>
