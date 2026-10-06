<script lang="ts">
  import { ItemTile, Keypad, OptionGroup, TableTile, TenderTiles, TillRail } from '../../src';

  let {
    onAdd = () => {},
    onLong = () => {},
    onKey = () => {},
    onRail = () => {},
  }: {
    onAdd?: (name: string) => void;
    onLong?: () => void;
    onKey?: (k: string) => void;
    onRail?: (id: string) => void;
  } = $props();
  let tender = $state('cash');
  let size = $state('reg');
  let picks = $state<string[]>([]);
</script>

<div class="flex">
  <TillRail
    items={[
      { id: 'till', label: 'Till', icon: 'pos', active: true },
      { id: 'open', label: 'Open orders', icon: 'open-orders', badge: 3, shortcut: 'F6', onSelect: () => onRail('open') },
    ]}
    footer={[{ id: 'menu', label: 'Menu', icon: 'drag', onSelect: () => onRail('menu') }]}
  />
  <main>
    <h1>Till</h1>
    <ItemTile name="Masala chai" price="₹40.00" inCart={2} fallbackIcon="tea" onclick={() => onAdd('chai')} onlongpress={onLong} />
    <ItemTile name="Chicken 65" price="₹290.00" variant="compact" soldOut onclick={() => onAdd('chicken')} />
    <ItemTile name="Lime soda" price="₹90.00" variant="row" qualifier="Options" qualifierIcon="tune" />

    <TenderTiles
      bind:value={tender}
      options={[
        { value: 'cash', label: 'Cash', icon: 'cash' },
        { value: 'upi', label: 'UPI', icon: 'qr' },
        { value: 'split', label: 'Split', icon: 'split', disabled: true },
      ]}
    />
    <p data-testid="tender">{tender}</p>

    <OptionGroup
      mode="single"
      aria-label="Size"
      value={size}
      onChange={(v) => (size = v)}
      options={[
        { value: 'reg', label: 'Regular' },
        { value: 'large', label: 'Large', detail: '+₹40' },
      ]}
    />
    <OptionGroup
      mode="multi"
      aria-label="Chutneys"
      value={picks}
      onChange={(v) => (picks = picks.includes(v) ? picks.filter((x) => x !== v) : [...picks, v])}
      options={[
        { value: 'mint', label: 'Mint' },
        { value: 'garlic', label: 'Garlic', detail: 'Not today', disabled: true },
      ]}
    />
    <p data-testid="opts">{size}|{picks.join(',')}</p>

    <Keypad label="Cash received" {onKey} />
    <TableTile name="T3" status="occupied" detail="₹1,240.00" elapsed="18 min" />
    <TableTile name="P2" status="unavailable" detail="Out of service" />
  </main>
</div>
