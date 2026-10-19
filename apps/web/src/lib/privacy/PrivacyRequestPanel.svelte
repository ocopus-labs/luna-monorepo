<script lang="ts">
  import {
    formatDate,
    formatDateTime,
    toPresentedError,
    type PrivacyRequestDetail,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import { DSR_RESOLUTIONS, type DsrResolution } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Field, Select, StatusBadge, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { clockTone, requestStatusTone } from './request-view';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import {
    channelLabel,
    daysRemainingLabel,
    kindLabel,
    regimeLabel,
    resolutionLabel,
    statusLabel,
    subjectKindLabel,
  } from './labels';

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

  const resolutionOptions = $derived(
    DSR_RESOLUTIONS.filter((r) => admin || r !== 'passed_to_restaurant').map((r) => ({
      value: r,
      label: resolutionLabel(r),
    })),
  );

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
    toast.success(m.privacy_panel_toast_closed());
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
    <dt class="text-muted-foreground">{m.privacy_panel_reference()}</dt>
    <dd class="font-mono">{request.reference}</dd>
    <dt class="text-muted-foreground">{m.privacy_panel_asks_for()}</dt>
    <dd>{kindLabel(request.kind)}</dd>
    <dt class="text-muted-foreground">{m.privacy_panel_who()}</dt>
    <dd>
      {subjectKindLabel(request.subjectKind)}
      {#if request.subjectId}<span class="font-mono text-xs break-all text-muted-foreground">
          · {request.subjectId}</span
        >{/if}
    </dd>
    {#if admin && request.businessName}
      <dt class="text-muted-foreground">{m.privacy_head_business()}</dt>
      <dd>{request.businessName}</dd>
    {/if}
    <dt class="text-muted-foreground">{m.privacy_panel_came_in_by()}</dt>
    <dd>{channelLabel(request.channel)}</dd>
    <dt class="text-muted-foreground">{m.privacy_head_received()}</dt>
    <dd class="tabular-nums">
      {request.receivedAt ? formatDateTime(request.receivedAt) : m.privacy_panel_waiting_check()}
    </dd>
    <dt class="text-muted-foreground">{m.privacy_panel_law()}</dt>
    <dd>{regimeLabel(request.regime)}</dd>
    <dt class="text-muted-foreground">{m.privacy_panel_due()}</dt>
    <dd class="flex flex-wrap items-center gap-2">
      <span class="tabular-nums">{request.dueAt ? formatDate(request.dueAt) : '—'}</span>
      {#if request.clock.state !== 'not_started'}
        <StatusBadge
          tone={clockTone(request.clock.state)}
          label={request.clock.state === 'closed'
            ? m.privacy_clock_closed()
            : daysRemainingLabel(request.clock.daysRemaining)}
        />
      {/if}
    </dd>
    <dt class="text-muted-foreground">{m.privacy_head_status()}</dt>
    <dd class="flex flex-wrap items-center gap-2">
      <StatusBadge tone={requestStatusTone(request.status)} label={statusLabel(request.status)} />
      {#if request.resolution}
        <span class="text-muted-foreground">{resolutionLabel(request.resolution)}</span>
      {/if}
    </dd>
    {#if request.auditRef}
      <dt class="text-muted-foreground">{m.privacy_panel_done_by()}</dt>
      <dd class="font-mono text-xs break-all text-muted-foreground">{request.auditRef}</dd>
    {/if}
  </dl>

  {#if request.contact}
    <section aria-labelledby="contact-h" class="flex flex-col gap-2 border-t pt-4">
      <h3 id="contact-h" class="text-sm font-semibold">{m.privacy_panel_what_they_wrote()}</h3>
      <p class="text-xs text-muted-foreground">
        {request.contact.verifiedAt
          ? m.privacy_panel_contact_note({ date: formatDateTime(request.contact.verifiedAt) })
          : m.privacy_panel_contact_note_unchecked()}
      </p>
      <dl
        class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]"
      >
        <dt class="text-muted-foreground">{m.privacy_panel_email()}</dt>
        <dd class="break-all">{request.contact.email ?? '—'}</dd>
        <dt class="text-muted-foreground">{m.common_name()}</dt>
        <dd>{request.contact.name ?? '—'}</dd>
        {#if request.contact.restaurantHint}
          <dt class="text-muted-foreground">{m.privacy_panel_restaurant_named()}</dt>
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
      <h3 id="act-h" class="text-sm font-semibold">{m.privacy_panel_answer_it()}</h3>
      {#if customersHref && (request.kind === 'access' || request.kind === 'erasure' || request.kind === 'correction')}
        <p class="text-sm leading-6 text-muted-foreground">
          <RichText text={m.privacy_panel_find_guest({ customers: slot('customers') })}
            >{#snippet part()}<Button
                variant="link"
                size="sm"
                class="h-auto p-0 align-baseline font-medium text-foreground"
                href={customersHref}>{m.privacy_panel_customers_link()}</Button
              >{/snippet}</RichText
          >
        </p>
      {/if}
      <div class="flex flex-wrap gap-2">
        {#if request.status === 'open'}
          <Button
            variant="outline"
            loading={busy === 'start'}
            disabled={!!busy}
            onclick={() => run('start', { status: 'in_progress' }, m.privacy_panel_toast_started())}
            >{m.privacy_panel_start()}</Button
          >
        {/if}
        {#if admin && !request.handledBy}
          <Button
            variant="ghost"
            loading={busy === 'assign'}
            disabled={!!busy}
            onclick={() => run('assign', { assignToMe: true }, m.privacy_panel_toast_assigned())}
            >{m.privacy_panel_assign()}</Button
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
                m.privacy_panel_toast_regime(),
              )}
            >{request.regime === 'gdpr'
              ? m.privacy_panel_switch_dpdp()
              : m.privacy_panel_switch_gdpr()}</Button
          >
        {/if}
      </div>
      <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field.Root class="sm:w-80">
          <Field.Label>{m.privacy_panel_outcome()}</Field.Label>
          <Select
            options={resolutionOptions}
            value={resolution}
            onValueChange={(v) => (resolution = v as DsrResolution)}
          />
        </Field.Root>
        <div class="flex gap-2">
          <Button disabled={!!busy} onclick={() => (confirmClose = true)}
            >{m.privacy_panel_close()}</Button
          >
        </div>
      </div>
      <FormAlert message={error} />
    </section>
  {/if}
</div>

<ConfirmDialog
  bind:open={confirmClose}
  title={m.privacy_panel_close_title()}
  description={m.privacy_panel_close_desc({ outcome: resolutionLabel(resolution) })}
  confirmLabel={m.privacy_panel_close()}
  busyLabel={m.privacy_panel_closing()}
  onConfirm={closeRequest}
/>
