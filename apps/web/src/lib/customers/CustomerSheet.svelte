<script lang="ts">
  import {
    ApiError,
    consentEventLabel,
    consentSourceLabel,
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
    Icon,
    IconButton,
    Sheet,
    Skeleton,
    StatusTimeline,
    toast,
    type StatusStep,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import type { CustomersAccess, CustomersPage } from './access';
  import {
    consentDetail,
    consentRowState,
    contactText,
    day,
    formatPhone,
    money,
    orderStatusLabel,
    orderTypeLabel,
    paymentLabel,
  } from './format';
  import CustomerFormDialog from './CustomerFormDialog.svelte';
  import RecordConsentDialog from './RecordConsentDialog.svelte';
  import MergeDialog from './MergeDialog.svelte';
  import EraseDialog from './EraseDialog.svelte';
  import CustomerLoyalty from '$lib/loyalty/CustomerLoyalty.svelte';

  /**
   * The customer profile (customers-brief §5.2): a 480 px right sheet over
   * the list, four divided sections answering four questions. Who (contact,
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
  }
  let { p, access, client, customerId, onClose, onOpen, onTag }: Props = $props();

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
        e.actorName ? `by ${e.actorName}${e.actorRole ? ` (${e.actorRole})` : ''}` : null,
        `notice ${e.noticeVersion}`,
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
      const json = await fetchCustomerDataExport(client, p.businessId, c.id);
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `customer-${c.id}.json`;
      a.click();
      // The blob holds personal data: release it as soon as the save starts.
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      toast.success('Customer data exported');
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
      toast.success('Customer deleted');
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
      | { street?: string; city?: string; state?: string; postalCode?: string }
      | null
      | undefined;
    if (!a) return null;
    return [a.street, a.city, a.state, a.postalCode].filter(Boolean).join(', ') || null;
  });
  const hasOrders = $derived(ordersTotal > 0);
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
      <div class="flex flex-col gap-4 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">Loading the customer…</Sheet.Title>
        <Skeleton class="h-6 w-48" /><Skeleton class="h-4 w-36" />
        <div class="flex gap-6 pt-2">
          {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10 w-16" />{/each}
        </div>
        <div class="divide-y">
          {#each [0, 1, 2, 3] as i (i)}<div class="flex justify-between py-3">
              <Skeleton class="h-4 w-20" /><Skeleton class="h-4 w-36" />
            </div>{/each}
        </div>
      </div>
    {:else if merged}
      <div class="flex flex-col gap-4 p-6">
        <Sheet.Title class="text-xl font-semibold tracking-tight">Merged customer</Sheet.Title>
        <Sheet.Description class="text-sm text-muted-foreground"
          >This record was merged into another customer.</Sheet.Description
        >
        <Button variant="outline" class="self-start" onclick={() => onOpen(merged!)}
          >Open the merged customer<Icon name="arrow-right" size={16} /></Button
        >
      </div>
    {:else if detail.isError || !d || !c}
      <div class="p-6">
        <Sheet.Title class="sr-only">Customer</Sheet.Title>
        <ErrorState
          title="Couldn’t load this customer"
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
              >{erased ? 'Erased customer' : c.name}</Sheet.Title
            >
            <Sheet.Description class="text-sm text-muted-foreground">
              {#if erased}
                Erased on {day(c.erasedAt, p)}. Orders and invoices are kept.
              {:else}
                {p.noun === 'Customers' ? 'Customer' : p.noun.slice(0, -1)} since {formatMonthYear(
                  c.createdAt,
                  { timeZone: p.timezone },
                )}{c.status === 'inactive' ? ' · Inactive' : ''}
              {/if}
            </Sheet.Description>
          </div>
          {#if !erased && (access.edit || access.manage)}
            <div class="flex shrink-0 items-center gap-1">
              {#if access.edit}
                <Button variant="outline" size="sm" onclick={() => (editing = true)}
                  ><Icon name="edit" size={16} />Edit</Button
                >
              {/if}
              {#if access.manage}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton {...props} icon="more" label="More for {c!.name}" variant="ghost" />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    {#if access.merge}
                      <DropdownMenu.Item onSelect={() => (mergeOpen = true)}
                        ><Icon name="merge" size={16} />Merge with another customer…</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.dataExport}
                      <DropdownMenu.Item onSelect={downloadExport}
                        ><Icon name="data-export" size={16} />Export this customer’s data</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.erase}
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item onSelect={() => (eraseOpen = true)}
                        ><Icon name="privacy" size={16} />Erase this customer</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.remove}
                      <DropdownMenu.Item
                        disabled={hasOrders}
                        onSelect={() => (deleteOpen = true)}
                        ><Icon name="trash" size={16} />{hasOrders
                          ? 'Has orders: erase instead'
                          : 'Delete'}</DropdownMenu.Item
                      >
                    {/if}
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            </div>
          {/if}
        </div>
        <dl class="grid grid-cols-3 gap-x-4 gap-y-3 pt-1">
          {#snippet fig(label: string, value: string)}
            <div class="flex min-w-0 flex-col gap-0.5">
              <dt class="text-xs text-muted-foreground">{label}</dt>
              <dd class="truncate text-[0.9375rem] font-semibold text-foreground tabular-nums">
                {value}
              </dd>
            </div>
          {/snippet}
          <!-- Spend and average order are money: MANAGER+ only (STAFF get null). -->
          {#if access.money}{@render fig('Spend', money(d.figures.spendNet, p.currency))}{/if}
          {@render fig('Orders', String(d.figures.orders))}
          {#if access.money}{@render fig(
              'Avg order',
              d.figures.orders ? money(d.figures.avgOrder, p.currency) : '—',
            )}{/if}
          {@render fig('Last visit', day(d.figures.lastVisitAt, p))}
          {@render fig('First visit', day(d.figures.firstVisitAt, p))}
        </dl>
      </header>

      <div class="flex-1 divide-y overflow-y-auto">
        <!-- 1. Overview: who they are -->
        <section class="flex flex-col gap-1 px-6 py-5" aria-labelledby="cus-contact-h">
          <h3 id="cus-contact-h" class="text-sm font-semibold text-foreground">Contact</h3>
          {#if erased}
            <p class="text-sm text-muted-foreground">
              Name, phone, email, address, GSTIN, notes and tags were removed.
            </p>
          {:else}
            <dl class="divide-y text-[0.9375rem]">
              {#snippet contact(label: string, value: string | null, copy = false)}
                <div class="flex min-h-11 items-center justify-between gap-4 py-1.5">
                  <dt class="text-muted-foreground">{label}</dt>
                  <dd class="flex min-w-0 items-center gap-1 text-right text-foreground">
                    <span class="truncate tabular-nums">{value ?? '—'}</span>
                    {#if copy && value && value !== 'Unavailable'}
                      <CopyButton
                        {value}
                        aria-label="Copy {label.toLowerCase()}"
                        variant="ghost"
                        size="sm"
                        class="shrink-0 px-2"
                      />
                    {/if}
                  </dd>
                </div>
              {/snippet}
              {@render contact('Phone', formatPhone(contactText(c.phone)) ?? (c.phoneMasked || null), true)}
              {@render contact('Email', contactText(c.email), true)}
              {@render contact('Address', address)}
              {#if c.taxId}{@render contact('GSTIN', contactText(c.taxId), true)}{/if}
            </dl>
            {#if c.tags.length || c.notes}
              <div class="flex flex-col gap-2 pt-3">
                {#if c.tags.length}
                  <ul class="flex flex-wrap gap-1.5" aria-label="Tags">
                    {#each c.tags as t (t)}
                      <li>
                        <Button
                          variant="outline"
                          size="sm"
                          class="h-9 rounded-full px-3 text-xs"
                          onclick={() => onTag(t)}
                          aria-label="Show customers tagged {t}">{t}</Button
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
        </section>

        <!-- 2. Orders: what they've had -->
        <section class="flex flex-col gap-2 px-6 py-5" aria-labelledby="cus-orders-h">
          <div class="flex items-baseline justify-between gap-3">
            <h3 id="cus-orders-h" class="text-sm font-semibold text-foreground">Orders</h3>
            {#if ordersTotal > 10}
              <Button
                variant="link"
                href="{p.tenant}/orders?customer={c.id}"
                class="h-auto min-h-11 px-0 text-sm">View all {ordersTotal}</Button
              >
            {/if}
          </div>
          <SectionView
            state={ordersSection}
            noun="orders"
            level={3}
            onRetry={() => orders.refetch()}
            retrying={orders.isFetching}
          >
            {#snippet loading()}
              {#each [0, 1, 2] as i (i)}<div class="flex justify-between py-2">
                  <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-16" />
                </div>{/each}
            {/snippet}
            {#snippet empty()}
              <p class="text-sm text-muted-foreground">No orders yet.</p>
            {/snippet}
            {#snippet data(o)}
              <ul class="divide-y" aria-label="Latest orders">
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
                          >{row.orderNumber}</span
                        >
                        <span class="text-xs text-muted-foreground"
                          >{formatDateTime(row.createdAt, { timeZone: p.timezone })} · {orderTypeLabel(
                            row.orderType,
                          )} · {paymentLabel(row.paymentStatus)}</span
                        >
                      </span>
                      <span class="flex shrink-0 items-center gap-2">
                        {#if row.status !== 'completed'}<Badge tone={st.tone}>{st.label}</Badge>{/if}
                        {#if access.money && row.total !== null}
                          <span class="font-medium text-foreground tabular-nums"
                            >{money(row.total, p.currency)}</span
                          >
                        {/if}
                      </span>
                    </Button>
                  </li>
                {/each}
              </ul>
            {/snippet}
          </SectionView>
        </section>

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
        <section class="flex flex-col gap-3 px-6 py-5" aria-labelledby="cus-consent-h">
          <h3 id="cus-consent-h" class="text-sm font-semibold text-foreground">Marketing consent</h3>
          <SectionView
            state={consentSection}
            noun="consent"
            level={3}
            onRetry={() => consents.refetch()}
            retrying={consents.isFetching}
          >
            {#snippet loading()}<Skeleton class="h-5 w-56" /><Skeleton class="mt-2 h-4 w-40" />{/snippet}
            {#snippet empty()}<span></span>{/snippet}
            {#snippet data(list)}
              <ConsentRow
                channel="Email"
                state={consentRowState(emailConsent?.state)}
                detail={!c.email && !emailConsent
                  ? 'No email address on file.'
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
                        ? 'Record new consent'
                        : 'Record consent'}</Button
                    >
                  {:else}
                    <Button variant="outline" size="sm" onclick={() => (withdrawOpen = true)}
                      ><Icon name="minus-circle" size={16} />Withdraw</Button
                    >
                  {/if}
                </div>
                {#if !c.email}
                  <p class="text-xs text-muted-foreground">Add an email address to record consent.</p>
                {/if}
              {/if}
              {#if list.events.length}
                <StatusTimeline steps={steps(list)} label="Consent history" class="pt-2" />
              {/if}
            {/snippet}
          </SectionView>
        </section>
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
    <EraseDialog {p} {client} customer={c} bind:open={eraseOpen} />
  {/if}
  <ConfirmDialog
    bind:open={deleteOpen}
    title="Delete {c.name}?"
    description="They have no orders, so the record is removed completely. This can’t be undone."
    confirmLabel="Delete customer"
    tone="destructive"
    {busy}
    onConfirm={remove}
  />
{/if}
