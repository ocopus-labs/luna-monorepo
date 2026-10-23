<script lang="ts">
  import { onMount } from 'svelte';
  import { Alert, Button, ConfirmDialog, Skeleton, Stars } from '@ocopus/ui';
  import {
    ApiError,
    deleteMyReview,
    fetchMyReviews,
    formatDate,
    toPresentedError,
    updateMyReview,
    type MyReviewRow,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import PlaceTile from '$lib/store/PlaceTile.svelte';
  import ReviewSheet, { type ReviewSheetStart, type ReviewSheetValue } from '$lib/store/reviews/ReviewSheet.svelte';
  import { storeClient } from '$lib/store/customer.svelte';

  /**
   * Your reviews (consumer-pages-plan v2 §5.6, §7.1, CX9): every visit review
   * you wrote while signed in, at every Luna business, newest first, with
   * who can see it and the business's reply. Edit (stars, words, who sees
   * it) or delete within 30 days of the order. Dish and delivery ratings are
   * changed from the order's tracker.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  type Load = { state: 'loading' } | { state: 'ready'; value: MyReviewRow[] } | { state: 'error' };
  let list = $state<Load>({ state: 'loading' });

  async function load() {
    list = { state: 'loading' };
    try {
      list = { state: 'ready', value: await fetchMyReviews(storeClient()) };
    } catch {
      list = { state: 'error' };
    }
  }
  onMount(() => void load());

  let editing = $state<MyReviewRow | null>(null);
  let sheetOpen = $state(false);
  let start = $state<ReviewSheetStart>({ rating: 0, text: '', visibility: 'private', displayName: '' });
  function edit(r: MyReviewRow) {
    editing = r;
    start = { rating: r.rating, text: r.text ?? '', visibility: r.visibility, displayName: r.displayName ?? '' };
    sheetOpen = true;
  }
  async function save(v: ReviewSheetValue): Promise<{ googleReviewUrl: string | null }> {
    if (!editing) return { googleReviewUrl: null };
    const saved = await updateMyReview(storeClient(), editing.id, {
      rating: v.rating,
      text: v.text,
      visibility: v.visibility,
      displayName: v.displayName,
    });
    if (list.state === 'ready') {
      list = {
        state: 'ready',
        value: list.value.map((r) => (r.id === saved.id ? { ...r, ...saved } : r)),
      };
    }
    // The Google link is offered after the first send, on the tracker.
    return { googleReviewUrl: null };
  }

  let removing = $state<MyReviewRow | null>(null);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  let actionError = $state<string | null>(null);
  async function remove() {
    if (!removing) return;
    deleting = true;
    actionError = null;
    try {
      await deleteMyReview(storeClient(), removing.id);
      if (list.state === 'ready') list = { state: 'ready', value: list.value.filter((r) => r.id !== removing!.id) };
      deleteOpen = false;
      removing = null;
    } catch (err) {
      actionError = err instanceof ApiError ? toPresentedError(err).message : m.store_review_delete_failed();
    } finally {
      deleting = false;
    }
  }
  const errorOf = (err: unknown) =>
    err instanceof ApiError && err.status > 0 && err.status < 500 ? toPresentedError(err).message : m.store_review_send_failed();
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_acct_reviews(), name: appName })}</title></svelte:head>

<h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">{m.store_acct_reviews()}</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_acct_reviews_intro()}</p>

<div class="mt-6">
  {#if list.state === 'loading'}
    <ul class="divide-y divide-border" aria-hidden="true">
      {#each [0, 1] as i (i)}
        <li class="flex gap-4 py-4">
          <Skeleton class="size-12 rounded-2xl" />
          <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-64 max-w-full" /></div>
        </li>
      {/each}
    </ul>
  {:else if list.state === 'error'}
    <div class="flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
    </div>
  {:else if list.value.length === 0}
    <div class="border-t border-border py-6" data-testid="my-reviews-empty">
      <p class="text-[0.9375rem]">{m.store_acct_reviews_empty()}</p>
      <Button variant="outline" class="mt-4 rounded-full" href={storePath('/account/orders')}>{m.store_acct_reviews_to_orders()}</Button>
    </div>
  {:else}
    <ul class="divide-y divide-border border-t border-border" data-testid="my-reviews">
      {#each list.value as r (r.id)}
        <li class="flex gap-4 py-5" data-testid="my-review">
          <a href={storePath(`/order-online/${r.business.slug}`)} class="shrink-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-ring" tabindex="-1" aria-hidden="true">
            <PlaceTile name={r.business.name} logo={r.business.logo} />
          </a>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <a href={storePath(`/order-online/${r.business.slug}`)} class="font-medium underline-offset-4 hover:underline">{r.business.name}</a>
              <span class="text-[0.8125rem] text-muted-foreground">{formatDate(r.createdAt)}{#if r.editedAt} · {m.store_reviews_edited()}{/if}</span>
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <Stars rating={r.rating} />
              <span class="text-xs text-muted-foreground" data-testid="my-review-visibility">
                {r.visibility === 'public'
                  ? r.displayName
                    ? m.store_acct_reviews_public_as({ name: r.displayName })
                    : m.store_review_is_public()
                  : m.store_review_is_private({ business: r.business.name })}
              </span>
            </div>
            {#if r.text}<p class="mt-2 text-[0.9375rem] leading-6 break-words whitespace-pre-line">{r.text}</p>{/if}
            {#if r.held}<p class="mt-2 text-sm text-muted-foreground">{m.store_review_held_note({ business: r.business.name })}</p>{:else if r.hidden}<p class="mt-2 text-sm text-muted-foreground">{m.store_review_hidden_note({ business: r.business.name })}</p>{/if}
            {#if r.reply}
              <div class="mt-3 border-l-2 border-border pl-3">
                <p class="text-xs font-medium text-muted-foreground">{m.store_reviews_reply_from({ business: r.business.name })}</p>
                <p class="mt-1 text-sm leading-6 break-words whitespace-pre-line">{r.reply}</p>
              </div>
            {/if}
            {#if r.visit === 'booking'}
              <!-- CX12: a review of an online table booking (no order behind it). -->
              <p class="mt-2 text-[0.8125rem] text-muted-foreground" data-testid="my-review-booking">{m.store_acct_reviews_booking()}</p>
            {:else if r.orderNumber}
              <p class="mt-2 text-[0.8125rem] text-muted-foreground">{m.store_acct_reviews_order({ number: r.orderNumber })}</p>
            {/if}
            {#if r.canEdit}
              <div class="mt-3 flex flex-wrap gap-2">
                <Button variant="outline" class="rounded-full" onclick={() => edit(r)} data-testid="my-review-edit">{m.store_review_edit()}</Button>
                <Button
                  variant="destructive-ghost"
                  class="rounded-full"
                  onclick={() => {
                    removing = r;
                    actionError = null;
                    deleteOpen = true;
                  }}
                  data-testid="my-review-delete">{m.store_review_delete()}</Button
                >
              </div>
            {:else}
              <p class="mt-2 text-[0.8125rem] text-muted-foreground">{m.store_acct_reviews_locked()}</p>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if editing}
  <ReviewSheet
    bind:open={sheetOpen}
    business={editing.business.name}
    {start}
    editing
    steps="visit"
    noticeHref={storePath(`/privacy/${editing.business.slug}#reviews`)}
    onSubmit={save}
    {errorOf}
  />
{/if}

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.store_review_delete_title()}
  description={m.store_review_delete_body()}
  confirmLabel={m.store_review_delete()}
  cancelLabel={m.store_review_keep()}
  tone="destructive"
  busy={deleting}
  onConfirm={remove}
>
  {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
</ConfirmDialog>
