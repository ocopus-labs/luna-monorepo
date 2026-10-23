<script lang="ts" module>
  import type { DeliveryFeedbackReason, ReviewVisibility, Thumbs } from '@ocopus/domain/browser';

  /** One dish on the order, with the guest's earlier thumbs (editing). */
  export interface SheetDish {
    readonly menuItemId: string;
    readonly name: string;
    readonly thumbs: Thumbs | null;
  }

  /** What the sheet sends; the caller posts it (tracker) or saves it (account). */
  export interface ReviewSheetValue {
    readonly rating: number;
    readonly text: string;
    readonly visibility: ReviewVisibility;
    readonly displayName: string;
    /** `thumbs: null` clears a thumb the guest had given before (CX10). */
    readonly dishes: readonly { readonly menuItemId: string; readonly thumbs: Thumbs | null }[];
    readonly delivery: { readonly thumbs: Thumbs; readonly reasons: readonly DeliveryFeedbackReason[] } | null;
  }

  export interface ReviewSheetStart {
    readonly rating: number;
    readonly text: string;
    readonly visibility: ReviewVisibility;
    readonly displayName: string;
  }
</script>

<script lang="ts">
  import {
    Alert,
    Button,
    Checkbox,
    Field,
    Icon,
    Input,
    RadioGroup,
    Sheet,
    StarRating,
    Textarea,
    ThumbsToggle,
  } from '@ocopus/ui';
  import { DELIVERY_FEEDBACK_REASONS, REVIEW_LIMITS } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { EXTERNAL_REL } from '../social';
  import { deliveryReasonLabel } from './words';

  /**
   * The post-order review sheet (consumer-pages-plan v2 §7.1, CX9): visit
   * stars and optional words → thumbs per dish (optional) → the delivery
   * (delivery orders only, private to the business) → who sees it (private
   * unless the guest picks public, with the name they choose) → thanks, and
   * the Google link the owner set, offered the same way after every rating.
   *
   * No gating: the steps, the words and the hand-off never depend on the
   * stars. No incentives, no "5 stars" nudges. Every step but the stars can
   * be skipped. The account's edit (`/account/reviews`) uses the first and
   * the sharing step only (`steps="visit"`).
   */
  interface Props {
    open: boolean;
    business: string;
    /** Rating, words and sharing to start from (a new review: the stars tapped on the page). */
    start: ReviewSheetStart;
    dishes?: readonly SheetDish[];
    /** Ask about the delivery (a delivery order). */
    deliveryAsked?: boolean;
    /** The guest already rated the delivery (its content is never sent back). */
    deliverySubmitted?: boolean;
    /** A saved review is being changed. */
    editing?: boolean;
    /** The account's edit: stars, words and sharing only. */
    steps?: 'all' | 'visit';
    /** Where the guest notice explains reviews (`/privacy/<slug>#reviews`). */
    noticeHref?: string | null;
    /** Sends the review; returns the owner's Google reviews link (the same for every rating). */
    onSubmit: (value: ReviewSheetValue) => Promise<{ googleReviewUrl: string | null }>;
    /** A friendly sentence for a failed send. */
    errorOf?: (err: unknown) => string;
    online?: boolean;
  }

  let {
    open = $bindable(false),
    business,
    start,
    dishes = [],
    deliveryAsked = false,
    deliverySubmitted = false,
    editing = false,
    steps = 'all',
    noticeHref = null,
    onSubmit,
    errorOf = () => m.store_review_send_failed(),
    online = true,
  }: Props = $props();

  type Step = 'visit' | 'dishes' | 'delivery' | 'share' | 'done';
  const flow = $derived<Step[]>([
    'visit',
    ...(steps === 'all' && dishes.length > 0 ? (['dishes'] as const) : []),
    ...(steps === 'all' && deliveryAsked ? (['delivery'] as const) : []),
    'share',
  ]);

  let step = $state<Step>('visit');
  let rating = $state(0);
  let text = $state('');
  let visibility = $state<ReviewVisibility>('private');
  let displayName = $state('');
  let thumbs = $state<Record<string, Thumbs | null>>({});
  let deliveryThumbs = $state<Thumbs | null>(null);
  let reasons = $state<DeliveryFeedbackReason[]>([]);
  let sending = $state(false);
  let error = $state<string | null>(null);
  let googleUrl = $state<string | null>(null);
  let closeRef = $state<HTMLElement | null>(null);
  // The thanks replaces the focused Send button: focus moves to Done.
  $effect(() => {
    if (step === 'done') closeRef?.focus();
  });

  // Each opening starts from the caller's values (the stars tapped, or the saved review).
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      step = 'visit';
      rating = start.rating;
      text = start.text;
      visibility = start.visibility;
      displayName = start.displayName;
      thumbs = Object.fromEntries(dishes.map((d) => [d.menuItemId, d.thumbs]));
      deliveryThumbs = null;
      reasons = [];
      error = null;
      googleUrl = null;
    }
    wasOpen = open;
  });

  const index = $derived(flow.indexOf(step));
  const isLast = $derived(index === flow.length - 1);

  function next() {
    error = null;
    if (step === 'visit' && rating < 1) return;
    if (isLast) void send();
    else step = flow[index + 1]!;
  }
  function back() {
    error = null;
    if (index > 0) step = flow[index - 1]!;
  }
  function toggleReason(r: DeliveryFeedbackReason, on: boolean) {
    reasons = on ? [...reasons.filter((x) => x !== r), r] : reasons.filter((x) => x !== r);
  }

  async function send() {
    if (rating < 1 || sending) return;
    sending = true;
    error = null;
    try {
      const r = await onSubmit({
        rating,
        text: text.trim(),
        visibility,
        displayName: visibility === 'public' ? displayName.trim() : '',
        // Rated dishes, plus any the guest had rated before and un-tapped now
        // (sent as null, so the edit clears it and "liked %" follows).
        dishes: dishes
          .map((d) => ({ menuItemId: d.menuItemId, thumbs: thumbs[d.menuItemId] ?? null, had: d.thumbs ?? null }))
          .filter((d) => d.thumbs !== null || d.had !== null)
          .map(({ menuItemId, thumbs: t }) => ({ menuItemId, thumbs: t })),
        delivery: deliveryAsked && deliveryThumbs ? { thumbs: deliveryThumbs, reasons: deliveryThumbs === 'down' ? reasons : [] } : null,
      });
      googleUrl = r.googleReviewUrl;
      step = 'done';
    } catch (err) {
      error = errorOf(err);
    } finally {
      sending = false;
    }
  }

  const visibilityOptions = $derived([
    {
      value: 'private',
      label: m.store_review_private({ business }),
      description: m.store_review_private_hint({ business }),
    },
    {
      value: 'public',
      label: m.store_review_public(),
      description: m.store_review_public_hint({ business }),
    },
  ]);

