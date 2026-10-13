<script lang="ts">
  import {
    ApiError,
    cancelCount,
    countKeys,
    fetchCount,
    formatDateTime,
    invalidateInventory,
    missingReasons,
    postCount,
    reviewBuckets,
    signedMoneyLabel,
    submitCount,
    toPresentedError,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { STOCK_COUNT_STATUS_LABELS, STOCK_COUNT_TYPE_LABELS } from '@ocopus/domain/browser';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    FigureStrip,
    Icon,
    Skeleton,
    cn,
    toast,
    type BadgeTone,
    type Figure,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import CountEntry from '$lib/inventory/CountEntry.svelte';
  import CountReview, { type ReasonDraft } from '$lib/inventory/CountReview.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One count, three steps (inventory-brief §5.4): **Enter** (tablet first,
   * blind for STAFF), **Review** (MGR+: expected, counted, variance in
   * quantity and ₹, the band; lines inside it absorbed, lines outside need a
   * reason) and **Post** (one confirm; the server refuses a missing reason
   * or a manager approving only their own out-of-band lines, D13). Every
   * figure is the server's.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const countId = $derived(page.params.countId ?? '');

  const count = createQuery(() => ({
    queryKey: countKeys.detail(p?.businessId ?? '', countId),
    queryFn: () => fetchCount(client, p!.businessId, countId),
    enabled: !!p && !!access?.counts && !!countId,
  }));
  const section = $derived(toSectionState(count, { isEmpty: () => false }));
  const c = $derived(count.data);

  const open = $derived(c?.status === 'counting' || c?.status === 'submitted');
  const canReview = $derived(!!c?.canSeeExpected && !!access?.postCount);
  const stepParam = $derived(page.url.searchParams.get('step'));
  const step = $derived<'enter' | 'review'>(
    !c
      ? 'enter'
      : c.status === 'posted' || c.status === 'cancelled'
        ? 'review'
        : canReview &&
            (stepParam === 'review' || (c.status === 'submitted' && stepParam !== 'enter'))
          ? 'review'
          : 'enter',
  );
  const entryEditable = $derived(
    !!c &&
      !!access?.enterCount &&
      (c.status === 'counting' || (c.status === 'submitted' && !!access.postCount)),
  );

  let reasons = $state<Record<string, ReasonDraft>>({});
  let showMissing = $state(false);
  let confirmSubmit = $state(false);
  let confirmPost = $state(false);
  let confirmCancel = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let postKey = $state(crypto.randomUUID());

  const buckets = $derived(c ? reviewBuckets(c.lines) : { outside: [], within: [], uncounted: [] });
  const missing = $derived(missingReasons(buckets.outside, reasons));
  const uncounted = $derived(c ? c.lineCount - c.countedCount : 0);

  const goStep = (s: 'enter' | 'review') => {
    const url = new URL(page.url);
    url.searchParams.set('step', s);
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      noScroll: true,
      keepFocus: true,
    });
  };

  async function refresh() {
    await invalidateInventory(queryClient, p!.businessId);
  }

  async function doSubmit() {
    busy = true;
    error = null;
    try {
      await submitCount(client, p!.businessId, countId);
      await refresh();
      confirmSubmit = false;
      toast.success('Count submitted');
      if (canReview) goStep('review');
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  function askPost() {
    showMissing = true;
    if (missing.length) {
      error =
        missing.length === 1
          ? 'One line outside tolerance still needs a reason.'
          : `${missing.length} lines outside tolerance still need a reason.`;
      return;
    }
    error = null;
    confirmPost = true;
  }

  async function doPost() {
    if (!c) return;
    busy = true;
    error = null;
    try {
      await postCount(client, p!.businessId, countId, {
        reasons: buckets.outside.map((l) => ({
          inventoryItemId: l.inventoryItemId,
          reasonCode: reasons[l.inventoryItemId]!.reasonCode as never,
          ...(reasons[l.inventoryItemId]?.note?.trim()
            ? { note: reasons[l.inventoryItemId]!.note!.trim() }
            : {}),
        })),
        idempotencyKey: postKey,
      });
      await refresh();
      confirmPost = false;
      toast.success(`Count ${c.number} posted. Stock is what you counted.`);
    } catch (e) {
      confirmPost = false;
      if (e instanceof ApiError && e.code === 'COUNT_STATUS_CHANGED') await refresh();
      error =
        e instanceof ApiError && e.code === 'COUNT_SELF_APPROVAL'
          ? 'You entered every line outside tolerance yourself. Another manager or the owner needs to post it.'
          : toPresentedError(e).message;
      // A fresh key only after a definite refusal, so a lost reply retries the same post.
      if (e instanceof ApiError && e.status && e.status < 500) postKey = crypto.randomUUID();
    } finally {
      busy = false;
    }
  }

  async function doCancel() {
    busy = true;
    error = null;
    try {
      await cancelCount(client, p!.businessId, countId);
      await refresh();
      confirmCancel = false;
      toast.success('Count cancelled. Nothing was posted.');
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  const STATUS_TONE: Record<string, BadgeTone> = {
    counting: 'info',
    submitted: 'warning',
    posted: 'success',
    cancelled: 'neutral',
  };
  const money = (v: string | null | undefined) =>
    v == null ? null : signedMoneyLabel(v, p?.currency ?? 'INR');
  const lead = $derived<Figure>({
    id: 'variance',
    label: c?.status === 'posted' ? 'Variance posted' : 'Variance if posted',
    value: access?.seeCost
      ? money(c?.totals?.varianceValue ?? c?.varianceValue)
      : String(buckets.outside.length),
    hint: access?.seeCost ? 'counted − expected, at average cost' : 'lines outside tolerance',
    tone: 'default',
  });
  const figures = $derived<Figure[]>([
    {
      id: 'outside',
      label: 'Outside tolerance',
      value: c?.totals ? String(c.totals.outsideCount) : null,
      hint: access?.seeCost ? money(c?.totals?.outsideValue) : null,
      tone: (c?.totals?.outsideCount ?? 0) > 0 ? 'destructive' : 'default',
    },
    {
      id: 'within',
      label: 'Absorbed',
      title: 'Inside the band: max(% of usage since the last count, an absolute amount).',
      value: c?.totals ? String(c.totals.withinCount) : null,
      hint: access?.seeCost ? money(c?.totals?.withinValue) : null,
    },
    {
      id: 'uncounted',
      label: 'Not counted',
      value: c?.totals ? String(c.totals.uncountedCount) : null,
      hint: 'left out, not zero',
    },
  ]);
  const steps = $derived([
    { id: 'enter' as const, label: 'Enter', done: !!c && c.countedCount > 0 },
    { id: 'review' as const, label: 'Review', done: c?.status === 'posted' },
    { id: 'post' as const, label: 'Post', done: c?.status === 'posted' },
  ]);
  const clock = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
</script>

<svelte:head
  ><title>{c ? `Count ${c.number}` : 'Count'} · Inventory{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.counts}
  <StateNotice
    icon="forbidden"
    title="You can’t open counts"
    body="Your role in {p.businessName} doesn’t include stock counts."
  />
{:else}
  <div class="flex flex-col gap-8 pb-28 sm:pb-8">
    <div class="flex flex-col gap-4">
      <Button
        variant="ghost"
        href={`${p.tenant}/inventory/counts`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="chevron-left" size={16} />Counts</Button
      >
      <SectionView
        state={section}
        noun="the count"
        featureLabel="Inventory"
        onRetry={() => count.refetch()}
        retrying={count.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-3">
            <Skeleton class="h-9 w-56" /><Skeleton class="h-4 w-80" />
            <div class="mt-6 divide-y border-y">
              {#each [0, 1, 2, 3, 4] as i (i)}
                <div class="flex items-center gap-4 py-5">
                  <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-12 w-28" /><Skeleton
                    class="h-12 w-28"
                  />
                </div>
              {/each}
            </div>
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          <div class="flex flex-col gap-8">
            <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div class="flex min-w-0 flex-col gap-1.5">
                <div class="flex flex-wrap items-center gap-3">
                  <h1
                    class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
                  >
                    Count {d.number}
                  </h1>
                  <Badge tone={STATUS_TONE[d.status]}>{STOCK_COUNT_STATUS_LABELS[d.status]}</Badge>
                </div>
                <p class="text-[0.875rem] leading-6 text-muted-foreground">
                  {STOCK_COUNT_TYPE_LABELS[d.type].label} · {d.lineCount} items{d.blind
                    ? ' · blind'
                    : ''} · started by {d.startedBy}, {clock(d.startedAt)}
                </p>
              </div>
              {#if open && access.startCount}
                <Button variant="destructive-ghost" onclick={() => (confirmCancel = true)}
                  >Cancel count</Button
                >
              {/if}
            </header>

            {#if canReview || d.status === 'posted'}
              <ol class="flex items-center gap-2 text-sm" aria-label="Steps">
                {#each steps as s, i (s.id)}
                  {@const current =
                    (s.id === 'enter' && step === 'enter') ||
                    (s.id === 'review' && step === 'review' && d.status !== 'posted') ||
                    (s.id === 'post' && d.status === 'posted')}
                  <li class="flex items-center gap-2" aria-current={current ? 'step' : undefined}>
                    {#if i > 0}<span class="h-px w-6 bg-border" aria-hidden="true"></span>{/if}
                    {#if s.id === 'post' || !open}
                      <span
                        class={cn(
                          'inline-flex h-11 items-center gap-2 px-1',
                          current ? 'font-medium text-foreground' : 'text-muted-foreground',
                        )}
                      >
                        <span
                          class={cn(
                            'inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums',
                            current || s.done ? 'bg-primary text-primary-foreground' : 'bg-muted',
                          )}
                          >{#if s.done}<Icon name="check" size={16} />{:else}{i + 1}{/if}</span
                        >{s.label}
                      </span>
                    {:else}
                      <Button
                        variant="ghost"
                        class={cn(
                          'gap-2 px-1',
                          current ? 'text-foreground' : 'text-muted-foreground',
                        )}
                        onclick={() => goStep(s.id as 'enter' | 'review')}
                      >
                        <span
                          class={cn(
                            'inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums',
                            current ? 'bg-primary text-primary-foreground' : 'bg-muted',
                          )}>{i + 1}</span
                        >{s.label}
                      </Button>
                    {/if}
                  </li>
                {/each}
              </ol>
            {/if}

            {#if d.status === 'cancelled'}
              <Alert tone="info">This count was cancelled. Nothing was posted.</Alert>
            {:else if d.status === 'posted'}
              <Alert tone="success" title="Posted">
                {d.postedBy} posted it {d.postedAt ? clock(d.postedAt) : ''}. Stock became what was
                counted; sales since each line was counted still apply.{d.ownerNotified
                  ? ' The owner was told: the total crossed the alert amount.'
                  : ''}
              </Alert>
            {:else if d.status === 'submitted' && !canReview}
              <Alert tone="info">Submitted. A manager reviews and posts it.</Alert>
            {/if}

            {#if step === 'review' && d.canSeeExpected}
              <FigureStrip label="Count {d.number} review" loading={false} {lead} {figures} />
              <CountReview
                count={d}
                currency={p.currency}
                seeCost={access.seeCost}
                editable={open && access.postCount}
                bind:reasons
                {showMissing}
                itemHref={(id) => `${p.tenant}/inventory?item=${id}`}
              />
            {:else}
              <CountEntry
                count={d}
                businessId={p.businessId}
                timezone={p.timezone}
                {client}
                editable={entryEditable}
              />
            {/if}

            {#if error}<Alert tone="destructive">{error}</Alert>{/if}

            {#if open}
              <div
                class="fixed inset-x-0 bottom-16 z-20 flex gap-2 border-t bg-background px-4 py-3 sm:static sm:justify-end sm:border-t sm:bg-transparent sm:px-0 sm:pt-6"
              >
                {#if step === 'enter'}
                  {#if canReview}
                    <Button
                      variant="outline"
                      size="touch"
                      class="max-sm:flex-1"
                      onclick={() => goStep('review')}
                      >Review<Icon name="chevron-right" size={16} /></Button
                    >
                  {/if}
                  {#if d.status === 'counting' && access.enterCount}
                    <Button
                      size="touch"
                      class="max-sm:flex-1"
                      disabled={busy || d.countedCount === 0}
                      onclick={() => (uncounted > 0 ? (confirmSubmit = true) : doSubmit())}
                      >Submit count</Button
                    >
                  {/if}
                {:else if access.postCount}
                  <Button
                    variant="outline"
                    size="touch"
                    class="max-sm:flex-1"
                    onclick={() => goStep('enter')}
                    ><Icon name="chevron-left" size={16} />Back to entry</Button
                  >
                  <Button
                    size="touch"
                    class="max-sm:flex-1"
                    disabled={busy || !d.canPost}
                    onclick={askPost}>Post count</Button
                  >
                {/if}
              </div>
              {#if step === 'review' && d.postBlockedCode === 'COUNT_SELF_APPROVAL'}
                <p class="text-sm text-muted-foreground sm:text-right">
                  You entered every line outside tolerance yourself, so another manager or the owner
                  posts this one.
                </p>
              {/if}
            {/if}
          </div>

          <ConfirmDialog
            bind:open={confirmSubmit}
            title="Submit count {d.number}?"
            description="{uncounted} item{uncounted === 1
              ? ''
              : 's'} not counted. They’re left out of the post, not set to zero."
            confirmLabel="Submit anyway"
            {busy}
            onConfirm={doSubmit}
          />
          <ConfirmDialog
            bind:open={confirmPost}
            title="Post count {d.number}?"
            description="Posts {d.countedCount} line{d.countedCount === 1
              ? ''
              : 's'}. Stock becomes what you counted.{access.seeCost && d.totals?.varianceValue
              ? ` ${money(d.totals.varianceValue)} total variance.`
              : ''}"
            confirmLabel="Post count"
            {busy}
            onConfirm={doPost}
          />
          <ConfirmDialog
            bind:open={confirmCancel}
            title="Cancel count {d.number}?"
            description="Nothing is posted and the lines entered so far are kept on the cancelled count."
            confirmLabel="Cancel count"
            cancelLabel="Keep counting"
            tone="destructive"
            {busy}
            onConfirm={doCancel}
          />
        {/snippet}
      </SectionView>
    </div>
  </div>
{/if}
