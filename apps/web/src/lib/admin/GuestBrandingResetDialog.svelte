<script lang="ts">
  import { resetAdminStorefront, type PolicyClient } from '@ocopus/client-core';
  import {
    STOREFRONT_TAKEDOWN_REASONS,
    type StorefrontTakedownReason,
  } from '@ocopus/domain/browser';
  import { Field, Select, Textarea, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';

  /**
   * "Reset guest page branding" (GC4, guest-customization-plan §8): the
   * takedown for a complaint about what a business publishes on its QR and
   * online pages. Clears the cover, announcement, about text, links and the
   * featured row title; the theme and the menu stay. A reason code goes on
   * the platform audit; "Other" needs a note. Admin is English-only.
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

  $effect(() => {
    if (!open) {
      reasonCode = '';
      note = '';
    }
  });

  async function reset() {
    if (!reasonCode) throw new Error('Choose a reason.');
    const trimmed = note.trim();
    if (reasonCode === 'other' && trimmed.length < 3) {
      throw new Error('Add a note of at least 3 characters.');
    }
    const result = await resetAdminStorefront(client, business.id, {
      reasonCode,
      ...(trimmed ? { note: trimmed } : {}),
    });
    await onDone?.();
    toast.success(
      result.clearedKeys.length > 0
        ? 'Guest page branding reset'
        : 'Nothing to reset: the guest pages had no branding',
    );
  }
</script>

<ConfirmDialog
  bind:open
  title="Reset guest page branding for {business.name}?"
  description="Removes the cover photo, announcement, about text, social and extra links, and the featured row title from its QR and online pages at once. The colours, fonts, menu and orders are not changed. The owner sees the reset in their activity and can set it up again."
  confirmLabel="Reset branding"
  busyLabel="Resetting…"
  tone="destructive"
  onConfirm={reset}
>
  <div class="flex flex-col gap-4">
    <Field.Root required>
      <Field.Label>Reason</Field.Label>
      <Select
        {options}
        value={reasonCode}
        placeholder="Choose a reason"
        onValueChange={(v) => (reasonCode = v as StorefrontTakedownReason)}
      />
    </Field.Root>
    <Field.Root required={reasonCode === 'other'}>
      <Field.Label>Note</Field.Label>
      <Textarea bind:value={note} rows={2} maxlength={500} />
      <Field.Description>A ticket or complaint reference. Goes on the audit log.</Field.Description>
    </Field.Root>
  </div>
</ConfirmDialog>
