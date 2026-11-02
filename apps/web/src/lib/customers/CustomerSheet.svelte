<script lang="ts">
  import { saveText } from '$lib/files/save';
  import {
    ApiError,
    customerKeys,
    deleteCustomer,
    fetchCustomerConsents,
    fetchCustomerDataExport,
    fetchCustomerDetail,
    fetchCustomerOrders,
    formatDateTime,
    formatMonthYear,
    invalidateCustomers,
    toPresentedError,
    toSectionState,
    type ConsentList,
    type CustomerOrders,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    ConfirmDialog,
    ConsentRow,
    CopyButton,
    DropdownMenu,
    ErrorState,
    FactList,
    Icon,
    IconButton,
    ListSkeleton,
    Section,
    Sheet,
    Skeleton,
    StatusTimeline,
    moneyText,
    toast,
    type Fact,
    type StatusStep,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { m } from '@ocopus/i18n/messages';
  import type { CustomersAccess, CustomersPage } from './access';
  import { consentEventLabel, consentSourceLabel, sinceLabel } from './labels';
  import {
    consentDetail,
    consentRowState,
    contactText,
    day,
    formatPhone,
    orderStatusLabel,
    orderTypeLabel,
    paymentLabel,
    shownContact,
  } from './format';
  import CustomerFormDialog from './CustomerFormDialog.svelte';
  import RecordConsentDialog from './RecordConsentDialog.svelte';
  import MergeDialog from './MergeDialog.svelte';
  import EraseDialog from './EraseDialog.svelte';
  import { handoffRequestId, type PrivacyHandoff } from './privacy-handoff';
  import CustomerLoyalty from '$lib/loyalty/CustomerLoyalty.svelte';
  import CustomerAccountSection from '$lib/receivables/CustomerAccountSection.svelte';
  import CustomerStoreCreditSection from '$lib/stored-value/CustomerStoreCreditSection.svelte';

  /**
   * The customer profile (customers-brief §5.2; UI-4e Detail, read first): a
   * 480 px right sheet over the list. The header names them, `FactList`
   * holds the figures, then divided `Section`s answering four questions. Who (contact,
   * tax id), what they've had (orders and spend), what they're owed (points,
   * when the business runs loyalty), and what they agreed to (consent per
   * channel, with its history). Opening it is audited server-side.
   */
  interface Props {
    p: CustomersPage;
    access: CustomersAccess;
    client: PolicyClient;
    customerId: string | null;
    onClose: () => void;
    onOpen: (id: string) => void;
    onTag: (tag: string) => void;
    /** A privacy request handed over from the owner's queue (closed by the matching action). */
    privacyRequest?: PrivacyHandoff | null;
    onPrivacyRequestClosed?: () => void;
  }
  let {
    p,
    access,
    client,
    customerId,
    onClose,
    onOpen,
    onTag,
    privacyRequest = null,
    onPrivacyRequestClosed,
  }: Props = $props();

  const queryClient = useQueryClient();
  const id = $derived(customerId ?? '');
  const open = $derived(!!customerId);

  const detail = createQuery(() => ({
    queryKey: customerKeys.detail(p.businessId, id),
    queryFn: () => fetchCustomerDetail(client, p.businessId, id),
    enabled: open,
    // Contact details are fetched fresh each time the profile opens.
    staleTime: 0,
    gcTime: 60_000,
  }));
  const orders = createQuery(() => ({
    queryKey: customerKeys.orders(p.businessId, id),
    queryFn: () => fetchCustomerOrders(client, p.businessId, id),
    enabled: open && detail.isSuccess,
  }));
  const consents = createQuery(() => ({
    queryKey: customerKeys.consents(p.businessId, id),
    queryFn: () => fetchCustomerConsents(client, p.businessId, id),
    enabled: open && detail.isSuccess,
  }));

  const ordersSection = $derived(
    toSectionState(orders, { isEmpty: (d: CustomerOrders) => d.orders.length === 0 }),
  );
  const consentSection = $derived(toSectionState(consents));

  const d = $derived(detail.data ?? null);
  const c = $derived(d?.customer ?? null);
  const erased = $derived(c?.status === 'erased');
  const merged = $derived(
    detail.error instanceof ApiError && detail.error.code === 'CUSTOMER_MERGED'
      ? ((detail.error.details as { mergedInto?: string } | undefined)?.mergedInto ?? null)
      : null,
  );
  const ordersTotal = $derived(orders.data?.total ?? d?.figures.orders ?? 0);

  let editing = $state(false);
  let consentOpen = $state(false);
  let withdrawOpen = $state(false);
  let mergeOpen = $state(false);
  let eraseOpen = $state(false);
  let deleteOpen = $state(false);
  let busy = $state(false);

  const emailConsent = $derived(
    (consents.data?.consents ?? []).find((x) => x.channel === 'email') ?? null,
  );

  function steps(list: ConsentList): StatusStep[] {
    return [...list.events].reverse().map((e) => ({
      id: e.id,
      label: consentEventLabel(e.fromState, e.toState),
      detail: [
        formatDateTime(e.createdAt, { timeZone: p.timezone }),
        consentSourceLabel(e.source),
        e.actorName
          ? e.actorRole
            ? m.cust_consent_by_role({ name: e.actorName, role: e.actorRole })
            : m.cust_consent_by({ name: e.actorName })
          : null,
        m.cust_consent_notice_version({ version: String(e.noticeVersion) }),
      ]
        .filter(Boolean)
        .join(' · '),
      at: e.createdAt,
      tone:
        e.toState === 'granted' ? 'success' : e.toState === 'unsubscribed' ? 'destructive' : 'done',
    }));
  }

  async function downloadExport() {
    if (!c) return;
    try {
      const requestId = handoffRequestId(privacyRequest, 'access');
      const json = await fetchCustomerDataExport(client, p.businessId, c.id, requestId);
      // Personal data: saveFile releases the blob as soon as the save starts.
      await saveText(json, `customer-${c.id}.json`, 'application/json');
      toast.success(m.cust_sheet_toast_exported());
      if (requestId) {
        toast.success(m.cust_dsr_closed_toast());
        onPrivacyRequestClosed?.();
      }
    } catch (e) {
      toast.error(toPresentedError(e).message);
    }
  }

  async function remove() {
    if (!c) return;
    busy = true;
    try {
      await deleteCustomer(client, p.businessId, c.id);
      deleteOpen = false;
      toast.success(m.cust_sheet_toast_deleted());
      await invalidateCustomers(queryClient, p.businessId);
      onClose();
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      busy = false;
    }
  }

  const address = $derived.by(() => {
    const a = c?.address as
      { street?: string; city?: string; state?: string; postalCode?: string } | null | undefined;
    if (!a) return null;
    return [a.street, a.city, a.state, a.postalCode].filter(Boolean).join(', ') || null;
  });
  const hasOrders = $derived(ordersTotal > 0);

  /** Money in a fact: whole units, the exact amount on hover when it is shortened. */
  function moneyFact(id: string, label: string, v: number | string | null | undefined): Fact {
    const t = moneyText(v, p.currency, { compactFrom: Infinity });
    return { id, label, value: t?.short ?? '—', exact: t?.exact };
  }
  // Spend and average order are money: MANAGER+ only (STAFF get null and no fact).
  const facts = $derived<Fact[]>(
    d
      ? [
          ...(access.money ? [moneyFact('spend', m.cust_field_spend(), d.figures.spendNet)] : []),
          { id: 'orders', label: m.cust_field_orders(), value: String(d.figures.orders) },
          ...(access.money && d.figures.orders
            ? [moneyFact('avg', m.cust_field_avg_order(), d.figures.avgOrder)]
            : []),
          { id: 'last', label: m.cust_field_last_visit(), value: day(d.figures.lastVisitAt, p) },
          ...(d.figures.firstVisitAt
            ? [
                {
                  id: 'first',
                  label: m.cust_field_first_visit(),
                  value: day(d.figures.firstVisitAt, p),
                },
              ]
            : []),
        ]
      : [],
  );
</script>

<Sheet.Root
  {open}
  onOpenChange={(o) => {
    if (!o) onClose();
  }}
>
  <Sheet.Content
    side="right"
    class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-lg:w-[min(26.25rem,100%)] max-md:w-full"
  >
    {#if detail.isPending}
      <div class="flex flex-col gap-5 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">{m.cust_sheet_loading()}</Sheet.Title>
        <div class="flex flex-col gap-2" aria-hidden="true">
          <Skeleton class="h-6 w-48" /><Skeleton class="h-4 w-36" />
        </div>
        <FactList label={m.cust_sheet_loading()} facts={[]} loading skeleton={3} />
        <ListSkeleton rows={4} plain />
      </div>
    {:else if merged}
      <div class="flex flex-col gap-4 p-6">
        <Sheet.Title class="text-xl font-semibold tracking-tight"
          >{m.cust_sheet_merged_title()}</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground"
          >{m.cust_sheet_merged_desc()}</Sheet.Description
        >
        <Button variant="outline" class="self-start" onclick={() => onOpen(merged!)}
          >{m.cust_sheet_open_merged()}<Icon name="arrow-right" size={16} /></Button
        >
      </div>
    {:else if detail.isError || !d || !c}
      <div class="p-6">
        <Sheet.Title class="sr-only">{m.cust_sheet_customer()}</Sheet.Title>
        <ErrorState
          title={m.cust_sheet_load_failed()}
          message={detail.error?.message ?? ''}
          onRetry={() => detail.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else}
      <header class="flex flex-col gap-3 border-b px-6 pt-6 pb-5">
        <!-- pr-12 keeps the actions clear of the sheet's close button -->
        <div class="flex items-start justify-between gap-3 pr-12">
          <div class="flex min-w-0 flex-col gap-1">
            <Sheet.Title class="truncate text-xl font-semibold tracking-tight text-foreground"
              >{erased ? m.cust_erased_customer() : c.name}</Sheet.Title
            >
            <Sheet.Description class="text-sm text-muted-foreground">
              {#if erased}
                {m.cust_sheet_erased_on({ date: day(c.erasedAt, p) })}
              {:else}
                {sinceLabel(
                  p.noun,
                  formatMonthYear(c.createdAt, { timeZone: p.timezone }),
                )}{c.status === 'inactive' ? ` · ${m.cust_status_inactive()}` : ''}
              {/if}
            </Sheet.Description>
          </div>
          {#if !erased && (access.edit || access.manage)}
            <div class="flex shrink-0 items-center gap-1">
              {#if access.edit}
                <Button variant="outline" size="sm" onclick={() => (editing = true)}
                  ><Icon name="edit" size={16} />{m.common_edit()}</Button
                >
              {/if}
              {#if access.manage}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton
                        {...props}
                        icon="more"
                        label={m.cust_sheet_more_for({ name: c!.name })}
                        variant="ghost"
                      />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    {#if access.merge}
                      <DropdownMenu.Item onSelect={() => (mergeOpen = true)}
                        ><Icon name="merge" size={16} />{m.cust_sheet_merge()}</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.dataExport}
                      <DropdownMenu.Item onSelect={downloadExport}
                        ><Icon
                          name="data-export"
                          size={16}
                        />{m.cust_sheet_export()}</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.erase}
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item onSelect={() => (eraseOpen = true)}
                        ><Icon name="privacy" size={16} />{m.cust_sheet_erase()}</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.remove}
                      <DropdownMenu.Item disabled={hasOrders} onSelect={() => (deleteOpen = true)}
                        ><Icon name="trash" size={16} />{hasOrders
                          ? m.cust_sheet_has_orders()
                          : m.common_delete()}</DropdownMenu.Item
                      >
                    {/if}
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            </div>
          {/if}
        </div>
        <!-- Three to a row in the 480 px sheet; each row starts flush, without a rule. -->
        <FactList
          label={m.cust_u4_facts()}
          {facts}
          class="grid-cols-3 border-b-0 pb-0 [&>div:nth-child(3n+1)]:border-l-0 [&>div:nth-child(3n+1)]:pl-0"
        />
      </header>

      <div class="flex-1 divide-y overflow-y-auto">
        <!-- 1. Overview: who they are -->
        <Section level={3} title={m.cust_sheet_contact()} class="gap-2 px-6 py-5">
          {#if erased}
            <p class="text-sm text-muted-foreground">
              {m.cust_sheet_erased_removed()}
            </p>
          {:else}
            <dl class="divide-y text-[0.9375rem]">
              {#snippet contact(
                label: string,
                value: string | null,
                copyLabel: string | null = null,
              )}
                <div class="flex min-h-11 items-center justify-between gap-4 py-1.5">
                  <dt class="shrink-0 text-muted-foreground">{label}</dt>
                  <dd class="flex min-w-0 items-center gap-1 text-right text-foreground">
                    <span class="min-w-0 break-words tabular-nums"
                      >{shownContact(value) ?? '—'}</span
                    >
                    {#if copyLabel && value && value !== 'Unavailable'}
                      <CopyButton
                        {value}
                        aria-label={copyLabel}
                        variant="ghost"
                        size="sm"
                        class="shrink-0 px-2"
                      />
                    {/if}
                  </dd>
                </div>
              {/snippet}
              {@render contact(
                m.common_phone(),
                formatPhone(contactText(c.phone)) ?? (c.phoneMasked || null),
                m.cust_sheet_copy_phone(),
              )}
              {@render contact(
                m.cust_field_email(),
                contactText(c.email),
                m.cust_sheet_copy_email(),
              )}
              {@render contact(m.cust_field_address(), address)}
              {#if c.taxId}{@render contact(
                  m.cust_field_gstin(),
                  contactText(c.taxId),
                  m.cust_sheet_copy_gstin(),
                )}{/if}
            </dl>
            {#if c.tags.length || c.notes}
              <div class="flex flex-col gap-2 pt-3">
                {#if c.tags.length}
                  <ul class="flex flex-wrap gap-1.5" aria-label={m.cust_field_tags()}>
                    {#each c.tags as t (t)}
                      <li>
                        <Button
                          variant="outline"
                          size="sm"
                          class="h-9 rounded-full px-3 text-xs"
                          onclick={() => onTag(t)}
                          aria-label={m.cust_sheet_tagged({ tag: t })}>{t}</Button
                        >
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if c.notes}
                  <p class="text-sm whitespace-pre-line text-muted-foreground">{c.notes}</p>
                {/if}
              </div>
            {/if}
          {/if}
        </Section>

        {#if access.account && !erased}
          <CustomerAccountSection
            {client}
            businessId={p.businessId}
            customerId={id}
            currency={p.currency}
            tenant={p.tenant}
          />
        {/if}

        {#if access.storeCredit && !erased}
          <CustomerStoreCreditSection
            {client}
            businessId={p.businessId}
            customerId={id}
            customerName={c.name}
            currency={p.currency}
            timezone={p.timezone}
            canTopUp={access.storeCreditTopUp}
            canStatement={access.storeCreditStatement}
          />
        {/if}

        <!-- 2. Orders: what they've had -->
        <Section
          level={3}
          title={m.cust_field_orders()}
          count={ordersTotal > 0 ? ordersTotal : null}
          class="gap-2 px-6 py-5"
        >
          {#snippet actions()}
            {#if ordersTotal > 10}
              <Button
                variant="link"
                href="{p.tenant}/orders?customer={c!.id}"
                class="h-auto min-h-11 px-0 text-sm"
                >{m.cust_sheet_view_all({ count: ordersTotal })}</Button
              >
            {/if}
          {/snippet}
          <SectionView
            state={ordersSection}
            noun={m.cust_noun_orders()}
            level={3}
            onRetry={() => orders.refetch()}
            retrying={orders.isFetching}
          >
            {#snippet loading()}<ListSkeleton rows={3} plain />{/snippet}
            {#snippet empty()}
              <p class="text-sm text-muted-foreground">{m.cust_sheet_no_orders()}</p>
            {/snippet}
            {#snippet data(o)}
              <ul class="divide-y" aria-label={m.cust_sheet_latest_orders()}>
                {#each o.orders as row (row.id)}
                  {@const st = orderStatusLabel(row.status)}
                  <li>
                    <Button
                      variant="ghost"
                      href="{p.tenant}/orders/{row.id}"
                      class="h-auto min-h-11 w-full justify-between gap-3 rounded-none px-0 py-2 text-left font-normal hover:bg-transparent"
                    >
                      <span class="flex min-w-0 flex-col">
                        <span class="text-[0.9375rem] font-medium text-foreground tabular-nums"
                          >{row.invoiceNumber ??
                            (row.dailyNumber != null
                              ? `#${row.dailyNumber}`
                              : row.orderNumber)}</span
                        >
                        <span class="text-xs text-muted-foreground"
                          >{formatDateTime(row.createdAt, { timeZone: p.timezone })} · {orderTypeLabel(
                            row.orderType,
                          )} · {paymentLabel(row.paymentStatus)}</span
                        >
                      </span>
                      <span class="flex shrink-0 items-center gap-2">
                        {#if row.status !== 'completed'}<Badge tone={st.tone}>{st.label}</Badge
                          >{/if}
                        {#if access.money && row.total !== null}
                          <span class="font-medium text-foreground tabular-nums"
                            >{moneyText(row.total, p.currency, { compactFrom: Infinity, minor: true })?.short ??
                              ''}</span
                          >
                        {/if}
                      </span>
                    </Button>
                  </li>
                {/each}
              </ul>
            {/snippet}
          </SectionView>
        </Section>

        <!-- 3. Loyalty: what they're owed (only when the business runs loyalty) -->
        {#if d.loyalty && access.loyalty.read}
          <CustomerLoyalty
            businessId={p.businessId}
            customerId={c.id}
            customerName={c.name}
            timezone={p.timezone}
            {erased}
            access={access.loyalty}
            {client}
          />
        {/if}

        <!-- 4. Consent: what they agreed to -->
        <Section level={3} title={m.cust_sheet_marketing_consent()} class="gap-3 px-6 py-5">
          <SectionView
            state={consentSection}
            noun={m.cust_noun_consent()}
            level={3}
            onRetry={() => consents.refetch()}
            retrying={consents.isFetching}
          >
            {#snippet loading()}<Skeleton class="h-5 w-56" /><Skeleton
                class="mt-2 h-4 w-40"
              />{/snippet}
            {#snippet empty()}<span></span>{/snippet}
            {#snippet data(list)}
              <ConsentRow
                channel={m.cust_field_email()}
                state={consentRowState(emailConsent?.state)}
                detail={!c.email && !emailConsent
                  ? m.cust_sheet_no_email()
                  : consentDetail(emailConsent, p)}
              />
              {#if access.recordConsent && !erased}
                <div class="flex flex-wrap gap-2">
                  {#if emailConsent?.state !== 'granted'}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!c.email}
                      onclick={() => (consentOpen = true)}
                      ><Icon name="check-circle" size={16} />{emailConsent?.state === 'unsubscribed'
                        ? m.cust_sheet_record_new_consent()
                        : m.cust_record_consent()}</Button
                    >
                  {:else}
                    <Button variant="outline" size="sm" onclick={() => (withdrawOpen = true)}
                      ><Icon name="minus-circle" size={16} />{m.cust_sheet_withdraw()}</Button
                    >
                  {/if}
                </div>
                {#if !c.email}
                  <p class="text-xs text-muted-foreground">{m.cust_sheet_add_email_first()}</p>
                {/if}
              {/if}
              {#if list.events.length}
                <StatusTimeline
                  steps={steps(list)}
                  label={m.cust_sheet_consent_history()}
                  class="pt-2"
                />
              {/if}
            {/snippet}
          </SectionView>
        </Section>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>

{#if c && !erased}
  <CustomerFormDialog
    {p}
    {access}
    {client}
    open={editing}
    customer={c}
    onClose={() => (editing = false)}
    onSaved={() => (editing = false)}
    onOpenExisting={(other) => ((editing = false), onOpen(other))}
  />
  {#if access.recordConsent}
    <RecordConsentDialog
      {p}
      {client}
      customerId={c.id}
      customerName={c.name}
      regrant={emailConsent?.state === 'unsubscribed'}
      bind:open={consentOpen}
    />
    <RecordConsentDialog
      {p}
      {client}
      customerId={c.id}
      customerName={c.name}
      withdraw
      bind:open={withdrawOpen}
    />
  {/if}
  {#if access.merge}
    <MergeDialog {p} {client} survivor={c} bind:open={mergeOpen} onMerged={(sid) => onOpen(sid)} />
  {/if}
  {#if access.erase}
    <EraseDialog
      {p}
      {client}
      customer={c}
      bind:open={eraseOpen}
      requestId={handoffRequestId(privacyRequest, 'erasure')}
      onRequestClosed={onPrivacyRequestClosed}
    />
  {/if}
  <ConfirmDialog
    bind:open={deleteOpen}
    title={m.cust_sheet_delete_title({ name: c.name })}
    description={m.cust_sheet_delete_desc()}
    confirmLabel={m.cust_sheet_delete_confirm()}
    tone="destructive"
    {busy}
    onConfirm={remove}
  />
{/if}
