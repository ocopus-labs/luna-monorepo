<script lang="ts">
  import { downloadApiFileOrToast } from '$lib/files/save';
  import {
    customerKeys,
    customersExportPath,
    fetchCustomerStats,
    fetchCustomers,
    formatCount,
    searchKey,
    toSectionState,
    type CustomerConsentFilter,
    type CustomerList,
    type CustomerListFilters,
    type CustomerListRow,
    type CustomerStatusFilter,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    DropdownMenu,
    FilterBar,
    Icon,
    IconButton,
    Input,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    countColumn,
    createDataTable,
    moneyColumn,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { customersPage } from '$lib/customers/access';
  import { day, phoneCell } from '$lib/customers/format';
  import CustomerSheet from '$lib/customers/CustomerSheet.svelte';
  import CustomerActivity from '$lib/customers/CustomerActivity.svelte';
  import { PRIVACY_HANDOFF_PARAMS, readPrivacyHandoff } from '$lib/customers/privacy-handoff';
  import CustomerFormDialog from '$lib/customers/CustomerFormDialog.svelte';
  import DuplicatesDialog from '$lib/customers/DuplicatesDialog.svelte';
  import { consentDisplay, nounLabel, nounLower } from '$lib/customers/labels';
  import { m } from '@ocopus/i18n/messages';
  import type { PageProps } from './$types';

  /**
   * Customers (customers-brief §5.1; UI-4e List): the header with the
   * figures in words, "Who comes back" (counts only), then one search box,
   * URL filters and the shared table; a row opens the profile sheet
   * (`?customer=`) with the list still behind it. The search term lives only
   * in this component: it travels in a POST body and never touches the URL,
   * the query key (a one-way token stands in) or storage (D9, CRM-FR-41).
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

  const filtered = $derived(!!(status || consent || tag || term));
  const listSection = $derived(
    toSectionState(list, { isEmpty: (d: CustomerList) => d.customers.length === 0 && !filtered }),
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
  function clearFilters() {
    clearSearch();
    setParams({ status: null, consent: null, tag: null });
  }

  const s = $derived(stats.data ?? null);
  // `p.noun` is the vertical's id word; these are its words in the UI language.
  const noun = $derived(nounLabel(p?.noun ?? 'Customers'));
  const nounLow = $derived(nounLower(p?.noun ?? 'Customers'));

  /** The figures in words, on the header's meta line (a List has no summary grid). */
  const metaLine = $derived(
    s && s.total > 0
      ? [
          m.cust_u4_meta_total({ count: s.total, shown: formatCount(s.total) }),
          s.inactive ? m.cust_list_inactive_count({ count: formatCount(s.inactive) }) : null,
          s.newThisMonth
            ? m.cust_u4_meta_new({ count: s.newThisMonth, shown: formatCount(s.newThisMonth) })
            : null,
          s.emailSubscribers
            ? m.cust_u4_meta_subscribed({
                count: s.emailSubscribers,
                shown: formatCount(s.emailSubscribers),
              })
            : null,
          s.loyaltyMembers
            ? m.cust_u4_meta_loyalty({
                count: s.loyaltyMembers,
                shown: formatCount(s.loyaltyMembers),
              })
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : null,
  );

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

  const rows = $derived(list.data?.customers ?? []);
  const total = $derived(list.data?.total ?? 0);
  const masked = $derived(!!list.data?.contactMasked);
  const loyaltyOn = $derived(!!list.data?.loyaltyOn);
  const exportHref = $derived(
    p && access?.exportCsv
      ? `${publicEnv().PUBLIC_API_BASE}${customersExportPath(p.businessId, { status, consent, tag })}`
      : null,
  );

  let duplicatesOpen = $state(false);

  /** The profile link: this list's URL with `?customer=`, so Back closes it. */
  function rowHref(row: CustomerListRow): string {
    const url = new URL(page.url);
    url.searchParams.set('customer', row.id);
    url.searchParams.delete('new');
    return `${url.pathname}${url.search}`;
  }
  const erasedName = (row: CustomerListRow) =>
    m.cust_erased_customer_on({ date: day(row.erasedAt, p!) });

  const columns: ColumnDef<CustomerListRow>[] = [
    textColumn<CustomerListRow>({
      id: 'name',
      header: m.common_name(),
      value: (r) => (r.status === 'erased' ? erasedName(r) : r.name),
      // Tags are the business's own words: shown as written, after a label.
      sub: (r) =>
        r.status !== 'erased' && r.tags.length ? m.cust_u4_tags({ tags: r.tags.join(', ') }) : null,
      tag: (r) => (r.status === 'inactive' ? m.cust_status_inactive() : null),
      primary: true,
      def: { enableSorting: false, size: 240 },
    }),
    textColumn<CustomerListRow>({
      id: 'phone',
      header: m.common_phone(),
      value: (r) => (r.status === 'erased' ? null : phoneCell(r)),
      // Email consent rides under the phone: no column of dashes when few have an email.
      sub: (r) =>
        r.hasEmail && r.status !== 'erased'
          ? m.cust_u4_email_consent({ state: consentDisplay(r.emailConsent).word })
          : null,
      def: { enableSorting: false, size: 170 },
    }),
    textColumn<CustomerListRow>({
      id: 'lastVisit',
      header: m.cust_field_last_visit(),
      value: (r) => (r.lastVisitAt ? day(r.lastVisitAt, p!) : null),
      def: { enableSorting: false, size: 130 },
    }),
    countColumn<CustomerListRow>({
      id: 'visits',
      header: m.cust_field_visits(),
      count: (r) => r.visits,
      def: {
        enableSorting: false,
        size: 96,
        meta: { cellClass: 'max-lg:hidden', headerClass: 'max-lg:hidden' },
      },
    }),
    moneyColumn<CustomerListRow>({
      id: 'spend',
      header: m.cust_field_spend(),
      amount: (r) => r.spendNet,
      currency: () => p!.currency,
      def: { enableSorting: false, size: 130 },
    }),
    countColumn<CustomerListRow>({
      id: 'points',
      header: m.cust_field_points(),
      count: (r) => r.points,
      sub: (r) => r.tierName ?? null,
      def: { enableSorting: false, size: 110 },
    }),
  ];

  const model = createDataTable<CustomerListRow>({
    get data() {
      return rows;
    },
    get rowCount() {
      return total;
    },
    columns,
    getRowId: (r) => r.id,
    mode: 'server',
    features: { pagination: { pageSizes: [PAGE_SIZE] } },
    state: {
      get pagination() {
        return { pageIndex: pageNo - 1, pageSize: PAGE_SIZE };
      },
      // STAFF never get money (the API sends null): the column isn't drawn.
      // Points only where the business runs loyalty and someone on the page has some.
      get columnVisibility() {
        return {
          spend: !!access?.money,
          points: loyaltyOn && rows.some((r) => (r.points ?? 0) !== 0),
        };
      },
    },
    onStateChange: (next) => {
      const idx = next.pagination.pageIndex;
      if (idx !== pageNo - 1) setParams({ page: idx > 0 ? String(idx + 1) : null }, false);
    },
  });
  const tableStatus = $derived(
    listSection.status === 'loading'
      ? 'loading'
      : listSection.status === 'error'
        ? 'error'
        : 'data',
  );
  const countText = $derived(
    list.data && filtered ? m.cust_u4_count({ count: total, shown: formatCount(total) }) : null,
  );
</script>

<svelte:head
  ><title>{p ? m.cust_list_head_title({ noun, business: p.businessName }) : noun}</title
  ></svelte:head
>

{#snippet header(withActions: boolean)}
  <PageHeader title={noun} description={m.cust_list_lead()}>
    {#snippet meta()}{#if metaLine}{metaLine}{/if}{/snippet}
    {#snippet actions()}
      {#if withActions && access}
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
      {/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <!-- ACCOUNTANT: the shape of the customer book, never the people in it. -->
  <div class="flex flex-col gap-10">
    {@render header(false)}
    {#if access.stats}
      <CustomerActivity {client} businessId={p.businessId} stats={s} {nounLow} />
    {/if}
    <PageEmpty
      kind="restricted"
      title={m.cust_list_limited_title()}
      description={m.cust_list_limited_body()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <!-- First run: the empty state carries the one next step, not the header. -->
    {@render header(listSection.status !== 'empty')}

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

    {#if listSection.status === 'empty'}
      <PageEmpty
        kind="first-run"
        icon="customers"
        title={m.cust_list_empty_title({ noun: nounLow })}
        description={m.cust_list_empty_desc()}
        action={access.create
          ? {
              label: m.cust_new_customer(),
              icon: 'user-add',
              onclick: () => setParams({ new: '1' }, false),
            }
          : null}
      />
    {:else}
      {#if access.stats}
        <CustomerActivity {client} businessId={p.businessId} stats={s} {nounLow} />
      {/if}

      <Section title={noun} count={list.data ? formatCount(total) : null} id="customer-list">
        <div class="flex flex-col gap-4">
          <FilterBar count={countText}>
            {#snippet search()}
              <div class="relative min-w-0 flex-1">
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
                  class="h-11 pl-9"
                />
              </div>
            {/snippet}
            {#snippet filters()}
              <Select
                value={status ?? ''}
                options={statusOptions}
                onValueChange={(v) => setParams({ status: v || null })}
                aria-label={m.cust_list_status_label({
                  value: statusOptions.find((o) => o.value === (status ?? ''))?.label ?? '',
                })}
                class="w-48"
              />
              {#if access.manage}
                <Select
                  value={consent ?? ''}
                  options={consentOptions}
                  onValueChange={(v) => setParams({ consent: v || null })}
                  aria-label={m.cust_list_consent_label({
                    value: consentOptions.find((o) => o.value === (consent ?? ''))?.label ?? '',
                  })}
                  class="w-44"
                />
              {/if}
              {#if tag}
                <Button variant="outline" size="touch" onclick={() => setParams({ tag: null })}
                  >{m.cust_list_tag_chip({ tag })}<Icon name="close" size={16} /><span
                    class="sr-only">{m.cust_list_remove_filter()}</span
                  ></Button
                >
              {/if}
            {/snippet}
          </FilterBar>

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

          <!-- Opening a profile keeps the list where it was (the sheet is a URL state). -->
          <div data-sveltekit-noscroll data-sveltekit-keepfocus>
            <DataTable
              {model}
              label={noun}
              status={tableStatus}
              errorMessage={m.cust_u4_list_failed({ noun: nounLow })}
              onRetry={() => list.refetch()}
              retrying={list.isFetching}
              {rowHref}
              rowLabel={(r) => (r.status === 'erased' ? m.cust_erased_customer() : r.name)}
              stickyFirstColumn
              skeletonRows={8}
            >
              {#snippet empty()}
                {#if list.data?.searchKind === 'partial_contact'}
                  <PageEmpty
                    kind="filtered"
                    title={m.cust_list_no_match()}
                    description={m.cust_list_no_match_desc()}
                    onClear={clearFilters}
                  />
                {:else}
                  <PageEmpty
                    kind="filtered"
                    title={m.cust_list_nobody()}
                    description={m.cust_list_nobody_desc()}
                    onClear={clearFilters}
                  />
                {/if}
              {/snippet}
            </DataTable>
          </div>
        </div>
        {#snippet footnote()}{#if masked}{m.cust_list_masked()}{/if}{/snippet}
      </Section>
    {/if}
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
    <DuplicatesDialog
      {p}
      {client}
      bind:open={duplicatesOpen}
      onOpen={(id) => setParams({ customer: id, new: null }, false)}
    />
  {/if}
{/if}
