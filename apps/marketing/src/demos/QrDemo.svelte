<script lang="ts">
  import { ITEM_STATUS_META } from '@ocopus/domain';
  import { MENU, money } from './bill';
  import { sendOrder } from './service-core';
  import { reveal, service, started_, track } from './service.svelte';

  interface Props {
    /** The demo restaurant's name, shown in the storefront header. */
    restaurant: string;
  }
  const { restaurant }: Props = $props();

  const TABLE = 'T4';
  const ITEMS = MENU.filter((m) => ['masala-dosa', 'paneer-tikka', 'masala-chai', 'lime-soda'].includes(m.id));

  let screen = $state<'scan' | 'menu' | 'placed'>('scan');
  let cart = $state<Record<string, number>>({});
  let kot = $state<number | null>(null);
  let problem = $state('');
  let announce = $state('');

  const items = $derived(ITEMS.filter((i) => (cart[i.id] ?? 0) > 0));
  const count = $derived(items.reduce((n, i) => n + (cart[i.id] ?? 0), 0));
  const subtotal = $derived(items.reduce((n, i) => n + i.paise * (cart[i.id] ?? 0), 0));
  const ticket = $derived(kot === null ? null : (service.tickets.find((t) => t.kot === kot) ?? null));
  const progress = $derived.by(() => {
    if (!ticket) return 'Sent';
    if (ticket.bumped || ticket.lines.every((l) => l.status === 'ready')) return ITEM_STATUS_META.ready.label;
    if (ticket.lines.some((l) => l.status !== 'pending')) return ITEM_STATUS_META.preparing.label;
    return 'Sent';
  });

  function scan() {
    started_('qr');
    screen = 'menu';
    announce = `${restaurant}, table ${TABLE}. Menu open.`;
  }

  function add(id: string, delta: number) {
    started_('qr');
    const n = Math.max(0, (cart[id] ?? 0) + delta);
    cart = { ...cart, [id]: n };
    announce = `${count} in your order.`;
  }

  function place() {
    problem = '';
    const r = sendOrder(service, {
      source: 'guest',
      table: TABLE,
      lines: items.map((i) => ({ name: i.name, qty: cart[i.id] ?? 0 })),
    });
    if (!r.ok) {
      problem =
        r.reason === 'not-seated'
          ? `Table ${TABLE} isn’t seated yet. Only a seated table can order, so ask the staff to seat you first.`
          : 'Add something first.';
      announce = problem;
      return;
    }
    kot = r.ticket.kot;
    screen = 'placed';
    cart = {};
    announce = `Order placed. Sent to the kitchen as KOT ${kot}.`;
    track('demo_complete', { demo: 'qr' });
  }

  function reset() {
    screen = 'scan';
    cart = {};
    kot = null;
    problem = '';
    announce = 'Demo reset.';
  }
</script>

<div class="qr">
  <div class="device device-phone mx-auto" data-phase="night">
    <div class="device-screen store">
      <div class="store-head">
        <span class="store-name">{restaurant}</span>
        <span class="store-table">Table {TABLE}</span>
      </div>
      {#if screen === 'scan'}
        <div class="store-body store-scan">
          <p class="store-title">Scan to order</p>
          <p class="store-sub">Guests point their camera at the QR on the table. No app to download.</p>
          <button type="button" class="store-cta" onclick={scan}>Scan {TABLE}’s QR</button>
        </div>
      {:else if screen === 'menu'}
        <div class="store-body">
          <p class="store-title">Menu</p>
          <ul class="store-list" role="list">
            {#each ITEMS as i (i.id)}
              {@const n = cart[i.id] ?? 0}
              <li class="store-item">
                <span>
                  <span class="store-item-name">{i.name}</span>
                  <span class="store-item-price tabular">{money(i.paise)}</span>
                </span>
                {#if n === 0}
                  <button type="button" class="store-add" aria-label={`Add ${i.name}, ${money(i.paise)}, example price`} onclick={() => add(i.id, 1)}>Add</button>
                {:else}
                  <span class="store-step">
                    <button type="button" aria-label={`One less ${i.name}`} onclick={() => add(i.id, -1)}>−</button>
                    <span class="tabular" aria-label={`${n} ${i.name}`}>{n}</span>
                    <button type="button" aria-label={`One more ${i.name}`} onclick={() => add(i.id, 1)}>+</button>
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
          {#if problem}<p class="store-problem" role="alert">{problem}</p>{/if}
          <button type="button" class="store-cta" disabled={count === 0} onclick={place}>
            {count === 0 ? 'Add a dish' : `Place order · ${count} · ${money(subtotal)}`}
          </button>
        </div>
      {:else}
        <div class="store-body store-scan">
          <p class="store-title">Sent to the kitchen</p>
          <p class="store-sub">KOT #{kot} · Table {TABLE}</p>
          <ol class="store-steps" aria-label="Order status">
            {#each ['Sent', ITEM_STATUS_META.preparing.label, ITEM_STATUS_META.ready.label] as label, i (label)}
              {@const reached = ['Sent', ITEM_STATUS_META.preparing.label, ITEM_STATUS_META.ready.label].indexOf(progress) >= i}
              <li data-reached={reached} aria-current={progress === label ? 'step' : undefined}>{label}</li>
            {/each}
          </ol>
          <a href="#beat-kds" class="store-link" onclick={(e) => { e.preventDefault(); reveal('beat-kds'); }}>See it on the kitchen pass</a>
        </div>
      {/if}
    </div>
  </div>
  <div class="mt-4 flex items-center justify-between">
    <p class="text-[0.875rem] text-ink-muted">Example prices. A demo, not a real restaurant.</p>
    <button type="button" class="demo-reset" onclick={reset}>Reset demo</button>
  </div>
  <p class="sr-only" aria-live="polite">{announce}</p>
</div>
