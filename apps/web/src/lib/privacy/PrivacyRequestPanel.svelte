<script lang="ts">
  import {
    daysRemainingLabel,
    formatDate,
    formatDateTime,
    toPresentedError,
    type PrivacyRequestDetail,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import {
    DSR_CHANNEL_LABELS,
    DSR_KIND_LABELS,
    DSR_REGIME_LABELS,
    DSR_RESOLUTIONS,
    DSR_RESOLUTION_LABELS,
    DSR_STATUS_LABELS,
    DSR_SUBJECT_KIND_LABELS,
    type DsrChannel,
    type DsrKind,
    type DsrRegime,
    type DsrResolution,
    type DsrStatus,
    type DsrSubjectKind,
  } from '@ocopus/domain/browser';
  import { Button, Field, Select, StatusBadge, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { clockTone, requestStatusTone } from './request-view';

  /**
   * One privacy request (compliance PR-4), for Luna's admin and a business's
   * owners alike: what was asked, by whom (the public form's details are
   * opened only here, and that is audited), the deadline, and the actions
   * that move it: start, close with a resolution, and (admin) the regime.
   * The ledger itself never holds free text, so closing takes a reason code.
   */
  interface Props {
    request: PrivacyRequestDetail;
    /** Luna's admin: regime switch and assign. A business sees its own actions only. */
    admin?: boolean;
    canEdit: boolean;
    onUpdate: (body: UpdatePrivacyRequestBody) => Promise<PrivacyRequestDetail>;
    /** Where the business answers: export or erase the guest's customer record. */
    customersHref?: string | null;
  }

  let { request, admin = false, canEdit, onUpdate, customersHref = null }: Props = $props();

  const open = $derived(request.status === 'open' || request.status === 'in_progress');
  let resolution = $state<DsrResolution>('fulfilled');
  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);

  const label = <T extends string>(map: Readonly<Record<T, string>>, v: string) =>
    map[v as T] ?? v.replace(/_/g, ' ');

  const resolutionOptions = DSR_RESOLUTIONS.filter(
    (r) => admin || r !== 'passed_to_restaurant',
  ).map((r) => ({ value: r, label: DSR_RESOLUTION_LABELS[r] }));

  let confirmClose = $state(false);
  const closeStatus = $derived(
    resolution === 'withdrawn'
      ? 'withdrawn'
      : resolution === 'identity_not_verified' || resolution === 'exempt'
        ? 'rejected'
        : 'completed',
  );
  /** For the confirm dialog: closing can't be undone here. */
  async function closeRequest() {
    await onUpdate({ status: closeStatus, resolution });
    toast.success('Request closed');
  }

  async function run(key: string, body: UpdatePrivacyRequestBody, done: string) {
    busy = key;
    error = null;
    try {
      await onUpdate(body);
      toast.success(done);
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = null;
    }
  }
</script>

<div class="flex flex-col gap-6">
  <dl
    class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]"
  >
    <dt class="text-muted-foreground">Reference</dt>
    <dd class="font-mono">{request.reference}</dd>
    <dt class="text-muted-foreground">Asks for</dt>
    <dd>{label<DsrKind>(DSR_KIND_LABELS, request.kind)}</dd>
    <dt class="text-muted-foreground">Who</dt>
    <dd>
      {label<DsrSubjectKind>(DSR_SUBJECT_KIND_LABELS, request.subjectKind)}
      {#if request.subjectId}<span class="font-mono text-xs break-all text-muted-foreground">
          · {request.subjectId}</span
        >{/if}
    </dd>
    {#if admin && request.businessName}
      <dt class="text-muted-foreground">Business</dt>
      <dd>{request.businessName}</dd>
    {/if}
    <dt class="text-muted-foreground">Came in by</dt>
    <dd>{label<DsrChannel>(DSR_CHANNEL_LABELS, request.channel)}</dd>
    <dt class="text-muted-foreground">Received</dt>
    <dd class="tabular-nums">
      {request.receivedAt ? formatDateTime(request.receivedAt) : 'Waiting for the email check'}
    </dd>
    <dt class="text-muted-foreground">Law</dt>
    <dd>{label<DsrRegime>(DSR_REGIME_LABELS, request.regime)}</dd>
    <dt class="text-muted-foreground">Due</dt>
    <dd class="flex flex-wrap items-center gap-2">
      <span class="tabular-nums">{request.dueAt ? formatDate(request.dueAt) : '—'}</span>
      {#if request.clock.state !== 'not_started'}
        <StatusBadge
          tone={clockTone(request.clock.state)}
          label={request.clock.state === 'closed'
            ? 'Closed'
            : daysRemainingLabel(request.clock.daysRemaining)}
        />
      {/if}
    </dd>
    <dt class="text-muted-foreground">Status</dt>
    <dd class="flex flex-wrap items-center gap-2">
      <StatusBadge
        tone={requestStatusTone(request.status)}
        label={label<DsrStatus>(DSR_STATUS_LABELS, request.status)}
      />
      {#if request.resolution}
        <span class="text-muted-foreground"
          >{label<DsrResolution>(DSR_RESOLUTION_LABELS, request.resolution)}</span
        >
      {/if}
    </dd>
    {#if request.auditRef}
      <dt class="text-muted-foreground">Done by</dt>
      <dd class="font-mono text-xs break-all text-muted-foreground">{request.auditRef}</dd>
    {/if}
  </dl>

  {#if request.contact}
    <section aria-labelledby="contact-h" class="flex flex-col gap-2 border-t pt-4">
      <h3 id="contact-h" class="text-sm font-semibold">What they wrote</h3>
      <p class="text-xs text-muted-foreground">
        From the request form, address checked {request.contact.verifiedAt
          ? formatDateTime(request.contact.verifiedAt)
          : 'not yet'}. Reply from your own email; opening this is recorded. Before you send anyone
        their data, check the address matches the guest’s record (or ask them to confirm their
        phone).
      </p>
      <dl
        class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]"
      >
        <dt class="text-muted-foreground">Email</dt>
        <dd class="break-all">{request.contact.email ?? '—'}</dd>
        <dt class="text-muted-foreground">Name</dt>
        <dd>{request.contact.name ?? '—'}</dd>
        {#if request.contact.restaurantHint}
          <dt class="text-muted-foreground">Restaurant named</dt>
          <dd>{request.contact.restaurantHint}</dd>
        {/if}
      </dl>
      {#if request.contact.message}
        <p class="text-sm leading-6 whitespace-pre-line">{request.contact.message}</p>
      {/if}
    </section>
  {/if}

  {#if open && canEdit}
    <section aria-labelledby="act-h" class="flex flex-col gap-4 border-t pt-4">
      <h3 id="act-h" class="text-sm font-semibold">Answer it</h3>
      {#if customersHref && (request.kind === 'access' || request.kind === 'erasure' || request.kind === 'correction')}
        <p class="text-sm leading-6 text-muted-foreground">
          Find the guest in <Button
            variant="link"
            size="sm"
            class="h-auto p-0 align-baseline font-medium text-foreground"
            href={customersHref}>Customers</Button
          >, then export their data or erase them. Invoices the law makes you keep stay, without
          their phone or email. Then close this request.
        </p>
      {/if}
      <div class="flex flex-wrap gap-2">
        {#if request.status === 'open'}
          <Button
            variant="outline"
            loading={busy === 'start'}
            disabled={!!busy}
            onclick={() => run('start', { status: 'in_progress' }, 'Marked in progress')}
            >Start working on it</Button
          >
        {/if}
        {#if admin && !request.handledBy}
          <Button
            variant="ghost"
            loading={busy === 'assign'}
            disabled={!!busy}
            onclick={() => run('assign', { assignToMe: true }, 'Assigned to you')}
            >Assign to me</Button
          >
        {/if}
        {#if admin && request.receivedAt}
          <Button
            variant="ghost"
            loading={busy === 'regime'}
            disabled={!!busy}
            onclick={() =>
              run(
                'regime',
                { regime: request.regime === 'gdpr' ? 'dpdp' : 'gdpr' },
                'Deadline recalculated',
              )}>Switch to {request.regime === 'gdpr' ? 'DPDP (90 days)' : 'GDPR (30 days)'}</Button
          >
        {/if}
      </div>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field.Root class="sm:w-80">
          <Field.Label>Outcome</Field.Label>
          <Select
            options={resolutionOptions}
            value={resolution}
            onValueChange={(v) => (resolution = v as DsrResolution)}
          />
        </Field.Root>
        <div class="flex gap-2">
          <Button disabled={!!busy} onclick={() => (confirmClose = true)}>Close request</Button>
        </div>
      </div>
      <FormAlert message={error} />
    </section>
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmClose}
  title="Close this request?"
  description={`Outcome: ${DSR_RESOLUTION_LABELS[resolution]}. It can’t be reopened here; reply to the person with what you did.`}
  confirmLabel="Close request"
  busyLabel="Closing…"
  onConfirm={closeRequest}
/>
