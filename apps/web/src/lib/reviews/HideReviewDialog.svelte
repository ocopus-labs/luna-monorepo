<script lang="ts">
  import { REVIEW_HIDE_REASONS, type ReviewHideReason } from '@ocopus/domain/browser';
  import { Button, Dialog, Field, Icon, RadioGroup } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { hideReasonLabel } from './labels';

  /**
   * Hide a review with one of the listed reasons (CX8 rules: no pre-approval,
   * audited, a platform admin can restore). A low rating is never a reason,
   * and the dialog says so: the answer to a bad review is a reply.
   */
  interface Props {
    open: boolean;
    busy?: boolean;
    error?: string | null;
    onConfirm: (reason: ReviewHideReason) => void;
  }

  let { open = $bindable(), busy = false, error = null, onConfirm }: Props = $props();

  let reason = $state<ReviewHideReason | ''>('');
  // A fresh choice every time the dialog opens.
  $effect(() => {
    if (open) reason = '';
  });

  const options = $derived(
    REVIEW_HIDE_REASONS.map((r) => ({ value: r, label: hideReasonLabel(r) })),
  );

  function confirm(e: SubmitEvent) {
    e.preventDefault();
    if (reason) onConfirm(reason);
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{m.reviews_hide_title()}</Dialog.Title>
      <Dialog.Description>{m.reviews_hide_body()}</Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col gap-5" novalidate onsubmit={confirm}>
      <Field.Root required>
        <Field.Label>{m.common_reason()}</Field.Label>
        <RadioGroup
          {options}
          value={reason}
          onValueChange={(v) => (reason = v as ReviewHideReason)}
          name="hide-reason"
        />
      </Field.Root>
      <p class="flex items-start gap-2 text-sm text-muted-foreground">
        <Icon name="info" size={16} class="mt-0.5 shrink-0" />
        <span>{m.reviews_hide_low_rating_note()}</span>
      </p>
      {#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button
          type="submit"
          variant="destructive"
          disabled={!reason}
          loading={busy}
          data-testid="hide-confirm">{m.reviews_hide_confirm()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
