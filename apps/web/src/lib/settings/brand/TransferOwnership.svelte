<script lang="ts">
  import {
    cancelOutletTransfer,
    formatDateTime,
    startOutletTransfer,
    toPresentedError,
    type OutletBrand,
    type PolicyClient,
    type TransferStarted,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, CopyButton, Field, Input, toast } from '@ocopus/ui';

  /**
   * RX-35 (franchise-plan §2.2 step 6): the owner hands this outlet to
   * another account. The code is shown once; the new owner signs in with
   * the address named here and accepts it from their account
   * (`/dashboard/outlet-transfer`), choosing what HQ gets. Nothing moves
   * until they accept.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    timezone: string;
    pending: OutletBrand['pendingTransfer'];
    onChanged: () => void | Promise<void>;
  }
  let { client, businessId, timezone, pending, onChanged }: Props = $props();

  let email = $state('');
  let started = $state<TransferStarted | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  const acceptPath = '/dashboard/outlet-transfer';
  const validEmail = $derived(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()));

  async function start() {
    busy = true;
    error = null;
    try {
      started = await startOutletTransfer(client, businessId, email.trim());
      email = '';
      await onChanged();
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  async function cancel() {
    busy = true;
    error = null;
    try {
      await cancelOutletTransfer(client, businessId);
      started = null;
      toast.success(m.settings_brand_transfer_cancelled());
      await onChanged();
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-4">
  {#if started}
    <Alert tone="success" title={m.settings_brand_transfer_code_title()}>
      <div class="flex flex-col gap-3">
        <p>{m.settings_brand_transfer_code_body({ path: acceptPath })}</p>
        <div class="flex items-center gap-3">
          <span class="font-mono text-lg font-semibold tracking-wider" data-private
            >{started.code}</span
          >
          <CopyButton value={started.code} aria-label={m.common_copy()} />
        </div>
        <p class="text-muted-foreground">
          {m.settings_brand_transfer_expires({
            when: formatDateTime(started.expiresAt, { timeZone: timezone }),
          })}
        </p>
      </div>
    </Alert>
  {/if}

  {#if pending}
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p class="text-sm leading-6 text-foreground">
        {m.settings_brand_transfer_pending({
          email: pending.email,
          when: formatDateTime(pending.expiresAt, { timeZone: timezone }),
        })}
      </p>
      <Button variant="outline" onclick={cancel} disabled={busy} loading={busy}
        >{m.settings_brand_transfer_cancel()}</Button
      >
    </div>
  {:else}
    <form
      class="flex flex-col gap-4 sm:flex-row sm:items-end"
      onsubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <Field.Root class="sm:w-80">
        <Field.Label>{m.settings_brand_transfer_email()}</Field.Label>
        <Input data-private bind:value={email} type="email" autocomplete="off" maxlength={254} />
        <Field.Description>{m.settings_brand_transfer_email_hint()}</Field.Description>
      </Field.Root>
      <Button type="submit" variant="outline" disabled={busy || !validEmail} loading={busy}
        >{m.settings_brand_transfer_start()}</Button
      >
    </form>
  {/if}
  {#if error}<Alert tone="destructive">{error}</Alert>{/if}
</div>
