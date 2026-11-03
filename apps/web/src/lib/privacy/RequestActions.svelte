<script lang="ts">
  import {
    toPresentedError,
    type PrivacyRequestDetail,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import { DSR_RESOLUTIONS, type DsrResolution } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Select, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { resolutionLabel } from './labels';

  /**
   * The actions that move an open privacy request (compliance PR-4): start,
   * close with a resolution, and for Luna's admin assign and the regime. The
   * ledger never holds free text, so closing takes a reason code. The page
   * puts it in a `Section` under the request's `FactList`; it renders
   * nothing once the request is closed or the person can't edit.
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

{#if open && canEdit}
  <div class="flex flex-col gap-4">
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
    <div class="flex flex-wrap items-center gap-2">
      <Select
        class="w-72"
        aria-label={m.privacy_panel_outcome()}
        options={resolutionOptions}
        value={resolution}
        onValueChange={(v) => (resolution = v as DsrResolution)}
      />
      <Button disabled={!!busy} onclick={() => (confirmClose = true)}
        >{m.privacy_panel_close()}</Button
      >
    </div>
    {#if request.status === 'open' || (admin && !request.handledBy) || (admin && request.receivedAt)}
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
    {/if}
    <FormAlert message={error} />
  </div>
{/if}

<ConfirmDialog
  bind:open={confirmClose}
  title={m.privacy_panel_close_title()}
  description={m.privacy_panel_close_desc({ outcome: resolutionLabel(resolution) })}
  confirmLabel={m.privacy_panel_close()}
  busyLabel={m.privacy_panel_closing()}
  onConfirm={closeRequest}
/>
