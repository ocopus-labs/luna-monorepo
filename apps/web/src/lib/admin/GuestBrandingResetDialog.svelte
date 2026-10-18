<script lang="ts">
  import { resetAdminStorefront, toPresentedError, type PolicyClient } from '@ocopus/client-core';
  import {
    STOREFRONT_TAKEDOWN_REASONS,
    type StorefrontTakedownReason,
  } from '@ocopus/domain/browser';
  import { Button, Dialog, Field, Select, Textarea, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';

  /**
   * "Reset guest page branding" (GC4, guest-customization-plan §8): the
   * takedown for a complaint about what a business publishes on its QR and
   * online pages. Clears the cover, announcement, about text, links and the
   * featured row title; the theme and the menu stay. A reason code goes on
   * the platform audit; "Other" needs a note. Cancel is focused first (a
   * hard-to-undo action). Admin is English-only.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    business: { id: string; name: string };
    onDone?: () => Promise<void> | void;
  }

  let { open = $bindable(false), client, business, onDone }: Props = $props();

  const LABELS: Record<StorefrontTakedownReason, string> = {
    complaint: 'Complaint from a guest or rights holder',
    phishing_or_malware: 'Phishing or malware link',
    impersonation: 'Impersonates another business',
    offensive_content: 'Offensive or illegal content',
    legal_order: 'Legal or government order',
    other: 'Other',
  };
  const options = STOREFRONT_TAKEDOWN_REASONS.map((value) => ({ value, label: LABELS[value] }));

  let reasonCode = $state<StorefrontTakedownReason | ''>('');
  let note = $state('');
  let reasonError = $state<string | null>(null);
  let noteError = $state<string | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let cancelRef = $state<HTMLElement | null>(null);

  function onOpenChange(next: boolean) {
    if (next) return;
    reasonCode = '';
    note = '';
    reasonError = noteError = error = null;
  }

  async function reset() {
    const trimmed = note.trim();
    reasonError = reasonCode ? null : 'Choose a reason.';
    // The API checks any note given (3 to 500 characters) and needs one for "Other".
    noteError =
      (reasonCode === 'other' || trimmed.length > 0) && trimmed.length < 3
        ? 'Add a note of at least 3 characters.'
        : null;
    if (!reasonCode || reasonError || noteError) return;
    busy = true;
    error = null;
    try {
      const result = await resetAdminStorefront(client, business.id, {
        reasonCode,
        ...(trimmed ? { note: trimmed } : {}),
      });
      open = false;
      onOpenChange(false);
      await onDone?.();
      toast.success(
        result.clearedKeys.length > 0
          ? 'Guest page branding reset'
          : 'Nothing to reset: the guest pages had no branding',
      );
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open {onOpenChange}>
  <Dialog.Content
    class="max-w-lg"
    onOpenAutoFocus={(event: Event) => {
      event.preventDefault();
      cancelRef?.focus();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>Reset guest page branding for {business.name}?</Dialog.Title>
      <Dialog.Description>
        Removes the cover photo, announcement, about text, social and extra links, and the featured
        row title from its QR and online pages at once. Colours, fonts, the menu and orders are not
        changed. The owner sees the reset in their activity and can set it up again.
      </Dialog.Description>
    </Dialog.Header>
    <div class="flex flex-col gap-4">
      <Field.Root required>
        <Field.Label>Reason</Field.Label>
        <Select
          {options}
          value={reasonCode}
          placeholder="Choose a reason"
          onValueChange={(v) => {
            reasonCode = v as StorefrontTakedownReason;
            reasonError = null;
          }}
        />
        <Field.Error message={reasonError} />
      </Field.Root>
      <Field.Root required={reasonCode === 'other'}>
        <Field.Label>Note</Field.Label>
        <Textarea bind:value={note} rows={2} maxlength={500} oninput={() => (noteError = null)} />
        <Field.Description
          >A ticket or complaint reference. Goes on the audit log.</Field.Description
        >
        <Field.Error message={noteError} />
      </Field.Root>
    </div>
    <FormAlert message={error} />
    <Dialog.Footer>
      <Button
        bind:ref={cancelRef}
        variant="outline"
        onclick={() => {
          // Bits calls onOpenChange only when the dialog closes itself.
          open = false;
          onOpenChange(false);
        }}>Cancel</Button
      >
      <Button variant="destructive" loading={busy} onclick={reset}>Reset branding</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
