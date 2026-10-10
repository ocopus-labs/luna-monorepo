<script lang="ts">
  import { addLine, MENU, money, removeOne, totals, type BillLine, type MenuItem } from './bill';
  import { sendOrder } from './service-core';
  import { reveal, service, started_, track } from './service.svelte';

  type Pay = 'cash' | 'upi' | 'split';
  type OrderType = 'dine_in' | 'takeaway';

  const DINE_TABLE = 'T2';
  const PAYS: ReadonlyArray<[Pay, string]> = [
    ['cash', 'Cash'],
    ['upi', 'UPI'],
    ['split', 'Split'],
  ];
  const START: BillLine[] = addLine(addLine([], MENU[0]!, 'plain'), MENU[3]!);

  let lines = $state<BillLine[]>(START);
  let orderType = $state<OrderType>('dine_in');
  let pay = $state<Pay>('upi');
  let picking = $state<MenuItem | null>(null);
  let option = $state('plain');
  let sent = $state<number | null>(null);
  let announce = $state('');

  const bill = $derived(totals(lines));
  const count = $derived(lines.reduce((n, l) => n + l.qty, 0));

  function tap(item: MenuItem) {
    started_('pos');
    sent = null;
    if (item.options) {
      picking = item;
      option = item.options[0]!.id;
      return;
    }
    lines = addLine(lines, item);
    announce = `${item.name} added. Total ${money(totals(lines).total)}.`;
  }

  function addPicked() {
    if (!picking) return;
    lines = addLine(lines, picking, option);
    announce = `${picking.name} added. Total ${money(totals(lines).total)}.`;
    picking = null;
  }

  function less(key: string) {
    started_('pos');
    lines = removeOne(lines, key);
    announce = lines.length ? `Removed one. Total ${money(totals(lines).total)}.` : 'The bill is empty.';
  }

  function send() {
    started_('pos');
    const r = sendOrder(service, {
      source: 'counter',
      table: orderType === 'dine_in' ? DINE_TABLE : null,
      lines: lines.map((l) => ({ name: l.name, qty: l.qty, ...(l.option ? { note: l.option } : {}) })),
    });
    if (!r.ok) return;
    sent = r.ticket.kot;
    announce = `KOT ${r.ticket.kot} sent to the kitchen${orderType === 'dine_in' ? ` for table ${DINE_TABLE}` : ''}, paid by ${pay === 'upi' ? 'UPI' : pay}.`;
    track('demo_complete', { demo: 'pos' });
    lines = [];
  }

  function reset() {
    lines = START;
    orderType = 'dine_in';
    pay = 'upi';
    picking = null;
    sent = null;
    announce = 'Demo reset.';
  }
</script>

