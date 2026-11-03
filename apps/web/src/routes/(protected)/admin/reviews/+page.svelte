<script lang="ts">
  import {
    ADMIN_HIDDEN_REVIEWS_PAGE,
    ADMIN_RESTORED_REVIEWS_PAGE,
    adminReviewKeys,
    fetchHiddenReviews,
    fetchRestoredReviews,
    restoreReview,
    toPresentedError,
    type AdminHiddenReviewFilter,
    type AdminHiddenReviewList,
    type AdminHiddenReviewRow,
    type AdminRestoredReviewList,
    type AdminRestoredReviewRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { REVIEW_HIDE_REASONS, type ReviewHideReason } from '@ocopus/domain/browser';
  import {
    Button,
    DataTable,
    Dialog,
    Field,
    FilterBar,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    Textarea,
    actionsColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { dateTimeOrDash as formatWhen } from '$lib/admin/format';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { pageParam, setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Hidden reviews (CX8 API, CX9 web; consumer-pages-plan v2 §7.3; UI-4g
   * List): every visit review and item rating an owner or manager hid,
   * across businesses, newest hide first. Hiding needs a listed reason
   * (never a low rating); a platform admin can restore one with an optional
   * note, which goes on the platform audit log with contact details
   * scrubbed. Filters and the page live in the URL. Admin is English-only.
   *
   * QA-8: a review held automatically (its public text had a phone number
   * or an email; no person hid it) says so, and "Restored by the business"
   * lists what owners and managers un-hid in the last 90 days, so a
   * hide-then-restore stays visible after it leaves the queue.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const REASON_LABELS: Record<ReviewHideReason, string> = {
    spam: 'Spam',
    abusive: 'Abusive',
    personal_data: 'Personal data',
    off_topic: 'Off topic',
    conflict_of_interest: 'Conflict of interest',
    illegal: 'Illegal',
  };

  const kind = $derived.by((): 'visit' | 'dish' | null => {
    const k = page.url.searchParams.get('kind');
    return k === 'visit' || k === 'dish' ? k : null;
  });
  const reason = $derived.by(() => {
    const r = page.url.searchParams.get('reason');
    return r && (REVIEW_HIDE_REASONS as readonly string[]).includes(r)
      ? (r as ReviewHideReason)
      : null;
  });
  const businessId = $derived(page.url.searchParams.get('business') || null);
  const pageNo = $derived(pageParam(page.url));
  const filter = $derived<AdminHiddenReviewFilter>({
    kind,
    reason,
    businessId,
    skip: (pageNo - 1) * ADMIN_HIDDEN_REVIEWS_PAGE,
    take: ADMIN_HIDDEN_REVIEWS_PAGE,
  });
  const filtered = $derived(!!kind || !!reason || !!businessId);
  const clearFilters = () => setUrlParams(page.url, { kind: null, reason: null, business: null });

  const result = createQuery(() => ({
    queryKey: adminReviewKeys.hidden(filter),
    queryFn: () => fetchHiddenReviews(client, filter),
    placeholderData: (previous: AdminHiddenReviewList | undefined) => previous,
  }));
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.items.length === 0 && pageNo === 1 }),
  );

  const ALL = '';
  const kindOptions = [
    { value: ALL, label: 'Reviews and ratings' },
    { value: 'visit', label: 'Visit reviews' },
    { value: 'dish', label: 'Item ratings' },
  ];
  const reasonOptions = [
    { value: ALL, label: 'Any reason' },
    ...REVIEW_HIDE_REASONS.map((r) => ({ value: r, label: REASON_LABELS[r] })),
  ];
  const fmt = new Intl.NumberFormat('en-IN');

  // ── Restored by the business (QA-8 P3-10) ──
  const restoredPage = $derived(Math.max(1, Number(page.url.searchParams.get('rpage')) || 1));
  const restoredFilter = $derived({
    businessId,
    skip: (restoredPage - 1) * ADMIN_RESTORED_REVIEWS_PAGE,
    take: ADMIN_RESTORED_REVIEWS_PAGE,
  });
  const restored = createQuery(() => ({
    queryKey: adminReviewKeys.restored(restoredFilter),
    queryFn: () => fetchRestoredReviews(client, restoredFilter),
    placeholderData: (previous: AdminRestoredReviewList | undefined) => previous,
  }));
  /** The filtered business's name, from the rows it filtered to (for the chip). */
  const businessName = $derived(
    businessId
      ? ([...(result.data?.items ?? []), ...(restored.data?.items ?? [])].find(
          (r) => r.business.id === businessId,
        )?.business.name ?? null)
      : null,
  );
  const restoredSection = sectionState(
    () => restored,
    () => ({ isEmpty: (r) => r.items.length === 0 && restoredPage === 1 }),
  );
  const ratingText = (k: 'visit' | 'dish', rating: number | null) =>
    rating === null
      ? null
      : k === 'dish' && (rating === 5 || rating === 1)
        ? rating === 5
          ? 'Liked'
          : 'Didn’t like'
        : `${rating} of 5`;
  const kindWord = (k: 'visit' | 'dish') => (k === 'visit' ? 'Visit review' : 'Item rating');
  const kindAndRating = (k: 'visit' | 'dish', rating: number | null) =>
    [kindWord(k), ratingText(k, rating)].filter(Boolean).join(' · ');

  /** Nothing hidden and nothing restored: one empty state for the page. */
  const firstRun = $derived(
    !filtered && section.current.status === 'empty' && restoredSection.current.status === 'empty',
  );

  // ── Restore ──
  let target = $state<AdminHiddenReviewRow | null>(null);
  let open = $state(false);
  let note = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);
  let cancelRef = $state<HTMLElement | null>(null);

  function ask(row: AdminHiddenReviewRow) {
    target = row;
    note = '';
    error = null;
    open = true;
  }
  function close() {
    open = false;
    error = null;
  }
  async function restore() {
    if (!target) return;
    const row = target;
    busy = true;
    error = null;
    try {
      await withStepUp(() => restoreReview(client, row.kind, row.id, note));
      open = false;
      toast.success(row.kind === 'visit' ? 'Review restored' : 'Item rating restored', {
        description: `Shown again on ${row.business.name}’s pages if the guest made it public.`,
      });
      await queryClient.invalidateQueries({ queryKey: adminReviewKeys.all });
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }

  const hiddenRows = $derived(result.data?.items ?? []);
  const hiddenModel = createDataTable<AdminHiddenReviewRow>({
    get data() {
      return hiddenRows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (r) => `${r.kind}:${r.id}`,
    mode: 'server',
    features: { pagination: { pageSizes: [ADMIN_HIDDEN_REVIEWS_PAGE] } },
    state: {
      get pagination() {
        return { pageIndex: pageNo - 1, pageSize: ADMIN_HIDDEN_REVIEWS_PAGE };
      },
    },
    onStateChange: (next) => {
      const p = next.pagination.pageIndex + 1;
      if (p !== pageNo) setUrlParams(page.url, { page: p > 1 ? String(p) : null }, true);
    },
    columns: [
      textColumn<AdminHiddenReviewRow>({
        id: 'business',
        header: 'Business',
        value: (r) => r.business.name,
        sub: (r) => kindAndRating(r.kind, r.rating),
        primary: true,
        def: { size: 220 },
      }),
      {
        id: 'text',
        header: 'Text',
        size: 260,
        meta: { label: 'Text' },
        cell: ({ row }) => renderSnippet(textCell, { text: row.original.text, gone: false }),
      } satisfies ColumnDef<AdminHiddenReviewRow>,
      textColumn<AdminHiddenReviewRow>({
        id: 'reason',
        header: 'Reason',
        value: (r) => REASON_LABELS[r.hiddenReason],
        sub: (r) =>
          !r.hiddenBy && r.hiddenReason === 'personal_data'
            ? 'Held automatically: a phone or email in the text'
            : null,
        def: { size: 170 },
      }),
      textColumn<AdminHiddenReviewRow>({
        id: 'hiddenAt',
        header: 'Hidden',
        value: (r) => formatWhen(r.hiddenAt),
        sub: (r) => `Written ${formatWhen(r.createdAt)}`,
        def: { size: 160 },
      }),
      actionsColumn<AdminHiddenReviewRow>({
        label: (r) => `${r.business.name}, ${kindWord(r.kind).toLowerCase()}`,
        actions: (r) => [
          { label: 'Restore…', icon: 'reactivate', onSelect: () => ask(r) },
          {
            label: 'Open the business',
            icon: 'businesses',
            href: `/admin/businesses/${r.business.id}`,
          },
          {
            label: 'Only this business',
            icon: 'filter',
            onSelect: () => setUrlParams(page.url, { business: r.business.id }),
          },
        ],
      }),
    ],
  });

  const restoredRows = $derived(restored.data?.items ?? []);
  const restoredModel = createDataTable<AdminRestoredReviewRow>({
    get data() {
      return restoredRows;
    },
    get rowCount() {
      return restored.data?.total ?? 0;
    },
    getRowId: (r) => r.auditId,
    mode: 'server',
    features: { pagination: { pageSizes: [ADMIN_RESTORED_REVIEWS_PAGE] } },
    state: {
      get pagination() {
        return { pageIndex: restoredPage - 1, pageSize: ADMIN_RESTORED_REVIEWS_PAGE };
      },
    },
    onStateChange: (next) => {
      const p = next.pagination.pageIndex + 1;
      if (p !== restoredPage) setUrlParams(page.url, { rpage: p > 1 ? String(p) : null }, true);
    },
    columns: [
      textColumn<AdminRestoredReviewRow>({
        id: 'business',
        header: 'Business',
        value: (r) => r.business.name,
        sub: (r) => kindAndRating(r.kind, r.rating),
        // Exceptions only: one hidden again after the restore.
        tag: (r) => (r.hiddenNow ? 'Hidden again' : null),
        primary: true,
        def: { size: 220 },
      }),
      {
        id: 'text',
        header: 'Text',
        size: 280,
        meta: { label: 'Text' },
        cell: ({ row }) =>
          renderSnippet(textCell, { text: row.original.text, gone: row.original.id === null }),
      } satisfies ColumnDef<AdminRestoredReviewRow>,
      textColumn<AdminRestoredReviewRow>({
        id: 'previousReason',
        header: 'Was hidden as',
        value: (r) => (r.previousReason ? REASON_LABELS[r.previousReason] : null),
        def: { size: 170 },
      }),
      textColumn<AdminRestoredReviewRow>({
        id: 'restoredAt',
        header: 'Restored',
        value: (r) => formatWhen(r.restoredAt),
        def: { size: 170 },
      }),
    ],
  });
</script>

{#snippet textCell(c: { text: string | null | undefined; gone: boolean })}
  {#if c.gone}
    <span class="text-sm text-muted-foreground">Deleted by the guest</span>
  {:else if c.text}
    <span
      class="line-clamp-2 block max-w-[18rem] text-sm break-words whitespace-normal"
      title={c.text}>{c.text}</span
    >
  {:else}
    <span class="text-sm text-muted-foreground">No text</span>
  {/if}
{/snippet}

<svelte:head><title>Hidden reviews · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Hidden reviews"
    description="Reviews and item ratings a business hid, newest first. A business may hide one only for a listed reason, never for a low rating; restore one hidden without a fair reason."
  >
    {#snippet meta()}{#if result.data && !firstRun}{fmt.format(result.data.total)}
        {result.data.total === 1 ? 'hidden review' : 'hidden reviews'}{/if}{/snippet}
  </PageHeader>

  {#if firstRun}
    <PageEmpty
      kind="first-run"
      icon="reviews"
      title="No hidden reviews"
      description="When a business hides a review or an item rating, it shows here for you to check. Ones a business shows again stay listed for 90 days."
    />
  {:else}
    <Section title="Hidden now" count={result.data ? fmt.format(result.data.total) : null}>
      <div class="flex flex-col gap-4">
        <FilterBar>
          {#snippet filters()}
            <Select
              class="w-52"
              aria-label="Kind"
              options={kindOptions}
              value={kind ?? ALL}
              onValueChange={(v) => setUrlParams(page.url, { kind: v || null })}
            />
            <Select
              class="w-48"
              aria-label="Reason"
              options={reasonOptions}
              value={reason ?? ALL}
              onValueChange={(v) => setUrlParams(page.url, { reason: v || null })}
            />
            {#if businessId}
              <Button
                variant="outline"
                size="touch"
                onclick={() => setUrlParams(page.url, { business: null })}
                data-testid="clear-business"
                >Only {businessName ?? 'one business'}
                <Icon name="close" size={16} /><span class="sr-only">: show every business</span
                ></Button
              >
            {/if}
            {#if filtered}
              <Button variant="ghost" size="touch" onclick={clearFilters}
                ><Icon name="close" size={16} /> Clear filters</Button
              >
            {/if}
          {/snippet}
        </FilterBar>
        <div data-testid="hidden-reviews-table">
          <DataTable
            model={hiddenModel}
            label="Hidden reviews"
            status={tableStatus(section.current.status)}
            errorMessage="Couldn’t load the hidden reviews. They stay hidden until you restore them."
            onRetry={() => result.refetch()}
            retrying={result.isFetching}
            stickyFirstColumn
            skeletonRows={5}
            class={result.isPlaceholderData ? 'opacity-70' : ''}
          >
            {#snippet empty()}
              {#if filtered}
                <PageEmpty
                  kind="filtered"
                  title="Nothing hidden matches these filters"
                  description="Change a filter or clear them."
                  onClear={clearFilters}
                />
              {:else}
                <PageEmpty kind="first-run" level={3} title="Nothing is hidden right now" />
              {/if}
            {/snippet}
          </DataTable>
        </div>
      </div>
    </Section>

    <Section
      title="Restored by the business"
      count={restored.data && restored.data.total > 0 ? fmt.format(restored.data.total) : null}
      description="Reviews an owner or manager hid and then showed again, in the last 90 days. A hide moves the business’s rating at once; check the pattern here."
    >
      <div data-testid="restored-reviews-table">
        <DataTable
          model={restoredModel}
          label="Reviews restored by the business"
          status={tableStatus(restoredSection.current.status)}
          errorMessage="Couldn’t load the restored reviews."
          onRetry={() => restored.refetch()}
          retrying={restored.isFetching}
          stickyFirstColumn
          skeletonRows={3}
          class={restored.isPlaceholderData ? 'opacity-70' : ''}
        >
          {#snippet empty()}
            <PageEmpty
              kind="first-run"
              level={3}
              title="Nothing restored in the last 90 days{businessId ? ' at this business' : ''}"
            />
          {/snippet}
        </DataTable>
      </div>
    </Section>
  {/if}
</div>

<Dialog.Root bind:open onOpenChange={(next) => !next && close()}>
  <Dialog.Content
    class="max-w-lg"
    onOpenAutoFocus={(event: Event) => {
      event.preventDefault();
      cancelRef?.focus();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>
        Restore this {target?.kind === 'dish' ? 'item rating' : 'review'}?
      </Dialog.Title>
      <Dialog.Description>
        {#if target}
          {target.business.name} hid it as “{REASON_LABELS[target.hiddenReason]}”. Restoring shows
          it again where the guest chose to publish it, and tells nobody. The restore goes on the
          platform audit log.
        {/if}
      </Dialog.Description>
    </Dialog.Header>
    <Field.Root>
      <Field.Label>Why restore? (optional)</Field.Label>
      <Textarea bind:value={note} rows={2} maxlength={500} data-testid="restore-note" />
      <Field.Description>Don’t type names or phone numbers.</Field.Description>
    </Field.Root>
    <FormAlert message={error} />
    <Dialog.Footer>
      <Button bind:ref={cancelRef} variant="outline" onclick={close}>Cancel</Button>
      <Button loading={busy} onclick={restore} data-testid="restore-confirm">Restore</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
