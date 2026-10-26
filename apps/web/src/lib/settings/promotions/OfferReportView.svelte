<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Badge, StatStrip, Table } from '@ocopus/ui';
  import { count, money } from '$lib/hq/format';

  /**
   * RX-22: the offers report: per currency (never added across), each
   * scheme's bills, units, discount given and what its lines sold for after
   * schemes. HQ passes rows with `outlets` and gets each outlet under its
   * scheme. Without revenue visibility (`money` false) only counts show.
   * Every figure is the server's; nothing is added up here except the
   * currency's discount, which the server sends.
   */
  interface OutletFigures {
    readonly businessId: string;
    readonly name: string;
    readonly bills: number;
    readonly units: number;
    readonly discount: number | null;
    readonly sales: number | null;
  }
  interface Row {
    readonly promotionId: string;
    readonly name: string;
    readonly scope: 'outlet' | 'brand';
    readonly bills: number;
    readonly units: number;
    readonly discount: number | null;
    readonly sales: number | null;
    readonly outlets?: readonly OutletFigures[];
  }
  interface Props {
    money: boolean;
    currencies: readonly { currency: string; rows: readonly Row[]; discount: number | null }[];
    /** Mark brand schemes (outlet view) or outlets' own (HQ view). */
    mark: 'brand' | 'outlet';
  }

  let { money: showMoney, currencies, mark }: Props = $props();
  const multi = $derived(currencies.length > 1);
</script>

<div class="flex flex-col gap-10" data-offer-report>
  {#each currencies as c (c.currency)}
    <section
      class="flex flex-col gap-6"
      aria-labelledby={multi ? `offers-${c.currency}` : undefined}
      data-currency={c.currency}
    >
      {#if multi}
        <h2 id="offers-{c.currency}" class="text-sm font-medium text-muted-foreground">
          {m.hq_currency_heading({ currency: c.currency })}
        </h2>
      {/if}
      <StatStrip
        stats={[
          { id: 'schemes', label: m.settings_offers_kpi_schemes(), value: count(c.rows.length) },
          ...(showMoney && c.discount !== null
            ? [
                {
                  id: 'discount',
                  label: m.settings_offers_kpi_discount(),
                  value: money(c.discount, c.currency),
                },
              ]
            : []),
        ]}
      />
      <Table.Root label={m.settings_offers_table({ currency: c.currency })}>
        <Table.Header>
          <Table.Row>
            <Table.Head
              class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
              >{m.settings_offers_col_scheme()}</Table.Head
            >
            <Table.Head numeric>{m.settings_offers_col_bills()}</Table.Head>
            <Table.Head numeric>{m.settings_offers_col_units()}</Table.Head>
            {#if showMoney}
              <Table.Head numeric>{m.settings_offers_col_discount()}</Table.Head>
              <Table.Head numeric>{m.settings_offers_col_sales()}</Table.Head>
            {/if}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each c.rows as r (r.promotionId)}
            <Table.Row data-offer-row={r.promotionId}>
              <Table.Head
                scope="row"
                class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
              >
                <span class="flex max-w-48 min-w-0 flex-col gap-1 sm:max-w-72">
                  <span class="truncate font-medium text-foreground" title={r.name} data-offer-name
                    >{r.name}</span
                  >
                  {#if r.scope === mark}
                    <span
                      ><Badge tone="neutral"
                        >{mark === 'brand'
                          ? m.settings_offers_scope_brand()
                          : m.settings_offers_scope_outlet()}</Badge
                      ></span
                    >
                  {/if}
                </span>
              </Table.Head>
              <Table.Cell numeric data-offer-bills>{count(r.bills)}</Table.Cell>
              <Table.Cell numeric>{count(r.units)}</Table.Cell>
              {#if showMoney}
                <Table.Cell numeric data-offer-discount>{money(r.discount, c.currency)}</Table.Cell>
                <Table.Cell numeric>{money(r.sales, c.currency)}</Table.Cell>
              {/if}
            </Table.Row>
            {#each r.outlets ?? [] as o (o.businessId)}
              <Table.Row data-offer-outlet={o.businessId}>
                <Table.Head
                  scope="row"
                  class="sticky left-0 z-10 bg-background pl-8 text-sm font-normal whitespace-normal text-muted-foreground shadow-[inset_-1px_0_0_var(--border)]"
                >
                  <span class="sr-only"
                    >{m.settings_offers_outlet_of({ scheme: r.name, outlet: o.name })}</span
                  >
                  <span
                    class="block max-w-44 truncate sm:max-w-64"
                    aria-hidden="true"
                    title={o.name}>{o.name}</span
                  >
                </Table.Head>
                <Table.Cell numeric class="text-muted-foreground">{count(o.bills)}</Table.Cell>
                <Table.Cell numeric class="text-muted-foreground">{count(o.units)}</Table.Cell>
                {#if showMoney}
                  <Table.Cell numeric class="text-muted-foreground"
                    >{money(o.discount, c.currency)}</Table.Cell
                  >
                  <Table.Cell numeric class="text-muted-foreground"
                    >{money(o.sales, c.currency)}</Table.Cell
                  >
                {/if}
              </Table.Row>
            {/each}
          {/each}
        </Table.Body>
      </Table.Root>
    </section>
  {/each}
  <p class="max-w-2xl text-sm text-muted-foreground">{m.settings_offers_note()}</p>
</div>