<div class="pos grid gap-5 @container lg:grid-cols-[1.15fr_1fr]">
  <div>
    <p class="stamp mb-3 text-ink-muted">Menu · example prices</p>
    <ul class="grid grid-cols-2 gap-2 sm:grid-cols-3" role="list">
      {#each MENU as item (item.id)}
        <li>
          <button
            type="button"
            class="tile"
            aria-label={`Add ${item.name}, ${money(item.paise)}, example price`}
            aria-expanded={item.options ? picking?.id === item.id : undefined}
            onclick={() => tap(item)}
          >
            <span class="tile-mark" aria-hidden="true">{item.mark}</span>
            <span class="tile-name">{item.name}</span>
            <span class="tile-price tabular">{money(item.paise)}</span>
          </button>
        </li>
      {/each}
    </ul>

    {#if picking?.options}
      <div class="mt-3 rounded-[10px] border border-rule p-3" role="group" aria-label={`${picking.name} options`}>
        <p class="mb-2 text-[0.9375rem] font-semibold">{picking.name}</p>
        <div class="flex flex-wrap gap-2">
          {#each picking.options as o (o.id)}
            <button type="button" class="demo-btn" aria-pressed={option === o.id} onclick={() => (option = o.id)}>
              {o.name}{o.paise ? ` +${money(o.paise)}` : ''}
            </button>
          {/each}
        </div>
        <div class="mt-3 flex gap-2">
          <button type="button" class="demo-btn demo-go" onclick={addPicked}>Add to bill</button>
          <button type="button" class="demo-reset" onclick={() => (picking = null)}>Cancel</button>
        </div>
      </div>
    {/if}
  </div>

  <div class="bill ticket px-5 pt-6 pb-7" aria-label="Bill">
    <div class="flex items-center justify-between gap-2">
      <div class="flex gap-1.5" role="group" aria-label="Order type">
        <button type="button" class="seg" aria-pressed={orderType === 'dine_in'} onclick={() => (orderType = 'dine_in')}>
          Dine-in · {DINE_TABLE}
        </button>
        <button type="button" class="seg" aria-pressed={orderType === 'takeaway'} onclick={() => (orderType = 'takeaway')}>
          Takeaway
        </button>
      </div>
      <span class="text-[0.8125rem] opacity-70">{count} {count === 1 ? 'item' : 'items'}</span>
    </div>
    <hr class="ticket-rule" />
    {#if lines.length === 0}
      <p class="py-6 text-center text-[0.9375rem] opacity-70">
        {sent ? `KOT #${sent} is in the kitchen.` : 'Tap a dish to start a bill.'}
      </p>
    {:else}
      <ul class="min-h-[6.5rem] space-y-1.5 text-[0.9375rem]" role="list">
        {#each lines as l (l.key)}
          <li class="flex items-start justify-between gap-3">
            <span>
              <span class="font-bold">{l.qty} ×</span>
              {l.name}{#if l.option}<span class="block text-[0.8125rem] opacity-70">{l.option}</span>{/if}
            </span>
            <span class="flex items-center gap-1">
              <span class="tabular">{money(l.unitPaise * l.qty)}</span>
              <button type="button" class="less" aria-label={`Remove one ${l.name}`} onclick={() => less(l.key)}>−</button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
    <hr class="ticket-rule" />
    <dl class="grid grid-cols-[1fr_auto] gap-y-1 text-[0.9375rem]">
      <dt>Subtotal</dt>
      <dd class="tabular text-right">{money(bill.subtotal)}</dd>
      <dt class="opacity-75">CGST 2.5%</dt>
      <dd class="tabular text-right opacity-75">{money(bill.cgst)}</dd>
      <dt class="opacity-75">SGST 2.5%</dt>
      <dd class="tabular text-right opacity-75">{money(bill.sgst)}</dd>
      <dt class="pt-1 text-[1.0625rem] font-bold">Total</dt>
      <dd class="tabular pt-1 text-right text-[1.0625rem] font-bold">{money(bill.total)}</dd>
    </dl>
    <div class="mt-4 grid grid-cols-3 gap-1.5" role="group" aria-label="Payment method">
      {#each PAYS as [id, label] (id)}
        <button type="button" class="pay" aria-pressed={pay === id} onclick={() => (pay = id)}>{label}</button>
      {/each}
    </div>
    <button type="button" class="send mt-3" disabled={lines.length === 0} onclick={send}>Send to kitchen</button>
    {#if sent}
      <p class="mt-3 text-[0.875rem]">
        KOT #{sent} sent.
        <a href="#beat-kds" class="underline underline-offset-2" onclick={(e) => { e.preventDefault(); reveal('beat-kds'); }}>
          See it on the kitchen pass
        </a>
      </p>
    {/if}
  </div>

  <div class="flex items-center justify-between lg:col-span-2">
    <p class="text-[0.875rem] text-ink-muted">Example prices. GST at 5% for restaurant service, split CGST + SGST.</p>
    <button type="button" class="demo-reset" onclick={reset}>Reset demo</button>
  </div>
  <p class="sr-only" aria-live="polite">{announce}</p>
</div>
