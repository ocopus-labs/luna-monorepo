<script lang="ts">
  import {
    formatDayKey,
    removeReviewReply,
    replyToReview,
    toPresentedError,
    type PolicyClient,
    type VisitFeedbackRow,
  } from '@ocopus/client-core';
  import { REVIEW_LIMITS } from '@ocopus/domain/browser';
  import { Badge, Button, ConfirmDialog, Field, Icon, Textarea, cn, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import { hideReasonLabel } from './labels';
  import ReviewStars from './ReviewStars.svelte';

  /**
   * One visit review on the staff Reviews page: stars, who can see it, the
   * guest's words, the order, and the owner's side: a reply written in place
   * (public under a public review, otherwise only in the guest's account)
   * and hide with a listed reason / show again.
   */
  interface Props {
    row: VisitFeedbackRow;
    client: PolicyClient;
    businessId: string;
    tenant: string;
    when: (iso: string) => string;
    onChanged: () => void;
    onHide: (row: VisitFeedbackRow) => void;
    onUnhide: (row: VisitFeedbackRow) => void;
    unhiding?: boolean;
  }

  let {
    row,
    client,
    businessId,
    tenant,
    when,
    onChanged,
    onHide,
    onUnhide,
    unhiding = false,
  }: Props = $props();

  let editing = $state(false);
  let draft = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let removeOpen = $state(false);
  let removing = $state(false);

  const hidden = $derived(!!row.hiddenAt);
  const isPublic = $derived(row.visibility === 'public');

  function startReply() {
    draft = row.reply ?? '';
    error = null;
    editing = true;
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) {
      error = m.reviews_reply_empty();
      return;
    }
    saving = true;
    error = null;
    try {
      await replyToReview(client, businessId, row.id, text);
      editing = false;
      toast.success(m.reviews_reply_saved());
      onChanged();
    } catch (err) {
      error = toPresentedError(err).message;
    } finally {
      saving = false;
    }
  }

  async function remove() {
    removing = true;
    try {
      await removeReviewReply(client, businessId, row.id);
      removeOpen = false;
      toast.success(m.reviews_reply_removed());
      onChanged();
    } catch (err) {
      toast.error(toPresentedError(err).message);
    } finally {
      removing = false;
    }
  }
</script>

<li
  class={cn('flex flex-col gap-2 py-4', hidden && 'text-muted-foreground')}
  data-review-row
  data-review-id={row.id}
