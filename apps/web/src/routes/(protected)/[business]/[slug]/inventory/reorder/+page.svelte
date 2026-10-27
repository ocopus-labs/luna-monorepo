<script lang="ts">
  import {
    createReplenishmentDrafts,
    deleteReplenishmentRule,
    fetchReplenishmentRules,
    fetchReplenishmentSuggestions,
    invalidateReplenishment,
    replenishmentKeys,
    toPresentedError,
    toSectionState,
    type ReplenishmentDrafts,
    type ReplenishmentRule,
    type ReplenishmentSuggestion,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    ConfirmDialog,
    EmptyState,
    Field,
    Icon,
    Input,
    SegmentedControl,
    Skeleton,
    Switch,
    Table,
    cn,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import ReorderRuleDialog from '$lib/inventory/ReorderRuleDialog.svelte';
  import {
    draftFailure,
    draftLines,
    draftable,
    groupSuggestions,
    modeLabel,
    problemLabel,
    qtyText,
    salesRateText,
    sourceLabel,
  } from '$lib/inventory/replenishment';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Inventory › Reorder (RX-47): what this outlet should replenish now, from
   * each item's reorder rule (min/max or sales velocity), grouped by where it
   * comes from (a warehouse → one transfer request; a supplier → one draft
   * PO). The manager ticks and edits quantities, then creates drafts:
   * nothing is sent or approved here. The Rules view sets the rules.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const view = $derived(page.url.searchParams.get('view') === 'rules' ? 'rules' : 'suggest');
  let showAll = $state(false);

  const suggestions = createQuery(() => ({
    queryKey: replenishmentKeys.suggestions(p?.businessId ?? '', showAll),
    queryFn: () => fetchReplenishmentSuggestions(client, p!.businessId, showAll),
    enabled: !!p && !!access?.reorder && view === 'suggest',
    placeholderData: (
      prev: Awaited<ReturnType<typeof fetchReplenishmentSuggestions>> | undefined,
    ) => prev,
  }));
  const rules = createQuery(() => ({
    queryKey: replenishmentKeys.rules(p?.businessId ?? ''),
    queryFn: () => fetchReplenishmentRules(client, p!.businessId),
    enabled: !!p && !!access?.reorder && view === 'rules',
  }));

  const suggestSection = $derived(
    toSectionState(suggestions, { isEmpty: (d) => d.ruleCount === 0 }),
  );
  const rulesSection = $derived(toSectionState(rules, { isEmpty: (d) => d.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  // ── Suggestions: ticks and edited quantities ───────────────────────
  let unticked = $state<Set<string>>(new Set());
  let edits = $state<Record<string, string>>({});
  let invalid = $state<Set<string>>(new Set());
  let creating = $state(false);
  let result = $state<ReplenishmentDrafts | null>(null);
  let attemptKey = $state(newKey());

  function newKey(): string {
    return crypto.randomUUID().replace(/-/g, '');
  }

  const lines = $derived(suggestions.data?.lines ?? []);
  const groups = $derived(groupSuggestions(lines));
  const picked = $derived(
    new Set(
      lines
        .filter((l) => draftable(l) && !unticked.has(l.inventoryItemId))
        .map((l) => l.inventoryItemId),
    ),
  );
  const pickedCount = $derived(picked.size);

  function tick(id: string, on: boolean) {
    const next = new Set(unticked);
    if (on) next.delete(id);
    else next.add(id);
    unticked = next;
    attemptKey = newKey();
  }
  function edit(id: string, value: string) {
    edits = { ...edits, [id]: value };
    attemptKey = newKey();
  }

  async function createDrafts() {
    if (!p || creating) return;
    const out = draftLines(lines, picked, edits);
    invalid = new Set(out.invalid);
    if (out.invalid.length || !out.lines.length) return;
    creating = true;
    try {
      result = await createReplenishmentDrafts(client, p.businessId, {
        lines: out.lines,
        idempotencyKey: attemptKey,
      });
      await invalidateReplenishment(queryClient, p.businessId);
      const made = result.transfers.length + result.purchaseOrders.length;
      if (made) toast.success(m.inv_ro_drafts_done({ count: made }));
      edits = {};
      unticked = new Set();
      attemptKey = newKey();
    } catch (e) {
      toast.error(m.inv_ro_drafts_failed(), { description: toPresentedError(e).message });
    } finally {
      creating = false;
    }
  }

  // ── Rules ──────────────────────────────────────────────────────────
  let ruleOpen = $state(false);
  let ruleItems = $state<Array<{ id: string; name: string }>>([]);
  let ruleEditing = $state<ReplenishmentRule | null>(null);
  let selectedRules = $state<Set<string>>(new Set());
  let removing = $state<ReplenishmentRule | null>(null);
  let removeBusy = $state(false);

  function openRule(items: Array<{ id: string; name: string }>, rule: ReplenishmentRule | null) {
    ruleItems = items;
    ruleEditing = rule;
    ruleOpen = true;
  }
  function editSelected() {
    const list = (rules.data ?? []).filter((r) => selectedRules.has(r.inventoryItemId));
    if (!list.length) return;
    openRule(
      list.map((r) => ({ id: r.inventoryItemId, name: r.itemName })),
      list.length === 1 ? (list[0] ?? null) : null,
    );
  }
  function selectRule(id: string, on: boolean) {
    const next = new Set(selectedRules);
    if (on) next.add(id);
    else next.delete(id);
    selectedRules = next;
  }
  async function removeRule() {
    if (!p || !removing || removeBusy) return;
    removeBusy = true;
    try {
      await deleteReplenishmentRule(client, p.businessId, removing.inventoryItemId);
      await invalidateReplenishment(queryClient, p.businessId);
      toast.success(m.inv_ro_removed());
      removing = null;
    } catch (e) {
      toast.error(m.inv_ro_remove_failed(), { description: toPresentedError(e).message });
    } finally {
      removeBusy = false;
    }
  }

  function setView(v: string) {
    const url = new URL(page.url);
    if (v === 'rules') url.searchParams.set('view', 'rules');
    else url.searchParams.delete('view');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const ruleLevels = (r: ReplenishmentRule) =>
    r.mode === 'velocity'
      ? m.inv_ro_rule_velocity({
          days: r.velocityDays ?? 28,
          lead: r.leadTimeDays ?? 0,
          cover: r.coverDays ?? 0,
        })
      : r.maxLevel
        ? m.inv_ro_rule_minmax({
            min: qtyText(r.reorderPoint, r.displayUnit),
            max: qtyText(r.maxLevel, r.displayUnit),
          })
        : m.inv_ro_rule_point({
            point: qtyText(r.reorderPoint, r.displayUnit),
            qty: qtyText(r.reorderQuantity, r.displayUnit),
          });
  const ruleSource = (r: ReplenishmentRule) =>
    r.source === 'warehouse'
      ? (r.warehouse?.name ?? sourceLabel('warehouse'))
      : (r.supplier?.name ?? m.inv_ro_no_supplier());
  const levels = (l: ReplenishmentSuggestion) =>
    l.max
      ? m.inv_ro_min_max({ min: qtyText(l.min), max: qtyText(l.max) })
      : m.inv_ro_min_only({ min: qtyText(l.min) });
  const coming = (l: ReplenishmentSuggestion) =>
    Number(l.onOrder) + Number(l.inbound) - Number(l.committed);
  const tenantHref = (path: string) => `${p!.tenant}${path}`;
</script>

<svelte:head
  ><title>{m.inv_tab_reorder()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.reorder}
  <InventoryHeader
    page={p}
    {access}
    current="reorder"
    title={m.inv_tab_reorder()}
    lead={m.inv_ro_lead()}
  />
  {#if access.reorderReason === 'plan' || access.reorderReason === 'feature_disabled'}
    <PlanLockedNotice
      feature="inventory-automation"
      tenant={p.tenant}
      owner={access.canEnableFeature}
      body={m.inv_ro_plan_body()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.inv_ro_forbidden_title()}
      body={m.inv_ro_forbidden_body({ business: p.businessName })}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 md:pb-8">
    <InventoryHeader page={p} {access} current="reorder" lead={m.inv_ro_lead()}>
      {#snippet actions()}
        {#if access.reorderRules}
          <Button variant="outline" onclick={() => openRule([], null)}
            ><Icon name="plus" size={16} />{m.inv_ro_add_rule()}</Button
          >
        {/if}
      {/snippet}
    </InventoryHeader>

    <div class="flex flex-wrap items-center justify-between gap-4">
      <SegmentedControl
        value={view}
        options={[
          { value: 'suggest', label: m.inv_ro_view_suggest() },
          { value: 'rules', label: m.inv_ro_view_rules() },
        ]}
        onValueChange={setView}
        aria-label={m.inv_ro_view_label()}
      />
      {#if view === 'suggest'}
        <Field.Root orientation="horizontal" class="min-h-11 items-center">
          <Switch
            checked={showAll}
            onCheckedChange={(v: boolean) => {
              showAll = v;
            }}
          />
          <Field.Label>{m.inv_ro_show_all()}</Field.Label>
        </Field.Root>
      {/if}
    </div>

    {#if view === 'suggest'}
      {#if result && (result.transfers.length || result.purchaseOrders.length || result.failed.length || result.skipped.length)}
        <section aria-labelledby="ro-result" class="flex flex-col gap-3" data-testid="ro-result">
          <h2 id="ro-result" class="text-sm font-medium text-foreground">
            {m.inv_ro_result_title()}
          </h2>
          <ul class="divide-y border-y text-sm">
            {#each result.transfers as t (t.id)}
              <li class="flex min-h-11 items-center justify-between gap-3 py-2">
                <span class="min-w-0 truncate"
                  >{m.inv_ro_result_transfer({ name: t.from.name, count: t.lineCount })}</span
                >
                <Button
                  variant="link"
                  class="h-auto min-h-11 p-0"
                  href={tenantHref(`/inventory/transfers/${t.id}`)}>{m.inv_ro_open()}</Button
                >
              </li>
            {/each}
            {#each result.purchaseOrders as po (po.id)}
              <li class="flex min-h-11 items-center justify-between gap-3 py-2">
                <span class="min-w-0 truncate"
                  >{m.inv_ro_result_po({
                    number: po.orderNumber,
                    name: po.supplier?.name ?? m.inv_ro_no_supplier(),
                    count: po.lineCount,
                  })}</span
                >
                <Button
                  variant="link"
                  class="h-auto min-h-11 p-0"
                  href={tenantHref(`/inventory/purchase-orders/${po.id}`)}>{m.inv_ro_open()}</Button
                >
              </li>
            {/each}
          </ul>
          {#each result.failed as f (`${f.source}:${f.sourceId}`)}
            <Alert tone="destructive" title={m.inv_ro_result_failed({ count: f.lineCount })}
              >{draftFailure(f)}</Alert
            >
          {/each}
          {#if result.skipped.length}
            <Alert tone="warning">{m.inv_ro_result_skipped({ count: result.skipped.length })}</Alert
            >
          {/if}
          <p class="text-[0.8125rem] text-muted-foreground">{m.inv_ro_result_note()}</p>
        </section>
      {/if}

      <SectionView
        state={suggestSection}
        noun={m.inv_ro_noun()}
        featureLabel={m.inv_title()}
        {featureHref}
        onRetry={() => suggestions.refetch()}
        retrying={suggestions.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="size-5" /><Skeleton class="h-4 w-48" /><Skeleton
                  class="h-4 w-20 max-md:hidden"
                /><Skeleton class="ml-auto h-10 w-24" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="cart"
            align="start"
            title={m.inv_ro_empty_title()}
            description={m.inv_ro_empty_desc()}
          >
            {#snippet actions()}
              {#if access.reorderRules}
                <Button onclick={() => openRule([], null)}
                  ><Icon name="plus" size={16} />{m.inv_ro_add_rule()}</Button
                >
              {/if}
            {/snippet}
          </EmptyState>
        {/snippet}
        {#snippet data(d)}
          <div class="flex flex-col gap-8">
            <p class="text-[0.8125rem] text-muted-foreground">
              {m.inv_ro_demand_through({ date: d.demandThrough })}{d.truncated
                ? ` · ${m.inv_ro_truncated()}`
                : ''}
            </p>
            {#if d.lines.length === 0}
              <EmptyState
                icon="check-circle"
                align="start"
                title={m.inv_ro_all_good_title()}
                description={m.inv_ro_all_good_desc({ count: d.ruleCount })}
              />
            {:else}
              {#each groups as g (g.key)}
                <section aria-label={g.title} class="flex flex-col gap-2" data-group={g.key}>
                  <div class="flex items-baseline justify-between gap-3">
                    <h2 class="text-[0.9375rem] font-semibold text-foreground">{g.title}</h2>
                    <span class="text-[0.8125rem] text-muted-foreground">
                      {g.source === 'warehouse' ? m.inv_ro_makes_transfer() : m.inv_ro_makes_po()}
                    </span>
                  </div>
                  <ul
                    class={cn('divide-y border-y', suggestions.isFetching && 'opacity-70')}
                    aria-busy={suggestions.isFetching}
                  >
                    {#each g.lines as l (l.inventoryItemId)}
                      {@const can = draftable(l)}
                      {@const problem = problemLabel(l.problem)}
                      <li
                        class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
                        data-suggestion={l.inventoryItemId}
                      >
                        <Field.Root
                          orientation="horizontal"
                          class="min-h-11 min-w-0 flex-1 basis-64 items-center gap-3"
                        >
                          <Checkbox
                            checked={can && !unticked.has(l.inventoryItemId)}
                            disabled={!can || !access.reorderDrafts}
                            onCheckedChange={(v) => tick(l.inventoryItemId, v === true)}
                          />
                          <div class="flex min-w-0 flex-col gap-0.5">
                            <Field.Label class="truncate font-medium">{l.name}</Field.Label>
                            <Field.Description class="truncate text-xs tabular-nums">
                              {m.inv_ro_on_hand({ qty: qtyText(l.onHand, l.displayUnit) })}{coming(
                                l,
                              )
                                ? ` · ${m.inv_ro_coming({ qty: qtyText(coming(l), l.displayUnit) })}`
                                : ''} · {levels(l)}{Number(l.dailyDemand) > 0
                                ? ` · ${salesRateText(l.dailyDemand)}`
                                : ''}{#if l.warehouse?.onHand != null}
                                · {m.inv_ro_at_warehouse({ qty: qtyText(l.warehouse.onHand) })}{/if}
                              {#if problem}<span class="block text-warning-soft-foreground"
                                  >{problem}</span
                                >{/if}
                            </Field.Description>
                          </div>
                        </Field.Root>
                        <Badge tone="neutral" class="max-sm:hidden">{modeLabel(l.mode)}</Badge>
                        <Field.Root class="w-28" invalid={invalid.has(l.inventoryItemId)}>
                          <Field.Label class="sr-only"
                            >{m.inv_ro_qty_for({ item: l.name })}</Field.Label
                          >
                          <Input
                            value={edits[l.inventoryItemId] ?? String(Number(l.suggestedQty))}
                            oninput={(e: Event) =>
                              edit(l.inventoryItemId, (e.currentTarget as HTMLInputElement).value)}
                            inputmode="decimal"
                            disabled={!can || !access.reorderDrafts}
                            class="text-right tabular-nums"
                          />
                          {#if invalid.has(l.inventoryItemId)}<Field.Error
                              >{m.inv_ro_err_number()}</Field.Error
                            >{/if}
                        </Field.Root>
                        <span class="w-8 text-sm text-muted-foreground">{l.displayUnit}</span>
                      </li>
                    {/each}
                  </ul>
                </section>
              {/each}
            {/if}
          </div>
        {/snippet}
      </SectionView>

      {#if access.reorderDrafts && lines.length > 0}
        <div
          class="sticky bottom-16 z-20 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t bg-background px-4 py-3 sm:-mx-8 sm:px-8 md:bottom-0 lg:-mx-12 lg:px-12"
        >
          <p class="text-sm text-muted-foreground" role="status">
            {m.inv_ro_picked({ count: pickedCount })}
          </p>
          <Button
            size="touch"
            loading={creating}
            disabled={pickedCount === 0}
            onclick={createDrafts}
            data-testid="ro-create-drafts">{m.inv_ro_create_drafts()}</Button
          >
        </div>
      {/if}
    {:else}
      <SectionView
        state={rulesSection}
        noun={m.inv_ro_rules_noun()}
        featureLabel={m.inv_title()}
        {featureHref}
        onRetry={() => rules.refetch()}
        retrying={rules.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="size-5" /><Skeleton class="h-4 w-48" /><Skeleton
                  class="h-4 w-32 max-md:hidden"
                /><Skeleton class="ml-auto h-4 w-24" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="cart"
            align="start"
            title={m.inv_ro_rules_empty_title()}
            description={m.inv_ro_empty_desc()}
          >
            {#snippet actions()}
              {#if access.reorderRules}
                <Button onclick={() => openRule([], null)}
                  ><Icon name="plus" size={16} />{m.inv_ro_add_rule()}</Button
                >
              {/if}
            {/snippet}
          </EmptyState>
        {/snippet}
        {#snippet data(list)}
          <div class="flex flex-col gap-4">
            {#if access.reorderRules && selectedRules.size > 0}
              <div class="flex items-center gap-3">
                <span class="text-sm text-muted-foreground"
                  >{m.inv_ro_items_count({ count: selectedRules.size })}</span
                >
                <Button variant="outline" size="sm" onclick={editSelected}
                  ><Icon name="edit" size={16} />{m.inv_ro_edit_selected()}</Button
                >
              </div>
            {/if}
            <Table.Root caption={m.inv_ro_rules_caption()}>
              <Table.Header>
                <Table.Row>
                  {#if access.reorderRules}<Table.Head class="w-10"
                      ><span class="sr-only">{m.inv_ro_select()}</span></Table.Head
                    >{/if}
                  <Table.Head>{m.inv_ro_col_item()}</Table.Head>
                  <Table.Head class="max-md:hidden">{m.inv_ro_col_levels()}</Table.Head>
                  <Table.Head class="max-lg:hidden">{m.inv_ro_col_source()}</Table.Head>
                  <Table.Head>{m.inv_ro_col_status()}</Table.Head>
                  {#if access.reorderRules}<Table.Head
                      ><span class="sr-only">{m.inv_ro_actions()}</span></Table.Head
                    >{/if}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each list as r (r.id)}
                  <Table.Row data-rule={r.inventoryItemId}>
                    {#if access.reorderRules}
                      <Table.Cell>
                        <Checkbox
                          aria-label={m.inv_ro_select_item({ item: r.itemName })}
                          checked={selectedRules.has(r.inventoryItemId)}
                          onCheckedChange={(v) => selectRule(r.inventoryItemId, v === true)}
                        />
                      </Table.Cell>
                    {/if}
                    <Table.Cell>
                      <span class="flex flex-col">
                        <span class="font-medium text-foreground">{r.itemName}</span>
                        <span class="text-xs text-muted-foreground"
                          >{r.sku}{r.sku ? ' · ' : ''}{modeLabel(r.mode)}</span
                        >
                      </span>
                    </Table.Cell>
                    <Table.Cell class="text-muted-foreground tabular-nums max-md:hidden"
                      >{ruleLevels(r)}</Table.Cell
                    >
                    <Table.Cell class="text-muted-foreground max-lg:hidden"
                      >{ruleSource(r)}</Table.Cell
                    >
                    <Table.Cell
                      ><Badge tone={r.enabled ? 'success' : 'neutral'}
                        >{r.enabled ? m.inv_ro_on() : m.inv_ro_paused()}</Badge
                      ></Table.Cell
                    >
                    {#if access.reorderRules}
                      <Table.Cell class="text-right whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={m.inv_ro_edit_item({ item: r.itemName })}
                          onclick={() => openRule([{ id: r.inventoryItemId, name: r.itemName }], r)}
                          >{m.inv_ro_edit()}</Button
                        >
                        <Button
                          variant="destructive-ghost"
                          size="sm"
                          aria-label={m.inv_ro_remove_item({ item: r.itemName })}
                          onclick={() => (removing = r)}>{m.inv_ro_remove()}</Button
                        >
                      </Table.Cell>
                    {/if}
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>
        {/snippet}
      </SectionView>
    {/if}
  </div>

  {#if access.reorderRules}
    <ReorderRuleDialog
      bind:open={ruleOpen}
      businessId={p.businessId}
      {client}
      items={ruleItems}
      rule={ruleEditing}
      canCreateSupplier={access.manageSuppliers}
    />
    <ConfirmDialog
      open={removing !== null}
      title={m.inv_ro_remove_title()}
      description={removing ? m.inv_ro_remove_desc({ item: removing.itemName }) : ''}
      confirmLabel={m.inv_ro_remove()}
      tone="destructive"
      busy={removeBusy}
      onConfirm={removeRule}
      onCancel={() => (removing = null)}
    />
  {/if}
{/if}