</script>

<Sheet.Root bind:open>
  <Sheet.Content
    side="bottom"
    class="rounded-t-[1.75rem] px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:inset-x-auto md:left-1/2 md:w-[min(30rem,calc(100%-3rem))] md:-translate-x-1/2"
    data-testid="review-sheet"
  >
    {#if step !== 'done' && flow.length > 1}
      <p class="text-xs font-medium text-muted-foreground tabular-nums" aria-live="polite" data-testid="review-step">
        {m.store_review_step({ n: index + 1, total: flow.length })}
      </p>
    {/if}

    {#if step === 'visit'}
      <Sheet.Header class="-mt-2 text-left">
        <Sheet.Title class="pr-10 text-xl font-semibold text-pretty">
          {editing ? m.store_review_edit_title() : m.store_review_title({ business })}
        </Sheet.Title>
        <Sheet.Description>{m.store_review_lead({ business })}</Sheet.Description>
      </Sheet.Header>
      <StarRating aria-label={m.store_review_stars_label()} bind:value={rating} class="-ml-1.5" />
      <Field.Root>
        <Field.Label>{m.store_review_text_label({ business })}</Field.Label>
        <Textarea
          bind:value={text}
          rows={3}
          maxlength={REVIEW_LIMITS.textMax}
          placeholder={m.store_review_text_placeholder()}
          class="text-base"
          data-testid="review-text"
        />
      </Field.Root>
    {:else if step === 'dishes'}
      <Sheet.Header class="-mt-2 text-left">
        <Sheet.Title class="pr-10 text-xl font-semibold">{m.store_review_dishes_title()}</Sheet.Title>
        <Sheet.Description>{m.store_review_dishes_lead()}</Sheet.Description>
      </Sheet.Header>
      <ul class="flex flex-col divide-y divide-border border-y border-border" data-testid="review-dishes">
        {#each dishes as d (d.menuItemId)}
          <li class="flex min-h-14 items-center justify-between gap-4 py-2">
            <span id="dish-{d.menuItemId}" class="min-w-0 text-[0.9375rem] font-medium break-words">{d.name}</span>
            <ThumbsToggle
              aria-labelledby="dish-{d.menuItemId}"
              value={thumbs[d.menuItemId] ?? null}
              onValueChange={(v) => (thumbs = { ...thumbs, [d.menuItemId]: v })}
            />
          </li>
        {/each}
      </ul>
    {:else if step === 'delivery'}
      <Sheet.Header class="-mt-2 text-left">
        <Sheet.Title class="pr-10 text-xl font-semibold">{m.store_review_delivery_title()}</Sheet.Title>
        <Sheet.Description class="flex items-start gap-2">
          <Icon name="lock" size={16} class="mt-0.5 shrink-0" />
          <span>{m.store_review_delivery_private({ business })}</span>
        </Sheet.Description>
      </Sheet.Header>
      {#if deliverySubmitted}
        <p class="text-sm text-muted-foreground">{m.store_review_delivery_done()}</p>
      {/if}
      <ThumbsToggle
        aria-label={m.store_review_delivery_title()}
        upLabel={m.store_review_delivery_good()}
        downLabel={m.store_review_delivery_bad()}
        bind:value={deliveryThumbs}
      />
      {#if deliveryThumbs === 'down'}
        <fieldset class="flex flex-col gap-1" data-testid="review-delivery-reasons">
          <legend class="mb-1 text-sm font-medium">{m.store_review_delivery_what()}</legend>
          {#each DELIVERY_FEEDBACK_REASONS as r (r)}
            <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
              <Checkbox checked={reasons.includes(r)} onCheckedChange={(v) => toggleReason(r, v === true)} data-reason={r} />
              <Field.Label class="font-normal">{deliveryReasonLabel(r)}</Field.Label>
            </Field.Root>
          {/each}
        </fieldset>
      {/if}
    {:else if step === 'share'}
      <Sheet.Header class="-mt-2 text-left">
        <Sheet.Title class="pr-10 text-xl font-semibold">{m.store_review_share_title()}</Sheet.Title>
      </Sheet.Header>
      <RadioGroup
        variant="card"
        columns={1}
        aria-label={m.store_review_share_title()}
        options={visibilityOptions}
        value={visibility}
        onValueChange={(v) => (visibility = v === 'public' ? 'public' : 'private')}
      />
      {#if visibility === 'public'}
        <Field.Root>
          <Field.Label>{m.store_review_name_label()}</Field.Label>
          <Input
            bind:value={displayName}
            maxlength={REVIEW_LIMITS.displayNameMax}
            autocomplete="nickname"
            class="h-12 text-base"
            data-testid="review-name"
          />
          <Field.Description>{m.store_review_name_hint()}</Field.Description>
        </Field.Root>
        <p class="text-sm text-muted-foreground" data-testid="review-contact-hint">
          {m.store_review_public_contact_hint()}
        </p>
      {/if}
      {#if noticeHref}
        <p class="text-sm text-muted-foreground">
          <a href={noticeHref} class="underline underline-offset-2 hover:text-foreground" target="_blank" rel={EXTERNAL_REL}
            >{m.store_review_notice({ business })}<span class="sr-only"> {m.store_link_new_tab()}</span></a
          >
        </p>
      {/if}
    {:else}
      <!-- Thanks, then the owner's Google link: the same words after any rating. -->
      <div class="flex flex-col items-start gap-3 py-2" data-testid="review-done" role="status">
        <span class="flex size-12 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground">
          <Icon name="check" size={24} />
        </span>
        <Sheet.Title class="text-xl font-semibold">{m.store_review_thanks_title()}</Sheet.Title>
        <Sheet.Description>{m.store_review_thanks_body({ business })}</Sheet.Description>
      </div>
      {#if googleUrl}
        <div class="flex flex-col gap-2 border-t border-border pt-4" data-testid="review-google">
          <p class="text-sm text-muted-foreground">{m.store_review_google_lead({ business })}</p>
          <Button variant="outline" size="touch" class="w-full gap-2 rounded-full" href={googleUrl} target="_blank" rel={EXTERNAL_REL}>
            {m.store_review_google({ business })}
            <Icon name="arrow-up-right" size={16} />
            <span class="sr-only">{m.store_link_new_tab()}</span>
          </Button>
        </div>
      {/if}
      <Button bind:ref={closeRef} size="touch" class="w-full rounded-full" onclick={() => (open = false)} data-testid="review-close">
        {m.store_review_close()}
      </Button>
    {/if}

    {#if step !== 'done'}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <div class="mt-1 flex items-center gap-3">
        {#if index > 0}
          <Button variant="ghost" size="touch" class="rounded-full" onclick={back}>{m.store_review_back()}</Button>
        {/if}
        <Button
          size="touch"
          class="ml-auto min-w-36 rounded-full"
          loading={sending}
          disabled={rating < 1 || (isLast && !online)}
          onclick={next}
          data-testid="review-next"
        >
          {#if isLast}
            {editing ? m.store_review_save() : m.store_review_send()}
          {:else if (step === 'dishes' && !Object.values(thumbs).some(Boolean)) || (step === 'delivery' && !deliveryThumbs)}
            {m.store_review_skip()}
          {:else}
            {m.store_review_next()}
          {/if}
        </Button>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>
