<script lang="ts">
  import {
    previewTenantNotice,
    sendTenantNotice,
    toPresentedError,
    type PolicyClient,
    type SecurityIncidentDetail,
    type TenantNoticePreview,
    UserInputError,
  } from '@ocopus/client-core';
  import { Button, Field, Textarea, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { withStepUp } from '$lib/admin/step-up.svelte';

  /**
   * The owners' notice (runbook §6.3): Luna is the restaurants' processor,
   * so every owner of every affected business gets what they need for their
   * own notices. The admin writes what we did and what they can do; the
   * rest comes from the incident. Preview first; sending asks for a fresh
   * 2FA code and skips owners already told. A drill records but never sends.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    incident: SecurityIncidentDetail;
    onDone: (incident: SecurityIncidentDetail) => void;
  }

  let { open = $bindable(false), client, incident, onDone }: Props = $props();

  let measures = $state('');
  let recommendedSteps = $state('');
  let preview = $state<TenantNoticePreview | null>(null);
  let previewing = $state(false);
  let previewError = $state<string | null>(null);

  $effect(() => {
    if (open) preview = null;
  });

  const body = () => ({
    measures: measures.trim(),
    ...(recommendedSteps.trim() ? { recommendedSteps: recommendedSteps.trim() } : {}),
  });

  async function showPreview() {
    previewing = true;
    previewError = null;
    try {
      preview = await previewTenantNotice(client, incident.id, body());
    } catch (failure) {
      previewError = toPresentedError(failure).message;
    } finally {
      previewing = false;
    }
  }

  async function send() {
    if (measures.trim().length < 10)
      throw new UserInputError('Say what we have done (10 characters or more).');
    const r = await withStepUp(() => sendTenantNotice(client, incident.id, body()));
    onDone(r.incident);
    const parts = [
      r.sent && `${r.sent} sent`,
      r.suppressed && `${r.suppressed} recorded without sending`,
      r.skipped && `${r.skipped} already told`,
      r.noRecipient && `${r.noRecipient} with no reachable owner`,
      r.failed && `${r.failed} failed`,
    ].filter(Boolean);
    if (r.failed) toast.error('Some notices failed', { description: parts.join(', ') });
    else toast.success('Owners notified', { description: parts.join(', ') || 'Nothing to send' });
  }
</script>

<ConfirmDialog
  bind:open
  title="Notify the owners"
  description={incident.drill
    ? 'This is a drill: notices are recorded, nothing is emailed.'
    : `Emails every owner of the ${incident.affectedBusinesses.length} affected ${incident.affectedBusinesses.length === 1 ? 'business' : 'businesses'}. Each send is logged.`}
  confirmLabel={incident.drill ? 'Record drill notices' : 'Send notices'}
  busyLabel="Sending…"
  onConfirm={send}
>
  <div class="flex flex-col gap-5">
    <Field.Root required>
      <Field.Label>What we have done</Field.Label>
      <Textarea
        bind:value={measures}
        oninput={() => (preview = null)}
        rows={3}
        maxlength={2000}
        placeholder="e.g. Closed the exposed bucket, rotated the database credentials, reviewed access logs."
      />
      <Field.Description>No names or contact details: this goes to every owner.</Field.Description>
    </Field.Root>
    <Field.Root>
      <Field.Label>What they and their guests can do</Field.Label>
      <Textarea
        bind:value={recommendedSteps}
        oninput={() => (preview = null)}
        rows={2}
        maxlength={2000}
        placeholder="e.g. Watch for messages asking guests for payment details."
      />
    </Field.Root>
    <div class="flex flex-col gap-3 border-t pt-4">
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm font-medium">Preview</span>
        <Button variant="outline" size="sm" loading={previewing} onclick={showPreview}
          >{preview ? 'Refresh preview' : 'Show preview'}</Button
        >
      </div>
      {#if previewError}<p role="alert" class="text-sm text-destructive">{previewError}</p>{/if}
      {#if preview}
        <p class="text-sm text-muted-foreground">
          {preview.recipients}
          {preview.recipients === 1 ? 'owner' : 'owners'} across {preview.businesses}
          {preview.businesses === 1 ? 'business' : 'businesses'}{preview.alreadySent
            ? ` · ${preview.alreadySent} already told (skipped)`
            : ''}
        </p>
        <div class="max-h-72 overflow-y-auto border-y py-3 text-sm leading-6">
          <p class="font-medium">{preview.subject}</p>
          <p class="whitespace-pre-line text-muted-foreground">{preview.text}</p>
        </div>
      {/if}
    </div>
  </div>
</ConfirmDialog>
