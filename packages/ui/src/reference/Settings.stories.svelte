<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import MoneyInput from '../money-input/MoneyInput.svelte';
  import Select from '../select/Select.svelte';
  import Switch from '../switch/Switch.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import ErrorState from '../error-state/ErrorState.svelte';
  import { cn } from '../utils';
  import { FormFooter, PageEmpty, PageHeader, SettingRow, SettingsGroup } from '../page';
  import RefShell from './RefShell.svelte';
  import { OWNER, STORE_BUSINESS, storeNav } from './shell-data';
  import { SETTINGS, type InventorySettings } from './settings-data';

  /**
   * Settings form archetype: Settings › Inventory (UI-0 score 2). See
   * docs/frontend/design/archetypes.md §1 Settings form.
   */
  const { Story } = defineMeta({
    title: 'Reference/Settings form (Inventory)',
    parameters: { layout: 'fullscreen' },
  });

  interface View {
    s: InventorySettings;
    status?: 'data' | 'loading' | 'error';
    changes?: number;
    saveError?: string | null;
    /** Values never saved: running on Luna's defaults. */
    defaults?: boolean;
    /** A franchise outlet: HQ sets the buying rules. */
    hq?: boolean;
    locked?: boolean;
    fieldError?: boolean;
  }

  const POS_OPTIONS = [
    { value: 'warn', label: 'Warn, sell after a confirm' },
    { value: 'off', label: 'Sell without a warning' },
  ];
  const ONLINE_OPTIONS = [
    { value: 'warn', label: 'Show as sold out' },
    { value: 'block', label: 'Hide until it’s back' },
    { value: 'off', label: 'Keep selling' },
  ];
  const VALUATION = [
    { value: 'wac', label: 'Average cost' },
    { value: 'cost_plus_10', label: 'Average cost + 10%' },
  ];
  const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

  const NAV = [
    { group: 'Business', items: ['General', 'Hours', 'Notifications', 'Brand'] },
    { group: 'Money', items: ['Payment methods', 'Tax and charges', 'Promotions'] },
    { group: 'Selling', items: ['Online store', 'Inventory', 'Receipts and tags'] },
  ];
</script>

