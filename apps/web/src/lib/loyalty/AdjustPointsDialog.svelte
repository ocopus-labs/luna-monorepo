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
    if (!Number.isInteger(n) || n < 1) return 'Enter a whole number of points, 1 or more.';
    if (n > 1_000_000) return 'Up to 10,00,000 points at a time.';
    return null;
  });
  const reasonError = $derived(
    touched && !reason.trim() ? 'Say why, so the history explains it.' : null,
  );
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
      toast.success(`${formatPoints(signed, { signed: true })} for ${customerName}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LOYALTY_ADJUST_NEGATIVE') {
        pointsError = `That would take the balance below zero. ${customerName} has ${formatPoints(balance)}.`;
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
        <Dialog.Title>Adjust points</Dialog.Title>
        <Dialog.Description>
          {customerName} · {formatPoints(balance)} now. Lifetime points and the tier don’t change.
        </Dialog.Description>
      </Dialog.Header>

      <Field.Root>
        <Field.Label>Change</Field.Label>
        <SegmentedControl
          bind:value={() => direction, (v) => (direction = v === 'remove' ? 'remove' : 'add')}
          options={[
            { value: 'add', label: '+ Add points' },
            { value: 'remove', label: '− Remove points' },
          ]}
          block
        />
      </Field.Root>

      <Field.Root invalid={!!(amountError || pointsError)} required>
        <Field.Label>Points</Field.Label>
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
        <Field.Label>Reason</Field.Label>
        <Textarea bind:value={reason} rows={2} maxlength={200} placeholder="Goodwill: long wait" />
        <Field.Description>Shown in the history.</Field.Description>
        <Field.Error message={reasonError ?? undefined} />
      </Field.Root>

      {#if signed !== null}
        <p class="text-sm text-muted-foreground tabular-nums" role="status">
          This records <span class="font-medium text-foreground"
            >{formatPoints(signed, { signed: true })}</span
          > as an adjustment.
        </p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Adjust points'}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
