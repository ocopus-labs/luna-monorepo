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
  import { m } from '@ocopus/i18n/messages';
  import { countStatusLabel, countTypeLabel } from '$lib/inventory/labels';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    DropdownMenu,
    FactList,
    Icon,
    IconButton,
    PageEmpty,
    PageHeader,
    TableSkeleton,
    cn,
    toast,
    type BadgeTone,
    type Fact,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import CountEntry from '$lib/inventory/CountEntry.svelte';
  import CountReview, { type ReasonDraft } from '$lib/inventory/CountReview.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One count, three steps (inventory-brief §5.4): **Enter** (tablet first,
   * blind for STAFF), **Review** (MGR+: expected, counted, variance in
   * quantity and ₹, the band; lines inside it absorbed, lines outside need a
   * reason) and **Post** (one confirm; the server refuses a missing reason
   * or a manager approving only their own out-of-band lines, D13). Every
   * figure is the server's. UI-4b Detail: `PageHeader` with the state badge
   * and Cancel in the overflow menu, the review figures as a `FactList`.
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
      toast.success(m.inv_count_toast_submitted());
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
      error = m.inv_count_missing_reasons({ count: missing.length });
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
      toast.success(m.inv_count_toast_posted({ number: c.number }));
    } catch (e) {
      confirmPost = false;
      if (e instanceof ApiError && e.code === 'COUNT_STATUS_CHANGED') await refresh();
      error =
        e instanceof ApiError && e.code === 'COUNT_SELF_APPROVAL'
          ? m.inv_count_self_approval()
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
      toast.success(m.inv_count_toast_cancelled());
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
  const facts = $derived.by<Fact[]>(() => {
    const t = c?.totals;
    const out: Fact[] = [];
    out.push(
      access?.seeCost
        ? {
            id: 'variance',
            label:
              c?.status === 'posted'
                ? m.inv_count_variance_posted()
                : m.inv_count_variance_if_posted(),
            value: money(t?.varianceValue ?? c?.varianceValue) ?? '—',
            sub: m.inv_count_variance_hint_cost(),
          }
        : {
            id: 'variance',
            label: m.inv_review_outside(),
            value: String(buckets.outside.length),
            sub: m.inv_count_variance_hint(),
          },
    );
    if (t) {
      if (access?.seeCost)
        out.push({
          id: 'outside',
          label: m.inv_review_outside(),
          value: String(t.outsideCount),
          sub: money(t.outsideValue),
          tone: t.outsideCount > 0 ? 'destructive' : 'default',
        });
      out.push(
        {
          id: 'within',
          label: m.inv_count_absorbed(),
          value: String(t.withinCount),
          sub: access?.seeCost ? money(t.withinValue) : m.inv_count_absorbed_title(),
        },
        {
          id: 'uncounted',
          label: m.inv_count_not_counted(),
          value: String(t.uncountedCount),
          sub: m.inv_count_left_out_hint(),
        },
      );
    }
    return out;
  });
  const steps = $derived([
    { id: 'enter' as const, label: m.inv_step_enter(), done: !!c && c.countedCount > 0 },
    { id: 'review' as const, label: m.inv_step_review(), done: c?.status === 'posted' },
    { id: 'post' as const, label: m.inv_step_post(), done: c?.status === 'posted' },
  ]);
  const clock = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
</script>

<svelte:head
  ><title
    >{c ? m.inv_count_number({ number: c.number }) : m.inv_move_count_variance()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.counts}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_tab_counts()}
      back={{ href: `${p.tenant}/inventory`, label: m.inv_tab_stock() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.inv_counts_forbidden_title()}
      description={m.inv_counts_forbidden_body({ business: p.businessName })}
    />
  </div>
{:else}
  {@const back = { href: `${p.tenant}/inventory/counts`, label: m.inv_tab_counts() }}
  <div class="flex flex-col gap-8 pb-28 sm:pb-8">
    <SectionView
      state={section}
      noun={m.inv_noun_the_count()}
      featureLabel={m.inv_title()}
      onRetry={() => count.refetch()}
      retrying={count.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <PageHeader title={m.inv_move_count_variance()} {back} />
          <FactList label={m.inv_move_count_variance()} facts={[]} loading />
          <TableSkeleton
            columns={[{ label: m.common_name() }, { numeric: true }, { numeric: true }]}
            rows={6}
          />
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-8">
          <PageHeader title={m.inv_count_number({ number: d.number })} {back}>
            {#snippet status()}
              <Badge tone={STATUS_TONE[d.status]}>{countStatusLabel(d.status)}</Badge>
            {/snippet}
            {#snippet meta()}
              <span
                >{(d.blind ? m.inv_count_meta_blind : m.inv_count_meta)({
                  type: countTypeLabel(d.type),
                  count: d.lineCount,
                  who: d.startedBy,
                  when: clock(d.startedAt),
                })}</span
              >
            {/snippet}
            {#snippet actions()}
              {#if open && access.startCount}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton
                        {...props}
                        icon="more"
                        variant="outline"
                        label={m.inv_ui_count_more({ number: d.number })}
                      />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item variant="destructive" onSelect={() => (confirmCancel = true)}
                      ><Icon name="close" size={16} />{m.inv_cancel_count()}</DropdownMenu.Item
                    >
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            {/snippet}
          </PageHeader>

            {#if canReview || d.status === 'posted'}
              <ol class="flex items-center gap-2 text-sm" aria-label={m.inv_steps()}>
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
              <Alert tone="info">{m.inv_count_was_cancelled()}</Alert>
            {:else if d.status === 'posted'}
              <Alert tone="success" title={m.inv_count_status_posted()}>
                {(d.ownerNotified ? m.inv_count_posted_body_notified : m.inv_count_posted_body)({
                  who: d.postedBy ?? '',
                  when: d.postedAt ? clock(d.postedAt) : '',
                })}
              </Alert>
            {:else if d.status === 'submitted' && !canReview}
              <Alert tone="info">{m.inv_count_submitted_note()}</Alert>
            {/if}

            {#if step === 'review' && d.canSeeExpected}
              <FactList label={m.inv_count_review_label({ number: d.number })} {facts} />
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
                class="fixed inset-x-0 bottom-[var(--shell-bottom-inset,0px)] z-20 flex gap-2 border-t bg-background px-4 py-3 sm:static sm:justify-end sm:border-t sm:bg-transparent sm:px-0 sm:pt-6"
              >
                {#if step === 'enter'}
                  {#if canReview}
                    <Button
                      variant="outline"
                      size="touch"
                      class="max-sm:flex-1"
                      onclick={() => goStep('review')}
                      >{m.inv_step_review()}<Icon name="chevron-right" size={16} /></Button
                    >
                  {/if}
                  {#if d.status === 'counting' && access.enterCount}
                    <Button
                      size="touch"
                      class="max-sm:flex-1"
                      disabled={busy || d.countedCount === 0}
                      onclick={() => (uncounted > 0 ? (confirmSubmit = true) : doSubmit())}
                      >{m.inv_submit_count()}</Button
                    >
                  {/if}
                {:else if access.postCount}
                  <Button
                    variant="outline"
                    size="touch"
                    class="max-sm:flex-1"
                    onclick={() => goStep('enter')}
                    ><Icon name="chevron-left" size={16} />{m.inv_back_to_entry()}</Button
                  >
                  <Button
                    size="touch"
                    class="max-sm:flex-1"
                    disabled={busy || !d.canPost}
                    onclick={askPost}>{m.inv_post_count()}</Button
                  >
                {/if}
              </div>
              {#if step === 'review' && d.postBlockedCode === 'COUNT_SELF_APPROVAL'}
                <p class="text-sm text-muted-foreground sm:text-right">
                  {m.inv_count_self_approval_note()}
                </p>
              {/if}
              {#if step === 'review' && d.postBlockedCode === 'STOCK_AUDIT_APPROVAL_REQUIRED'}
                <p class="text-sm text-muted-foreground sm:text-right">
                  {m.inv_count_owner_approval_note()}
                </p>
              {:else if step === 'review' && d.needsOwnerApproval && d.canPost}
                <p class="text-sm text-muted-foreground sm:text-right">
                  {m.inv_count_owner_approving_note()}
                </p>
              {/if}
            {/if}
          </div>

          <ConfirmDialog
            bind:open={confirmSubmit}
            title={m.inv_count_submit_title({ number: d.number })}
            description={m.inv_count_submit_desc({ count: uncounted })}
            confirmLabel={m.inv_submit_anyway()}
            {busy}
            onConfirm={doSubmit}
          />
          <ConfirmDialog
            bind:open={confirmPost}
            title={m.inv_count_post_title({ number: d.number })}
            description={access.seeCost && d.totals?.varianceValue
              ? m.inv_count_post_desc_money({
                  count: d.countedCount,
                  amount: money(d.totals.varianceValue) ?? '',
                })
              : m.inv_count_post_desc({ count: d.countedCount })}
            confirmLabel={m.inv_post_count()}
            {busy}
            onConfirm={doPost}
          />
          <ConfirmDialog
            bind:open={confirmCancel}
            title={m.inv_count_cancel_title({ number: d.number })}
            description={m.inv_count_cancel_desc()}
            confirmLabel={m.inv_cancel_count()}
            cancelLabel={m.inv_keep_counting()}
            tone="destructive"
            {busy}
            onConfirm={doCancel}
          />
        {/snippet}
    </SectionView>
  </div>
{/if}