{#snippet settingsNav()}
  <nav aria-label="Settings" class="flex flex-col gap-5 text-sm">
    {#each NAV as g (g.group)}
      <div class="flex flex-col gap-0.5">
        <h2 class="px-3 pb-1 text-xs font-medium text-muted-foreground">{g.group}</h2>
        {#each g.items as item (item)}
          <a
            href="#settings"
            aria-current={item === 'Inventory' ? 'page' : undefined}
            class={cn(
              'flex h-10 items-center rounded-lg px-3',
              item === 'Inventory'
                ? 'bg-muted font-medium text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}>{item}</a
          >
        {/each}
      </div>
    {/each}
  </nav>
{/snippet}

{#snippet hqNote()}
  <span class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
    ><Icon name="lock" size={16} />Set by Trendz Fashion HQ</span
  >
{/snippet}

{#snippet summary(view: View)}
  {@const s = view.s}
  <!-- Coupon new's live summary: the settings below, said as what happens. -->
  <section aria-labelledby="in-effect" class="flex flex-col gap-3 rounded-2xl bg-muted/60 p-5">
    <h2 id="in-effect" class="text-sm font-semibold">
      {view.defaults ? 'Luna’s defaults are in effect' : 'What happens at Trendz Andheri'}
    </h2>
    <ul class="flex flex-col gap-2 text-[0.8125rem] leading-5 text-pretty">
      {#if s.deductFromSales}
        <li class="flex gap-2.5">
          <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-success" />
          <span
            >Every sale takes its pieces out of stock. {s.lowPortionThreshold} or fewer left shows as
            low on the till.</span
          >
        </li>
        <li class="flex gap-2.5">
          <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-success" />
          <span
            >When a size runs out, the till warns and sells after a confirm; the online store shows
            it as sold out.</span
          >
        </li>
      {:else}
        <li class="flex gap-2.5">
          <Icon name="minus-circle" size={16} class="mt-0.5 shrink-0 text-muted-foreground" />
          <span>Sales don’t change stock. Counts and deliveries still do.</span>
        </li>
      {/if}
      <li class="flex gap-2.5">
        <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-success" />
        <span
          >A count off by more than {s.varianceTargetPct}% of sales needs a manager; you hear about
          anything over {inr(s.ownerNotifyValue)}.</span
        >
      </li>
      <li class="flex gap-2.5">
        <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-success" />
        <span
          >Purchase orders over {inr(s.poApprovalThreshold)} wait for the owner before they go to the
          supplier.</span
        >
      </li>
    </ul>
  </section>
{/snippet}

{#snippet form(view: View)}
  {@const s = view.s}
  {@const ro = view.hq}
  <div class="flex flex-col gap-10">
    {@render summary(view)}

    <SettingsGroup
      id="sell"
      title="When you sell"
      description="How a sale at the till or online changes what you have."
    >
      <SettingRow
        label="Take stock on each sale"
        description="Each size and colour sold comes out of this store’s stock, and goes back if the sale is cancelled or returned."
      >
        {#snippet control()}<Switch checked={s.deductFromSales} />{/snippet}
      </SettingRow>
      <SettingRow
        indent
        disabled={!s.deductFromSales}
        label="Show as low at"
        description="The till shows “3 left” from this many pieces down."
        error={view.fieldError ? 'Enter a whole number from 0 to 999.' : null}
      >
        {#snippet control()}
          <div class="flex items-center gap-2">
            <Input
              inputmode="numeric"
              value={view.fieldError ? '-2' : String(s.lowPortionThreshold)}
              class="w-20 text-right tabular-nums"
              disabled={!s.deductFromSales}
            />
            <span class="text-sm text-muted-foreground">pcs</span>
          </div>
        {/snippet}
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup
      id="out"
      title="When something runs out"
      description="What staff and customers see for a size with no stock left."
    >
      <SettingRow label="At the till" disabled={!s.deductFromSales}>
        {#snippet control()}<Select
            value={s.availability.pos}
            options={POS_OPTIONS}
            class="w-64"
            disabled={!s.deductFromSales}
          />{/snippet}
      </SettingRow>
      <SettingRow label="On your online store" disabled={!s.deductFromSales}>
        {#snippet control()}<Select
            value={s.availability.online}
            options={ONLINE_OPTIONS}
            class="w-64"
            disabled={!s.deductFromSales}
          />{/snippet}
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup
      id="counts"
      title="Stock counts"
      description="Counting is never exact. These decide what closes on its own and what needs someone to look."
    >
      <SettingRow
        label="Manager approves counts that are off"
        description="A count outside the target below waits for a manager, unless they counted every line themselves."
      >
        {#snippet control()}<Switch checked={s.requireApprovalOutsideTolerance} />{/snippet}
      </SettingRow>
      <SettingRow
        label="Hide expected numbers from staff"
        description="Staff count what’s on the shelf without seeing what the records say."
      >
        {#snippet control()}<Switch checked={s.blindCountsForStaff} />{/snippet}
      </SettingRow>
      <SettingRow
        label="Target"
        description="A count off by more than this share of the period’s sales is marked above target."
      >
        {#snippet control()}
          <div class="flex items-center gap-2">
            <Input
              inputmode="decimal"
              value={String(s.varianceTargetPct)}
              class="w-20 text-right tabular-nums"
            /><span class="text-sm text-muted-foreground">% of sales</span>
          </div>
        {/snippet}
      </SettingRow>
      <SettingRow
        label="Tell me about counts off by more than"
        description="Either way: missing or extra stock. Leave empty for no alert."
      >
        {#snippet control()}<MoneyInput value={String(s.ownerNotifyValue)} class="w-36" />{/snippet}
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup
      id="buying"
      title="Deliveries and supplier bills"
      description="How closely what arrives, and what the supplier bills, must match the purchase order."
    >
      {#snippet footnote()}
        {#if ro}HQ sets these for every outlet of Trendz Fashion. Ask the brand owner to change
          them.{:else}Products counted in pieces must match exactly; the tolerances apply to the
          bill’s price and quantity.{/if}
      {/snippet}
      <SettingRow
        label="Owner approves purchase orders over"
        description="Including GST. Below this, a manager’s order goes straight to the supplier."
      >
        {#snippet control()}
          {#if ro}{@render hqNote()}<span class="ml-3 text-sm font-medium tabular-nums"
              >{inr(s.poApprovalThreshold)}</span
            >{:else}<MoneyInput value={String(s.poApprovalThreshold)} class="w-36" />{/if}
        {/snippet}
      </SettingRow>
      <SettingRow
        label="Accept extra pieces up to"
        description="With a reason. A bigger delivery is refused until the order is raised."
      >
        {#snippet control()}
          {#if ro}{@render hqNote()}<span class="ml-3 text-sm font-medium tabular-nums"
              >{s.receivingOverMaxPct}%</span
            >{:else}<div class="flex items-center gap-2">
              <Input
                inputmode="decimal"
                value={String(s.receivingOverMaxPct)}
                class="w-20 text-right tabular-nums"
              /><span class="text-sm text-muted-foreground">%</span>
            </div>{/if}
        {/snippet}
      </SettingRow>
      <SettingRow
        label="A bill’s price may differ by"
        description="A supplier bill priced further from the order than this is held for the owner."
      >
        {#snippet control()}
          {#if ro}{@render hqNote()}<span class="ml-3 text-sm font-medium tabular-nums"
              >{s.billPriceTolerancePct}%</span
            >{:else}<div class="flex items-center gap-2">
              <Input
                inputmode="decimal"
                value={String(s.billPriceTolerancePct)}
                class="w-20 text-right tabular-nums"
              /><span class="text-sm text-muted-foreground">%</span>
            </div>{/if}
        {/snippet}
      </SettingRow>
      <SettingRow
        label="Transfers to another GSTIN are invoiced at"
        description="Average cost suits an outlet that claims the full input tax credit. Check with your CA."
      >
        {#snippet control()}
          {#if ro}{@render hqNote()}<span class="ml-3 text-sm font-medium">Average cost</span
            >{:else}<Select
              value={s.transferInvoiceValuation}
              options={VALUATION}
              class="w-52"
            />{/if}
        {/snippet}
      </SettingRow>
    </SettingsGroup>

    <FormFooter changes={view.changes ?? 0} error={view.saveError ?? null} />
  </div>
{/snippet}

{#snippet page(view: View)}
  <RefShell
    business={STORE_BUSINESS}
    nav={storeNav('Settings')}
    navLabel="Store"
    user={OWNER}
    contentClass="max-w-[68rem]"
  >
    <div class="grid gap-x-10 gap-y-8 lg:grid-cols-[12rem_minmax(0,1fr)]">
      <div class="hidden lg:block lg:pt-1">{@render settingsNav()}</div>
      <div class="flex min-w-0 flex-col gap-8">
        <PageHeader
          title="Inventory"
          description="How sales, counts and deliveries change your stock."
        />
        {#if view.status === 'loading'}
          <div aria-busy="true" class="flex flex-col gap-10">
            <Skeleton class="h-36 rounded-2xl" />
            {#each [0, 1] as g (g)}
              <div class="grid gap-10 border-t pt-8 md:grid-cols-[13rem_1fr]">
                <div class="flex flex-col gap-2">
                  <Skeleton class="h-5 w-32" /><Skeleton class="h-3 w-44" /><Skeleton
                    class="h-3 w-36"
                  />
                </div>
                <div class="flex flex-col divide-y">
                  {#each [0, 1, 2] as r (r)}
                    <div class="flex items-center justify-between gap-6 py-4">
                      <div class="flex flex-col gap-1.5">
                        <Skeleton class="h-4 w-48" /><Skeleton class="h-3 w-72" />
                      </div>
                      <Skeleton class="h-6 w-11 rounded-full" />
                    </div>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
        {:else if view.status === 'error'}
          <ErrorState
            title="Couldn’t load these settings"
            message="The server didn’t answer. Stock keeps working with the settings you saved last; try again in a moment."
            onRetry={() => {}}
          />
        {:else if view.locked}
          <PageEmpty
            kind="locked"
            title="Stock tracking comes with the Growth plan"
            description="Take stock on every sale, count shelves with or without expected numbers, and match deliveries and supplier bills to the order. Your products and sales stay as they are."
          >
            {#snippet actions()}
              <Button>See plans</Button>
              <Button variant="ghost">What’s in Growth</Button>
            {/snippet}
          </PageEmpty>
        {:else}
          {@render form(view)}
        {/if}
      </div>
    </div>
  </RefShell>
{/snippet}

<Story name="Loaded (saved)">
  {#snippet template()}{@render page({ s: SETTINGS })}{/snippet}
</Story>

<Story name="Editing (unsaved, one invalid)">
  {#snippet template()}{@render page({ s: SETTINGS, changes: 2, fieldError: true })}{/snippet}
</Story>

<Story name="First run (defaults, selling off)">
  {#snippet template()}{@render page({
      s: { ...SETTINGS, deductFromSales: false },
      defaults: true,
    })}{/snippet}
</Story>

<Story name="HQ outlet (buying rules set by HQ)">
  {#snippet template()}{@render page({ s: SETTINGS, hq: true })}{/snippet}
</Story>

<Story name="Plan locked">
  {#snippet template()}{@render page({ s: SETTINGS, locked: true })}{/snippet}
</Story>

<Story name="Loading">
  {#snippet template()}{@render page({ s: SETTINGS, status: 'loading' })}{/snippet}
</Story>

<Story name="Error (load failed)">
  {#snippet template()}{@render page({ s: SETTINGS, status: 'error' })}{/snippet}
</Story>

<Story name="Error (save failed)">
  {#snippet template()}{@render page({
      s: SETTINGS,
      changes: 1,
      saveError:
        'Couldn’t save. Someone else changed these a moment ago; reload to see their version.',
    })}{/snippet}
</Story>
