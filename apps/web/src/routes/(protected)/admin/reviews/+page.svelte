<script lang="ts">
  import {
    ADMIN_HIDDEN_REVIEWS_PAGE,
    adminReviewKeys,
    fetchHiddenReviews,
    restoreReview,
    toPresentedError,
    type AdminHiddenReviewFilter,
    type AdminHiddenReviewRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { REVIEW_HIDE_REASONS, type ReviewHideReason } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    Dialog,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Select,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { dateTimeOrDash as formatWhen } from '$lib/admin/format';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { pageParam, setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Hidden reviews (CX8 API, CX9 web; consumer-pages-plan v2 §7.3): every
   * visit review and dish rating an owner or manager hid, across
   * businesses, newest hide first. Hiding needs a listed reason (never a low
   * rating); a platform admin can restore one with an optional note, which
   * goes on the platform audit log with contact details scrubbed. Filters
   * and the page live in the URL. Admin is English-only.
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
    return r && (REVIEW_HIDE_REASONS as readonly string[]).includes(r) ? (r as ReviewHideReason) : null;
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

  const result = createQuery(() => ({
    queryKey: adminReviewKeys.hidden(filter),
    queryFn: () => fetchHiddenReviews(client, filter),
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.items.length === 0 && pageNo === 1 }),
  );
  const totalPages = $derived(
    Math.max(1, Math.ceil((result.data?.total ?? 0) / ADMIN_HIDDEN_REVIEWS_PAGE)),
  );

  const ALL = '';
  const kindOptions = [
    { value: ALL, label: 'Visits and dishes' },
    { value: 'visit', label: 'Visit reviews' },
    { value: 'dish', label: 'Dish ratings' },
  ];
  const reasonOptions = [
    { value: ALL, label: 'Any reason' },
    ...REVIEW_HIDE_REASONS.map((r) => ({ value: r, label: REASON_LABELS[r] })),
  ];
  const fmt = new Intl.NumberFormat('en-IN');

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
      toast.success(row.kind === 'visit' ? 'Review restored' : 'Dish rating restored', {
        description: `Shown again on ${row.business.name}’s pages if the guest made it public.`,
      });
      await queryClient.invalidateQueries({ queryKey: adminReviewKeys.all });
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>Hidden reviews · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Hidden reviews"
    lead="Reviews and dish ratings a business hid, newest first. Owners hide only for a listed reason, never for a low rating; restore one that was hidden without a fair reason."
  />

  <div class="flex flex-wrap items-end gap-3 pb-4" role="group" aria-label="Filter hidden reviews">
    <Field.Root class="w-48">
      <Field.Label>Kind</Field.Label>
      <Select
        options={kindOptions}
        value={kind ?? ALL}
        onValueChange={(v) => setUrlParams(page.url, { kind: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-48">
      <Field.Label>Reason</Field.Label>
      <Select
        options={reasonOptions}
        value={reason ?? ALL}
        onValueChange={(v) => setUrlParams(page.url, { reason: v || null })}
      />
    </Field.Root>
    {#if businessId}
      <Button
        variant="outline"
        onclick={() => setUrlParams(page.url, { business: null })}
        data-testid="clear-business"
        ><Icon name="close" size={16} /> One business only</Button
      >
    {/if}
    {#if result.data}
      <p class="ml-auto text-sm text-muted-foreground tabular-nums" aria-live="polite">
        {fmt.format(result.data.total)}
        {result.data.total === 1 ? 'hidden review' : 'hidden reviews'}
      </p>
    {/if}
  </div>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading hidden reviews"
      headers={['Business', 'Kind', 'Rating', 'Text', 'Reason', 'Hidden', 'Written', '']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the hidden reviews"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    {#if filtered}
      <EmptyState
        align="start"
        level={2}
        icon="filter"
        title="No results for these filters"
        description="Nothing hidden matches. Change a filter or reset them."
      >
        {#snippet actions()}
          <Button
            variant="outline"
            onclick={() => setUrlParams(page.url, { kind: null, reason: null, business: null })}
            ><Icon name="close" size={16} /> Reset filters</Button
          >
        {/snippet}
      </EmptyState>
    {:else}
      <EmptyState
        align="start"
        level={2}
        icon="reviews"
        title="No hidden reviews"
        description="When a business hides a review or a dish rating it shows here."
      />
    {/if}
  {:else if result.data}
    <div data-testid="hidden-reviews-table" class={result.isPlaceholderData ? 'opacity-70' : ''}>
      <Table.Root label="Hidden reviews">
        <Table.Header>
          <tr class="border-b">
            <Table.Head>Business</Table.Head>
            <Table.Head>Kind</Table.Head>
            <Table.Head>Rating</Table.Head>
            <Table.Head>Text</Table.Head>
            <Table.Head>Reason</Table.Head>
            <Table.Head>Hidden</Table.Head>
            <Table.Head>Written</Table.Head>
            <Table.Head><span class="sr-only">Actions</span></Table.Head>
          </tr>
        </Table.Header>
        <Table.Body>
          {#each result.data.items as r (`${r.kind}:${r.id}`)}
            <Table.Row data-testid="hidden-review-row">
              <Table.Cell class="h-14 py-2">
                <a
                  href="/admin/businesses/{r.business.id}"
                  class="font-medium underline-offset-2 hover:underline">{r.business.name}</a
                >
              </Table.Cell>
              <Table.Cell class="text-sm">{r.kind === 'visit' ? 'Visit' : 'Dish'}</Table.Cell>
              <Table.Cell class="text-sm tabular-nums">
                {r.kind === 'dish' && (r.rating === 5 || r.rating === 1)
                  ? r.rating === 5
                    ? 'Liked'
                    : 'Didn’t like'
                  : `${r.rating} of 5`}
              </Table.Cell>
              <Table.Cell class="max-w-[22rem] text-sm">
                {#if r.text}
                  <span class="line-clamp-2 break-words" title={r.text}>{r.text}</span>
                {:else}
                  <span class="text-muted-foreground">No text</span>
                {/if}
              </Table.Cell>
              <Table.Cell><Badge tone="neutral">{REASON_LABELS[r.hiddenReason]}</Badge></Table.Cell>
              <Table.Cell class="text-sm text-muted-foreground tabular-nums"
                >{formatWhen(r.hiddenAt)}</Table.Cell
              >
              <Table.Cell class="text-sm text-muted-foreground tabular-nums"
                >{formatWhen(r.createdAt)}</Table.Cell
              >
              <Table.Cell class="text-right">
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => ask(r)}
                  data-testid="restore-{r.id}">Restore</Button
                >
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </div>
    <Pager
      page={pageNo}
      {totalPages}
      onPage={(p) => setUrlParams(page.url, { page: p > 1 ? String(p) : null }, true)}
    />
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
        Restore this {target?.kind === 'dish' ? 'dish rating' : 'review'}?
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
