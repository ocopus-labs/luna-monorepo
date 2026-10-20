<script lang="ts">
  import { downloadApiFileOrToast } from '$lib/files/save';
  import {
    customerKeys,
    customersExportPath,
    fetchCustomerStats,
    fetchCustomers,
    formatCount,
    formatPoints,
    searchKey,
    toSectionState,
    type CustomerConsentFilter,
    type CustomerList,
    type CustomerListFilters,
    type CustomerStatusFilter,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConsentRow,
    DropdownMenu,
    EmptyState,
    ErrorState,
    FigureStrip,
    Icon,
    IconButton,
    Input,
    Select,
    Skeleton,
    cn,
    type Figure,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { customersPage } from '$lib/customers/access';
  import { consentRowState, day, money, phoneCell } from '$lib/customers/format';
  import CustomerSheet from '$lib/customers/CustomerSheet.svelte';
  import { PRIVACY_HANDOFF_PARAMS, readPrivacyHandoff } from '$lib/customers/privacy-handoff';
  import CustomerFormDialog from '$lib/customers/CustomerFormDialog.svelte';
  import DuplicatesDialog from '$lib/customers/DuplicatesDialog.svelte';
  import { nounLabel, nounLower } from '$lib/customers/labels';
  import { m } from '@ocopus/i18n/messages';
  import type { PageProps } from './$types';

  /**
   * Customers (customers-brief §5.1): the figure strip, one search box, URL
   * filters and the list; a row opens the profile sheet (`?customer=`) with
   * the list still visible behind it. The search term lives only in this
   * component: it travels in a POST body and never touches the URL, the
   * query key (a one-way token stands in) or storage (D9, CRM-FR-41).
   */
  let { data }: PageProps = $props();
  const p = $derived(customersPage(data));
  const access = $derived(data.customers);
  const client = browserStaffClient();

  const PAGE_SIZE = 25;
  const params = $derived(page.url.searchParams);
  const status = $derived(
    (['active', 'inactive', 'erased'] as const).find((s) => s === params.get('status')),
  );
  const consent = $derived(
    access?.manage
      ? (['subscribed', 'none', 'unsubscribed'] as const).find((s) => s === params.get('consent'))
      : undefined,
  );
  const tag = $derived(params.get('tag') || undefined);
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const openId = $derived(params.get('customer'));
  const creating = $derived(params.get('new') === '1');
  // A privacy request handed over from the owner's queue (managers only act on it).
  const privacyRequest = $derived(access?.manage ? readPrivacyHandoff(params) : null);
  const clearPrivacyRequest = () =>
    setParams({ [PRIVACY_HANDOFF_PARAMS.id]: null, [PRIVACY_HANDOFF_PARAMS.kind]: null }, false);
  const ready = $derived(!!p && !!access?.read);

  // ── search (in memory only) ──
  let searchInput = $state('');
  let term = $state('');
  let debounce: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    searchInput = value;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      term = value.trim();
      if (pageNo !== 1) setParams({ page: null });
    }, 400);
  }
  function clearSearch() {
    clearTimeout(debounce);
    searchInput = '';
    term = '';
  }

  const filters = $derived<CustomerListFilters>({
    status: status as CustomerStatusFilter | undefined,
    consent: consent as CustomerConsentFilter | undefined,
    tag,
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const list = createQuery(() => ({
    queryKey: customerKeys.list(p?.businessId ?? '', filters, term ? searchKey(term) : null),
    queryFn: () => fetchCustomers(client, p!.businessId, filters, term),
    enabled: ready,
    placeholderData: (prev: CustomerList | undefined) => prev,
  }));
  const stats = createQuery(() => ({
    queryKey: customerKeys.stats(p?.businessId ?? ''),
    queryFn: () => fetchCustomerStats(client, p!.businessId),
    enabled: !!p && !!access?.stats,
  }));

  const listSection = $derived(
    toSectionState(list, { isEmpty: (d: CustomerList) => d.customers.length === 0 }),
  );

  function setParams(changes: Record<string, string | null>, resetPage = true) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (resetPage && !('page' in changes)) url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  const s = $derived(stats.data ?? null);
  // `p.noun` is the vertical's id word; these are its words in the UI language.
  const noun = $derived(nounLabel(p?.noun ?? 'Customers'));
  const nounLow = $derived(nounLower(p?.noun ?? 'Customers'));
  const lead = $derived<Figure>({
    id: 'total',
    label: noun,
    value: s ? formatCount(s.total) : null,
    hint: s
      ? s.inactive
        ? m.cust_list_inactive_count({ count: formatCount(s.inactive) })
        : m.cust_list_all_active()
      : null,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'new',
      label: m.cust_list_new_this_month(),
      value: s ? formatCount(s.newThisMonth) : null,
      title: m.cust_list_new_this_month_hint(),
    },
    {
      id: 'returning',
      label: m.cust_list_returning(),
      value: s ? m.cust_list_percent({ value: String(s.returning90dPct) }) : null,
      title: m.cust_list_returning_hint(),
    },
    {
      id: 'subscribers',
      label: m.cust_list_subscribed(),
      value: s ? formatCount(s.emailSubscribers) : null,
      hint: m.cust_list_subscribed_hint(),
    },
    ...(s && s.loyaltyMembers !== null
      ? [
          {
            id: 'loyalty',
            label: m.cust_list_loyalty_members(),
            value: formatCount(s.loyaltyMembers),
          },
        ]
      : []),
  ]);

  const statusOptions = $derived([
    { value: '', label: m.cust_status_active_and_inactive() },
    { value: 'active', label: m.cust_status_active() },
    { value: 'inactive', label: m.cust_status_inactive() },
    { value: 'erased', label: m.cust_status_erased() },
  ]);
  const consentOptions = $derived([
    { value: '', label: m.cust_consent_any() },
    { value: 'subscribed', label: m.cust_consent_subscribed() },
    { value: 'none', label: m.cust_consent_none() },
    { value: 'unsubscribed', label: m.cust_consent_unsubscribed() },
  ]);

  const total = $derived(list.data?.total ?? 0);
  const firstRow = $derived(total === 0 ? 0 : (pageNo - 1) * PAGE_SIZE + 1);
  const lastRow = $derived(Math.min(total, pageNo * PAGE_SIZE));
  const filtered = $derived(!!(status || consent || tag || term));
  const masked = $derived(!!list.data?.contactMasked);
  const exportHref = $derived(
    p && access?.exportCsv
      ? `${publicEnv().PUBLIC_API_BASE}${customersExportPath(p.businessId, { status, consent, tag })}`
      : null,
  );

  let duplicatesOpen = $state(false);

  function open(id: string) {
    setParams({ customer: id, new: null }, false);
  }

  /** ↑/↓ move between rows, Enter opens (the row is a button). */
  function rowKeys(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const body = (event.currentTarget as HTMLElement).closest('tbody');
    const rows = Array.from(body?.querySelectorAll<HTMLElement>('[data-row]') ?? []);
    const i = rows.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    event.preventDefault();
    rows[Math.min(rows.length - 1, Math.max(0, i + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  }
</script>

<svelte:head
  ><title>{p ? m.cust_list_head_title({ noun, business: p.businessName }) : noun}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    {#if access.stats}
      <header class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {noun}
        </h1>
      </header>
      <FigureStrip
        label={m.cust_list_at_a_glance({ noun })}
        loading={stats.isPending}
        {lead}
        {figures}
      />
    {/if}
    <StateNotice
      icon="forbidden"
      title={m.cust_list_limited_title()}
      body={m.cust_list_limited_body()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <header class="flex items-start justify-between gap-4 sm:items-end">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {noun}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {m.cust_list_lead()}
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        {#if exportHref || access.duplicates}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <IconButton
                  {...props}
                  icon="more"
                  label={m.cust_list_more_actions()}
                  variant="outline"
                />
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {#if exportHref}
                <DropdownMenu.Item onSelect={() => void downloadApiFileOrToast(exportHref!)}
                  ><Icon name="download" size={16} />{m.cust_list_export_csv()}</DropdownMenu.Item
                >
              {/if}
              {#if access.duplicates}
                <DropdownMenu.Item onSelect={() => (duplicatesOpen = true)}
                  ><Icon
                    name="merge"
                    size={16}
                  />{m.cust_list_review_duplicates()}</DropdownMenu.Item
                >
              {/if}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
        {#if access.create}
          <Button onclick={() => setParams({ new: '1', customer: null }, false)}
            ><Icon name="user-add" size={16} /><span class="max-sm:sr-only"
              >{m.cust_new_customer()}</span
            ></Button
          >
        {/if}
      </div>
    </header>

    {#if privacyRequest}
      <Alert tone="info">
        {privacyRequest.kind === 'access'
          ? m.cust_dsr_banner_access()
          : m.cust_dsr_banner_erasure()}
        {#snippet actions()}
          <Button variant="ghost" size="sm" onclick={clearPrivacyRequest}
            >{m.cust_dsr_banner_dismiss()}</Button
          >
        {/snippet}
      </Alert>
    {/if}

    {#if access.stats}
      {#if stats.isError && !stats.data}
        <ErrorState
          title={m.cust_list_figures_failed()}
          message={stats.error.message}
          onRetry={() => stats.refetch()}
          class="items-start text-left"
        />
      {:else}
        <FigureStrip
          label={m.cust_list_at_a_glance({ noun })}
          loading={stats.isPending}
          {lead}
          {figures}
        />
      {/if}
    {/if}

    <section aria-labelledby="list-h" class="flex flex-col gap-3">
      <h2 id="list-h" class="sr-only">{noun}</h2>

      {#if access.duplicates && (s?.possibleDuplicates ?? 0) > 0}
        <p class="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <Icon name="merge" size={16} />
          <span class="tabular-nums"
            >{m.cust_list_possible_duplicates({ count: s!.possibleDuplicates })}</span
          >
          <span aria-hidden="true">·</span>
          <Button
            variant="link"
            class="h-auto min-h-11 px-0"
            onclick={() => (duplicatesOpen = true)}>{m.cust_list_review()}</Button
          >
        </p>
      {/if}

      <div class="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div class="relative lg:flex-1">
          <Icon
            name="search"
            size={16}
            class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={searchInput}
            oninput={(e) => onSearch(e.currentTarget.value)}
            placeholder={m.cust_search_placeholder()}
            aria-label={m.cust_list_search_label({ noun: nounLow })}
            autocomplete="off"
            spellcheck={false}
            class="pl-9"
          />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Select
            value={status ?? ''}
            options={statusOptions}
            onValueChange={(v) => setParams({ status: v || null })}
            aria-label={m.cust_list_status_label({
              value: statusOptions.find((o) => o.value === (status ?? ''))?.label ?? '',
            })}
            class="w-full sm:w-48"
          />
          {#if access.manage}
            <Select
              value={consent ?? ''}
              options={consentOptions}
              onValueChange={(v) => setParams({ consent: v || null })}
              aria-label={m.cust_list_consent_label({
                value: consentOptions.find((o) => o.value === (consent ?? ''))?.label ?? '',
              })}
              class="w-full sm:w-44"
            />
          {/if}
          {#if tag}
            <Button variant="outline" size="sm" onclick={() => setParams({ tag: null })}
              >{m.cust_list_tag_chip({ tag })}<Icon name="close" size={16} /><span class="sr-only"
                >{m.cust_list_remove_filter()}</span
              ></Button
            >
          {/if}
        </div>
      </div>

      {#if masked}
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.cust_list_masked()}
        </p>
      {/if}

      <SectionView
        state={listSection}
        noun={nounLow}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3, 4, 5] as i (i)}
              <div class="flex items-center gap-4 py-3.5">
                <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24 max-md:hidden" /><Skeleton
                  class="h-4 w-20 max-lg:hidden"
                /><Skeleton class="ml-auto h-4 w-20" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          {#if list.data?.searchKind === 'partial_contact'}
            <EmptyState
              icon="search"
              align="start"
              title={m.cust_list_no_match()}
              description={m.cust_list_no_match_desc()}
            />
          {:else if filtered}
            <EmptyState
              icon="customers"
              align="start"
              title={m.cust_list_nobody()}
              description={m.cust_list_nobody_desc()}
            >
              {#snippet actions()}
                <Button
                  variant="outline"
                  onclick={() => (
                    clearSearch(),
                    setParams({ status: null, consent: null, tag: null })
                  )}>{m.cust_list_clear_all()}</Button
                >
              {/snippet}
            </EmptyState>
          {:else}
            <EmptyState
              icon="customers"
              align="start"
              title={m.cust_list_empty_title({ noun: nounLow })}
              description={m.cust_list_empty_desc()}
            >
              {#snippet actions()}
                {#if access.create}<Button onclick={() => setParams({ new: '1' }, false)}
                    ><Icon name="user-add" size={16} />{m.cust_new_customer()}</Button
                  >{/if}
              {/snippet}
            </EmptyState>
          {/if}
        {/snippet}
        {#snippet data(d)}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn('w-full border-collapse text-[0.875rem]', list.isFetching && 'opacity-70')}
            >
              <caption class="sr-only">{noun}</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">{m.common_name()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.common_phone()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.cust_field_last_visit()}</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                    >{m.cust_field_visits()}</th
                  >
                  {#if access.money}
                    <th scope="col" class="py-2 pr-6 text-right font-medium"
                      >{m.cust_field_spend()}</th
                    >
                  {/if}
                  {#if d.loyaltyOn}
                    <th scope="col" class="py-2 pr-3 text-right font-medium"
                      >{m.cust_field_points()}</th
                    >
                    <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden"
                      >{m.cust_field_tier()}</th
                    >
                  {/if}
                  <th scope="col" class="py-2 font-medium max-lg:hidden">{m.cust_field_email()}</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.customers as row (row.id)}
                  {@const erased = row.status === 'erased'}
                  <tr
                    class={cn(
                      'transition-colors hover:bg-muted/50',
                      openId === row.id && 'bg-muted/60',
                    )}
                  >
                    <td class="py-1.5 pr-3">
                      <Button
                        data-row
                        variant="ghost"
                        class="h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-medium text-foreground"
                        aria-current={openId === row.id ? 'true' : undefined}
                        onkeydown={rowKeys}
                        onclick={() => open(row.id)}
                      >
                        <span class={erased ? 'text-muted-foreground' : ''}
                          >{erased
                            ? m.cust_erased_customer_on({ date: day(row.erasedAt, p) })
                            : row.name}</span
                        >
                        {#if row.tags.length && !erased}
                          <span class="text-xs font-normal text-muted-foreground max-lg:hidden"
                            >{row.tags.join(' · ')}</span
                          >
                        {:else if row.status === 'inactive'}
                          <span class="text-xs font-normal text-muted-foreground"
                            >{m.cust_status_inactive()}</span
                          >
                        {/if}
                      </Button>
                    </td>
                    <td class="py-3 pr-3 text-muted-foreground tabular-nums">{phoneCell(row)}</td>
                    <td class="py-3 pr-3 text-muted-foreground tabular-nums"
                      >{day(row.lastVisitAt, p)}</td
                    >
                    <td
                      class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-lg:hidden"
                      >{row.visits}</td
                    >
                    {#if access.money}
                      <td class="py-3 pr-6 text-right font-medium text-foreground tabular-nums"
                        >{money(row.spendNet, p.currency)}</td
                      >
                    {/if}
                    {#if d.loyaltyOn}
                      <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                        >{row.points == null ? '—' : formatPoints(row.points)}</td
                      >
                      <td class="py-3 pr-3 text-muted-foreground max-lg:hidden"
                        >{row.tierName ?? '—'}</td
                      >
                    {/if}
                    <td class="py-3 max-lg:hidden">
                      {#if row.hasEmail}
                        <ConsentRow
                          compact
                          channel={m.cust_field_email()}
                          state={consentRowState(row.emailConsent)}
                        />
                      {:else}
                        <span class="text-muted-foreground">—</span>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label={noun}>
            {#each d.customers as row (row.id)}
              {@const erased = row.status === 'erased'}
              <li>
                <Button
                  variant="ghost"
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                  onclick={() => open(row.id)}
                >
                  <span class="flex min-w-0 flex-col gap-0.5">
                    <span
                      class={cn(
                        'truncate text-[0.9375rem] font-medium',
                        erased ? 'text-muted-foreground' : 'text-foreground',
                      )}>{erased ? m.cust_erased_customer() : row.name}</span
                    >
                    <span class="text-sm text-muted-foreground tabular-nums">{phoneCell(row)}</span>
                  </span>
                  <span class="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
                    {#if access.money}
                      <span class="text-sm font-medium text-foreground"
                        >{money(row.spendNet, p.currency)}</span
                      >
                    {/if}
                    <span class="text-sm text-muted-foreground">{day(row.lastVisitAt, p)}</span>
                  </span>
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav
              class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
              aria-label={m.cust_list_pages()}
            >
              <span class="tabular-nums" role="status"
                >{m.cust_list_range({ first: firstRow, last: lastRow, total })}</span
              >
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  onclick={() =>
                    setParams({ page: pageNo - 1 > 1 ? String(pageNo - 1) : null }, false)}
                  ><Icon name="chevron-left" size={16} />{m.cust_list_previous()}</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={lastRow >= total}
                  onclick={() => setParams({ page: String(pageNo + 1) }, false)}
                  >{m.cust_list_next()}<Icon name="chevron-right" size={16} /></Button
                >
              </span>
            </nav>
          {/if}
        {/snippet}
      </SectionView>
    </section>
  </div>

  <CustomerSheet
    {p}
    {access}
    {client}
    customerId={openId}
    onClose={() => setParams({ customer: null }, false)}
    onOpen={(id) => setParams({ customer: id }, false)}
    onTag={(t) => setParams({ tag: t, customer: null })}
    {privacyRequest}
    onPrivacyRequestClosed={clearPrivacyRequest}
  />
  <CustomerFormDialog
    {p}
    {access}
    {client}
    open={creating}
    customer={null}
    onClose={() => setParams({ new: null }, false)}
    onSaved={(id) => setParams({ new: null, customer: id }, false)}
    onOpenExisting={(id) => setParams({ new: null, customer: id }, false)}
  />
  {#if access.duplicates}
    <DuplicatesDialog {p} {client} bind:open={duplicatesOpen} onOpen={(id) => open(id)} />
  {/if}
{/if}
