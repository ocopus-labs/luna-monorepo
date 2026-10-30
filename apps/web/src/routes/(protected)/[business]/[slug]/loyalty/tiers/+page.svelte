<script lang="ts">
  import {
    ApiError,
    fetchLoyaltyTiers,
    formatCount,
    invalidateLoyalty,
    loyaltyKeys,
    saveLoyaltyTiers,
    toPresentedError,
    toSectionState,
    type LoyaltyTier,
    type LoyaltyTierInput,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    Field,
    FormFooter,
    Icon,
    IconButton,
    Input,
    PageEmpty,
    PageHeader,
    PageTabs,
    TableSkeleton,
    countColumn,
    createDataTable,
    textColumn,
    toast,
  } from '@ocopus/ui';
  import { beforeNavigate } from '$app/navigation';
  import { loyaltyBlock, loyaltyPage, loyaltyTabs } from '$lib/loyalty/access';
  import { multiplierLabel } from '$lib/loyalty/format';
  import LoyaltyGate from '$lib/loyalty/LoyaltyGate.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Loyalty tiers (customers-brief §5.4, D7, cu12): one table, edited in
   * place and saved as a whole (the server replaces the table). Tiers go up
   * with lifetime points and never go down; the multiplier scales what each
   * order earns. Members per tier are the server's count. STAFF and the
   * accountant read it.
   *
   * UI-4e (List archetype): `PageHeader` with the area's tabs; read-only
   * roles get the shared `DataTable`, editors the in-place rows with one
   * sticky `FormFooter` (changes in words); no tiers yet is a first run with
   * the starter set as its one step. Closed pages are one `LoyaltyGate`.
   */
  let { data }: PageProps = $props();
  const p = $derived(loyaltyPage(data));
  const access = $derived(data.loyalty);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const tiers = createQuery(() => ({
    queryKey: loyaltyKeys.tiers(p?.businessId ?? ''),
    queryFn: () => fetchLoyaltyTiers(client, p!.businessId),
    enabled: !!p && !!access?.tiers,
  }));
  const section = $derived(toSectionState(tiers, { isEmpty: () => false }));
  const editable = $derived(!!access?.editTiers);
  const block = $derived(access ? loyaltyBlock(access, 'tiers') : null);
  const tabsList = $derived(p && access ? loyaltyTabs(p, access, 'tiers') : []);

  interface Row {
    key: string;
    id?: string;
    name: string;
    minPoints: string;
    multiplier: string;
    perks: string;
  }

  const toRows = (list: readonly LoyaltyTier[]): Row[] =>
    list.map((t) => ({
      key: t.id,
      id: t.id,
      name: t.name,
      minPoints: String(t.minPoints),
      multiplier: t.multiplier.toFixed(2),
      perks: t.perks.join(', '),
    }));

  let rows = $state<Row[]>([]);
  let seededAt = 0;
  let touched = $state(false);
  let saving = $state(false);
  let orderError = $state<string | null>(null);
  let error = $state<string | null>(null);

  // What the draft was seeded from; the draft is dirty once it differs.
  let baseline = $state('[]');
  const dirty = $derived(editable && JSON.stringify(rows) !== baseline);
  const members = $derived(new Map((tiers.data ?? []).map((t) => [t.id, t.members])));
  /** Tiers added, removed or changed since the last save (FormFooter, in words). */
  const changes = $derived.by(() => {
    if (!dirty) return 0;
    const before = new Map((JSON.parse(baseline) as Row[]).map((r) => [r.key, JSON.stringify(r)]));
    let n = 0;
    for (const r of rows) if (before.get(r.key) !== JSON.stringify(r)) n += 1;
    const keys = new Set(rows.map((r) => r.key));
    for (const k of before.keys()) if (!keys.has(k)) n += 1;
    return Math.max(n, 1);
  });

  const readModel = createDataTable<LoyaltyTier>({
    get data() {
      return tiers.data ?? [];
    },
    getRowId: (t) => t.id,
    columns: [
      textColumn<LoyaltyTier>({
        id: 'name',
        header: m.common_name(),
        value: (t) => t.name,
        sub: (t) => (t.perks.length ? t.perks.join(' · ') : null),
        primary: true,
        def: { enableSorting: false, size: 320 },
      }),
      // A tier that starts at 0 says so: here zero is the rule, not "none".
      textColumn<LoyaltyTier>({
        id: 'from',
        header: m.loyalty_from_lifetime(),
        value: (t) => formatCount(t.minPoints),
        def: { enableSorting: false, meta: { numeric: true } },
      }),
      textColumn<LoyaltyTier>({
        id: 'mult',
        header: m.loyalty_multiplier(),
        value: (t) => multiplierLabel(t.multiplier),
        def: { enableSorting: false, meta: { numeric: true } },
      }),
      countColumn<LoyaltyTier>({
        id: 'members',
        header: m.loyalty_members(),
        count: (t) => t.members,
        def: { enableSorting: false },
      }),
    ],
  });

  // Seed the draft from the server, and again after a save or a refetch
  // when nothing is being edited.
  $effect(() => {
    const at = tiers.dataUpdatedAt;
    if (tiers.data && at !== seededAt && !dirty) {
      seededAt = at;
      seed(tiers.data);
    }
  });

  function seed(list: readonly LoyaltyTier[]) {
    rows = toRows(list);
    baseline = JSON.stringify(rows);
  }

  const INT = /^\d+$/;
  const DEC2 = /^\d+(\.\d{1,2})?$/;
  function rowErrors(r: Row): Record<string, string> {
    const e: Record<string, string> = {};
    if (!r.name.trim()) e.name = m.loyalty_tier_err_name();
    else if (r.name.trim().length > 40) e.name = m.loyalty_tier_err_name_len();
    if (!INT.test(r.minPoints.trim())) e.minPoints = m.loyalty_tier_err_points();
    const mult = r.multiplier.trim();
    if (!DEC2.test(mult) || Number(mult) < 1 || Number(mult) > 10)
      e.multiplier = m.loyalty_tier_err_mult();
    const perks = splitPerks(r.perks);
    if (perks.length > 10) e.perks = m.loyalty_tier_err_perks();
    else if (perks.some((x) => x.length > 120)) e.perks = m.loyalty_tier_err_perk_len();
    return e;
  }
  const errors = $derived(rows.map((r) => (touched ? rowErrors(r) : {})));
  const duplicateName = $derived.by(() => {
    const names = rows.map((r) => r.name.trim().toLowerCase()).filter(Boolean);
    return names.some((n, i) => names.indexOf(n) !== i);
  });

  function splitPerks(text: string): string[] {
    return text
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function ordered(list: Row[]): boolean {
    const mins = list.map((r) => Number(r.minPoints.trim()));
    const sorted = [...mins].sort((a, b) => a - b);
    return sorted[0] === 0 && sorted.every((v, i) => i === 0 || v > sorted[i - 1]!);
  }

  let newKey = 0;
  function addRow() {
    rows = [
      ...rows,
      { key: `new-${++newKey}`, name: '', minPoints: '', multiplier: '1.00', perks: '' },
    ];
  }
  function removeRow(key: string) {
    rows = rows.filter((r) => r.key !== key);
  }
  function useStarter() {
    rows = [
      {
        key: `new-${++newKey}`,
        name: m.loyalty_starter_silver(),
        minPoints: '0',
        multiplier: '1.00',
        perks: '',
      },
      {
        key: `new-${++newKey}`,
        name: m.loyalty_starter_gold(),
        minPoints: '2000',
        multiplier: '1.25',
        perks: '',
      },
      {
        key: `new-${++newKey}`,
        name: m.loyalty_starter_platinum(),
        minPoints: '5000',
        multiplier: '1.50',
        perks: '',
      },
    ];
  }
  function discard() {
    touched = false;
    orderError = null;
    error = null;
    seed(tiers.data ?? []);
  }

  async function save(event?: SubmitEvent) {
    event?.preventDefault();
    touched = true;
    orderError = null;
    error = null;
    if (saving || rows.some((r) => Object.keys(rowErrors(r)).length) || duplicateName) return;
    if (rows.length && !ordered(rows)) {
      orderError = m.loyalty_tier_order();
      return;
    }
    saving = true;
    try {
      const body: LoyaltyTierInput[] = rows.map((r) => ({
        ...(r.id ? { id: r.id } : {}),
        name: r.name.trim(),
        minPoints: Number(r.minPoints.trim()),
        multiplier: Number(r.multiplier.trim()),
        perks: splitPerks(r.perks),
      }));
      const saved = await saveLoyaltyTiers(client, p!.businessId, body);
      queryClient.setQueryData(loyaltyKeys.tiers(p!.businessId), saved);
      seed(saved);
      touched = false;
      await invalidateLoyalty(queryClient, p!.businessId);
      toast.success(m.loyalty_tiers_saved());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LOYALTY_TIER_ORDER')
        orderError = m.loyalty_tier_order();
      else error = toPresentedError(e).message;
    } finally {
      saving = false;
    }
  }

  beforeNavigate((nav) => {
    if (dirty && !saving && nav.type !== 'leave' && !confirm(m.loyalty_tiers_leave())) nav.cancel();
  });
</script>

<svelte:head
  ><title
    >{p
      ? m.loyalty_head_sub_business({ page: m.loyalty_tab_tiers(), business: p.businessName })
      : m.loyalty_head_sub({ page: m.loyalty_tab_tiers() })}</title
  ></svelte:head
>

{#snippet header(description: string)}
  <PageHeader title={m.loyalty_title()} {description}>
    {#snippet actions()}
      {#if access?.settings && !block}
        <Button variant="outline" href={`${p!.tenant}/settings/loyalty`}
          ><Icon name="settings" size={16} />{m.loyalty_programme_rules()}</Button
        >
      {/if}
    {/snippet}
    {#snippet tabs()}
      {#if tabsList.length}<PageTabs label={m.loyalty_title()} tabs={tabsList} />{/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if block}
  <div class="flex flex-col gap-8">
    {@render header(m.loyalty_tiers_lead_short())}
    <LoyaltyGate page={p} {access} {block} section="tiers" />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    {@render header(m.loyalty_tiers_lead())}

    <SectionView
      state={section}
      noun={m.loyalty_noun_tiers()}
      featureLabel={m.loyalty_title()}
      onRetry={() => tiers.refetch()}
      retrying={tiers.isFetching}
    >
      {#snippet loading()}
        <TableSkeleton
          label={m.loyalty_tab_tiers()}
          headers={[
            m.common_name(),
            m.loyalty_from_lifetime(),
            m.loyalty_multiplier(),
            m.loyalty_members(),
          ]}
          rows={3}
        />
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(list)}
        {#if !editable}
          <!-- read-only: STAFF, the accountant, or the plan grace period -->
          {#if list.length}
            <DataTable model={readModel} label={m.loyalty_tiers_caption()} />
          {:else}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="loyalty"
              title={m.mkt_u4_loyalty_tiers_none_title()}
              description={m.loyalty_tiers_none_ro()}
            />
          {/if}
          {#if access.graceReadOnly}
            <p class="text-sm text-muted-foreground">
              {m.loyalty_tiers_grace()}
            </p>
          {/if}
        {:else}
          <form class="flex flex-col gap-4" onsubmit={save} novalidate>
            {#if orderError}<Alert tone="destructive">{orderError}</Alert>{/if}
            {#if touched && duplicateName}
              <Alert tone="destructive">{m.loyalty_tiers_dup()}</Alert>
            {/if}

            <div
              class="hidden gap-4 border-b pb-2 text-[0.75rem] font-medium text-muted-foreground md:grid md:grid-cols-[minmax(8rem,1fr)_9rem_7rem_minmax(10rem,1.5fr)_5rem_2.75rem]"
              aria-hidden="true"
            >
              <span>{m.common_name()}</span><span>{m.loyalty_from_lifetime_points()}</span><span
                >{m.loyalty_multiplier()}</span
              ><span>{m.loyalty_perks()}</span><span class="text-right">{m.loyalty_members()}</span
              ><span></span>
            </div>

            {#if rows.length}
              <ul class="divide-y border-b md:-mt-4" aria-label={m.loyalty_tab_tiers()}>
                {#each rows as r, i (r.key)}
                  {@const e = errors[i] ?? {}}
                  <li
                    class="grid grid-cols-2 items-start gap-x-4 gap-y-3 py-4 md:grid-cols-[minmax(8rem,1fr)_9rem_7rem_minmax(10rem,1.5fr)_5rem_2.75rem] md:py-3"
                  >
                    <Field.Root invalid={!!e.name} required class="max-md:col-span-2">
                      <Field.Label class="md:sr-only">{m.common_name()}</Field.Label>
                      <Input
                        bind:value={r.name}
                        maxlength={40}
                        placeholder={m.loyalty_starter_gold()}
                      />
                      <Field.Error message={e.name} />
                    </Field.Root>
                    <Field.Root invalid={!!e.minPoints} required>
                      <Field.Label class="md:sr-only"
                        >{m.loyalty_from_lifetime_points()}</Field.Label
                      >
                      <Input
                        bind:value={r.minPoints}
                        inputmode="numeric"
                        placeholder={i === 0 ? '0' : '2000'}
                        class="tabular-nums"
                      />
                      <Field.Error message={e.minPoints} />
                    </Field.Root>
                    <Field.Root invalid={!!e.multiplier} required>
                      <Field.Label class="md:sr-only">{m.loyalty_multiplier_x()}</Field.Label>
                      <Input
                        bind:value={r.multiplier}
                        inputmode="decimal"
                        placeholder="1.00"
                        class="tabular-nums"
                      />
                      <Field.Error message={e.multiplier} />
                    </Field.Root>
                    <Field.Root invalid={!!e.perks} class="max-md:col-span-2">
                      <Field.Label class="md:sr-only">{m.loyalty_perks()}</Field.Label>
                      <Input
                        bind:value={r.perks}
                        placeholder={r.id ? m.common_optional() : m.loyalty_perks_placeholder()}
                      />
                      <Field.Error message={e.perks} />
                    </Field.Root>
                    <p
                      class="flex min-h-11 items-center text-sm text-muted-foreground tabular-nums md:justify-end"
                    >
                      <span class="md:sr-only">{m.loyalty_members_colon()}&nbsp;</span>{r.id &&
                      members.has(r.id)
                        ? formatCount(members.get(r.id)!)
                        : '—'}
                    </p>
                    <div class="flex justify-end">
                      <IconButton
                        icon="trash"
                        variant="ghost"
                        label={m.loyalty_remove_name({
                          name: r.name.trim() || m.loyalty_this_tier(),
                        })}
                        onclick={() => removeRow(r.key)}
                      />
                    </div>
                  </li>
                {/each}
              </ul>
            {:else}
              <PageEmpty
                kind="first-run"
                level={2}
                icon="loyalty"
                title={m.mkt_u4_loyalty_tiers_none_title()}
                description={m.loyalty_tiers_none_edit()}
                action={{ label: m.loyalty_starter_button(), onclick: useStarter }}
                secondary={{ label: m.loyalty_add_tier(), onclick: addRow, icon: 'plus' }}
              >
                {#snippet preview()}
                  <div
                    class="flex max-w-xl flex-col divide-y divide-dashed rounded-2xl border border-dashed"
                    aria-hidden="true"
                  >
                    {#each [m.loyalty_starter_silver(), m.loyalty_starter_gold(), m.loyalty_starter_platinum()] as name (name)}
                      <div class="flex items-center gap-4 px-4 py-3 text-sm text-muted-foreground">
                        <span class="size-8 shrink-0 rounded-full hatch text-border"></span>
                        <span>{name}</span>
                        <span class="ml-auto h-3 w-14 rounded hatch text-border"></span>
                      </div>
                    {/each}
                  </div>
                {/snippet}
              </PageEmpty>
            {/if}

            <div class="flex flex-col gap-1" class:hidden={!rows.length}>
              <Button variant="ghost" class="-ml-3 self-start px-3" onclick={addRow}
                ><Icon name="plus" size={16} />{m.loyalty_add_tier()}</Button
              >
              <p class="text-sm text-muted-foreground">
                {m.loyalty_tiers_explainer()}
              </p>
            </div>

            {#if dirty || saving}
              <FormFooter
                {changes}
                {saving}
                error={error ??
                  (touched && (orderError || duplicateName) ? m.settings_save_unsaved() : null)}
                onSave={() => void save()}
                onDiscard={discard}
              />
            {/if}
          </form>
        {/if}
      {/snippet}
    </SectionView>
  </div>
{/if}
