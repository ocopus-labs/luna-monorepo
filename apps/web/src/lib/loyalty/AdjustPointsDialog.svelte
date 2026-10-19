<script lang="ts">
  import {
    ApiError,
    adjustLoyaltyPoints,
    formatPoints,
    invalidateLoyalty,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Input,
    SegmentedControl,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  /**
   * Adjust points (customers-brief §5.2, §8; M+): add or remove points with a
   * reason. One attempt key per opening of the dialog, reused if the save is
   * retried, so a double tap or a lost response adjusts once. Lifetime points
   * (and so the tier) never move; the server refuses to go below zero.
   */
  interface Props {
    open: boolean;
    businessId: string;
    customerId: string;
    customerName: string;
    /** The server balance shown when the dialog opened. */
    balance: number;
    client: PolicyClient;
  }
  let {
    open = $bindable(false),
    businessId,
    customerId,
    customerName,
    balance,
    client,
  }: Props = $props();

  const queryClient = useQueryClient();

  let direction = $state<'add' | 'remove'>('add');
  let amount = $state('');
  let reason = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let pointsError = $state<string | null>(null);
  let error = $state<string | null>(null);
  let attemptKey = $state('');

  $effect(() => {
    if (open) {
      direction = 'add';
      amount = '';
      reason = '';
      touched = false;
      pointsError = null;
      error = null;
      attemptKey = crypto.randomUUID();
    }
  });

  const n = $derived(/^\d+$/.test(amount.trim()) ? Number(amount.trim()) : NaN);
  const amountError = $derived.by(() => {
    if (!touched) return null;
    if (!Number.isInteger(n) || n < 1) return m.loyalty_adj_err_whole();
    if (n > 1_000_000) return m.loyalty_adj_err_max();
    return null;
  });
  const reasonError = $derived(touched && !reason.trim() ? m.loyalty_adj_err_reason() : null);
  const signed = $derived(Number.isInteger(n) && n > 0 ? (direction === 'add' ? n : -n) : null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    pointsError = null;
    if (amountError || reasonError || signed === null || busy) return;
    busy = true;
    error = null;
    try {
      await adjustLoyaltyPoints(client, businessId, customerId, {
        points: signed,
        reason: reason.trim(),
        idempotencyKey: attemptKey,
      });
      await invalidateLoyalty(queryClient, businessId, customerId);
      open = false;
      toast.success(
        m.loyalty_adj_toast({ points: formatPoints(signed, { signed: true }), name: customerName }),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LOYALTY_ADJUST_NEGATIVE') {
        pointsError = m.loyalty_adj_negative({ name: customerName, points: formatPoints(balance) });
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.loyalty_adjust_points()}</Dialog.Title>
        <Dialog.Description>
          {m.loyalty_adj_desc({ name: customerName, points: formatPoints(balance) })}
        </Dialog.Description>
      </Dialog.Header>

      <Field.Root>
        <Field.Label>{m.loyalty_adj_change()}</Field.Label>
        <SegmentedControl
          bind:value={() => direction, (v) => (direction = v === 'remove' ? 'remove' : 'add')}
          options={[
            { value: 'add', label: m.loyalty_adj_add() },
            { value: 'remove', label: m.loyalty_adj_remove() },
          ]}
          block
        />
      </Field.Root>

      <Field.Root invalid={!!(amountError || pointsError)} required>
        <Field.Label>{m.loyalty_points()}</Field.Label>
        <Input
          bind:value={amount}
          inputmode="numeric"
          autocomplete="off"
          placeholder="500"
          oninput={() => (pointsError = null)}
        />
        <Field.Error message={amountError ?? pointsError ?? undefined} />
      </Field.Root>

      <Field.Root invalid={!!reasonError} required>
        <Field.Label>{m.common_reason()}</Field.Label>
        <Textarea
          bind:value={reason}
          rows={2}
          maxlength={200}
          placeholder={m.loyalty_adj_reason_placeholder()}
        />
        <Field.Description>{m.loyalty_adj_reason_hint()}</Field.Description>
        <Field.Error message={reasonError ?? undefined} />
      </Field.Root>

      {#if signed !== null}
        <p class="text-sm text-muted-foreground tabular-nums" role="status">
          <RichText text={m.loyalty_adj_records({ points: slot('points') })}
            >{#snippet part()}<span class="font-medium text-foreground"
                >{formatPoints(signed ?? 0, { signed: true })}</span
              >{/snippet}</RichText
          >
        </p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button type="submit" disabled={busy}
          >{busy ? m.common_saving() : m.loyalty_adjust_points()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