>
  <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
    <span class="flex flex-wrap items-center gap-2">
      <ReviewStars rating={row.rating} />
      <Badge tone={isPublic ? 'info' : 'neutral'}>
        <Icon name={isPublic ? 'eye' : 'lock'} size={16} />
        {isPublic ? m.reviews_badge_public() : m.reviews_badge_private()}
      </Badge>
      {#if isPublic && row.displayName}
        <span class="text-[0.8125rem] text-muted-foreground"
          >{m.reviews_by_guest({ name: row.displayName })}</span
        >
      {/if}
    </span>
    <span class="text-[0.8125rem] text-muted-foreground">
      {when(row.submittedAt)}{#if row.editedAt}<span> · {m.reviews_edited()}</span>{/if}
    </span>
  </div>

  {#if hidden && row.hiddenReason}
    <p class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-muted-foreground">
      <Icon name="eye-off" size={16} />
      {m.reviews_hidden_line({ reason: hideReasonLabel(row.hiddenReason) })}
    </p>
  {/if}

  {#if row.comment}
    <p
      class={cn(
        'text-[0.9375rem] break-words whitespace-pre-line',
        hidden ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      {row.comment}
    </p>
  {/if}

  <!-- A review of an online booking (CX11) has no order: CX12 names the booking, linking to Reservations. -->
  {#if row.booking}
    <a
      href="{tenant}/tables/reservations?date={row.booking.date}"
      class="inline-flex min-h-11 items-center self-start text-[0.8125rem] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      data-testid="review-booking-ref"
    >
      {m.reviews_booking({
        day: formatDayKey(row.booking.date),
        time: row.booking.time,
        count: row.booking.partySize,
      })}
    </a>
  {:else if row.orderId && row.orderNumber && row.orderType}
    <a
      href="{tenant}/orders/{row.orderId}"
      class="inline-flex min-h-11 items-center self-start text-[0.8125rem] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
    >
      {row.tableNumber
        ? m.reviews_order_table({
            number: row.dailyNumber != null ? `#${row.dailyNumber}` : row.orderNumber,
            type: orderTypeLabel(row.orderType),
            table: row.tableNumber,
          })
        : m.reviews_order({
            number: row.dailyNumber != null ? `#${row.dailyNumber}` : row.orderNumber,
            type: orderTypeLabel(row.orderType),
          })}
    </a>
  {/if}

  {#if editing}
    <form class="mt-1 flex max-w-xl flex-col gap-3" novalidate onsubmit={save}>
      <Field.Root invalid={!!error}>
        <Field.Label>{m.reviews_reply_label()}</Field.Label>
        <Textarea
          bind:value={draft}
          rows={3}
          maxlength={REVIEW_LIMITS.replyMax}
          data-testid="reply-textarea"
        />
        <Field.Description>
          {isPublic ? m.reviews_reply_public_hint() : m.reviews_reply_private_hint()}
        </Field.Description>
        <Field.Error message={error} />
      </Field.Root>
      <div class="flex flex-wrap gap-2">
        <Button type="submit" size="sm" class="min-h-10" loading={saving} data-testid="reply-save"
          >{m.reviews_reply_save()}</Button
        >
        <Button variant="ghost" size="sm" class="min-h-10" onclick={() => (editing = false)}
          >{m.common_cancel()}</Button
        >
      </div>
    </form>
  {:else if row.reply}
    <div
      class="mt-1 flex max-w-xl flex-col gap-1 border-l-2 border-border pl-3"
      data-testid="review-reply-text"
    >
      <p class="text-[0.8125rem] font-medium text-foreground">{m.reviews_reply_label()}</p>
      <p class="text-[0.9375rem] break-words whitespace-pre-line text-foreground">{row.reply}</p>
      {#if row.repliedAt}<p class="text-[0.8125rem] text-muted-foreground">
          {when(row.repliedAt)}
        </p>{/if}
    </div>
  {/if}

  {#if !editing}
    <div class="-ml-2 flex flex-wrap items-center gap-1">
      {#if row.reply}
        <Button
          variant="ghost"
          size="sm"
          class="min-h-10"
          onclick={startReply}
          data-testid="review-reply-{row.id}"
        >
          <Icon name="chat" size={16} />{m.reviews_reply_edit()}
        </Button>
        <Button
          variant="destructive-ghost"
          size="sm"
          class="min-h-10"
          onclick={() => (removeOpen = true)}
          data-testid="review-reply-remove-{row.id}"
        >
          {m.reviews_reply_remove()}
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="sm"
          class="min-h-10"
          onclick={startReply}
          data-testid="review-reply-{row.id}"
        >
          <Icon name="chat" size={16} />{m.reviews_reply()}
        </Button>
      {/if}
      {#if hidden}
        <Button
          variant="ghost"
          size="sm"
          class="min-h-10"
          loading={unhiding}
          onclick={() => onUnhide(row)}
          data-testid="review-unhide-{row.id}"
        >
          <Icon name="eye" size={16} />{m.reviews_unhide()}
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="sm"
          class="min-h-10"
          onclick={() => onHide(row)}
          data-testid="review-hide-{row.id}"
        >
          <Icon name="eye-off" size={16} />{m.reviews_hide()}
        </Button>
      {/if}
    </div>
  {/if}
</li>

<ConfirmDialog
  bind:open={removeOpen}
  title={m.reviews_reply_remove_title()}
  description={m.reviews_reply_remove_body()}
  confirmLabel={m.reviews_reply_remove()}
  tone="destructive"
  busy={removing}
  onConfirm={remove}
/>
