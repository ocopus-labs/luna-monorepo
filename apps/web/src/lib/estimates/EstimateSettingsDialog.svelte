<script lang="ts">
  import {
    estimateKeys,
    fetchEstimateSettings,
    toPresentedError,
    updateEstimateSettings,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    ESTIMATE_MAX_VALIDITY_DAYS,
    ESTIMATE_MIN_VALIDITY_DAYS,
    isValidEstimatePrefix,
  } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Input, Skeleton, Switch, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * RX-70: Settings › Estimates (MANAGER+): how long a new estimate is valid
   * by default, its number prefix (never the invoice prefix: the server
   * refuses it) and whether STAFF may make estimates (their own only).
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
  }
  let { open = $bindable(false), client, businessId }: Props = $props();
  const queryClient = useQueryClient();

  const q = createQuery(() => ({
    queryKey: estimateKeys.settings(businessId),
    queryFn: () => fetchEstimateSettings(client, businessId),
    enabled: open,
  }));

  let validityDays = $state('15');
  let prefix = $state('EST');
  let staffCanCreate = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let loaded = $state(false);

  $effect(() => {
    const d = q.data;
    if (!open || !d || loaded) return;
    loaded = true;
    validityDays = String(d.validityDays);
    prefix = d.prefix;
    staffCanCreate = d.staffCanCreate;
    error = null;
    touched = false;
  });
  $effect(() => {
    if (!open) loaded = false;
  });

  const errors = $derived.by(() => {
    if (!touched) return {} as Record<string, string>;
    const e: Record<string, string> = {};
    const n = Number(validityDays.trim());
    if (!Number.isInteger(n) || n < ESTIMATE_MIN_VALIDITY_DAYS || n > ESTIMATE_MAX_VALIDITY_DAYS)
      e.validityDays = m.orders_est_settings_err_days({
        min: ESTIMATE_MIN_VALIDITY_DAYS,
        max: ESTIMATE_MAX_VALIDITY_DAYS,
      });
    if (!isValidEstimatePrefix(prefix.trim())) e.prefix = m.err_estimate_prefix_invalid();
    return e;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || Object.keys(errors).length) return;
    busy = true;
    error = null;
    try {
      await updateEstimateSettings(client, businessId, {
        validityDays: Number(validityDays),
        prefix: prefix.trim().toUpperCase(),
        staffCanCreate,
      });
      await queryClient.invalidateQueries({ queryKey: estimateKeys.all(businessId) });
      toast.success(m.orders_est_settings_saved());
      open = false;
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" data-estimate-settings-dialog>
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.orders_est_settings_title()}</Dialog.Title>
        <Dialog.Description>{m.orders_est_settings_desc()}</Dialog.Description>
      </Dialog.Header>

      {#if q.isPending}
        <div class="flex flex-col gap-4" aria-hidden="true">
          <Skeleton class="h-11 w-full" />
          <Skeleton class="h-11 w-2/3" />
        </div>
      {:else if q.isError}
        <Alert tone="destructive" title={m.orders_est_settings_error()}>
          {#snippet actions()}<Button variant="outline" size="sm" onclick={() => q.refetch()}
              >{m.common_retry()}</Button
            >{/snippet}
        </Alert>
      {:else}
        <div class="grid grid-cols-2 gap-4">
          <Field.Root invalid={!!errors.validityDays}>
            <Field.Label>{m.orders_est_settings_validity()}</Field.Label>
            <Input bind:value={validityDays} inputmode="numeric" class="tabular-nums" />
            <Field.Description>{m.orders_est_settings_validity_help()}</Field.Description>
            {#if errors.validityDays}<Field.Error>{errors.validityDays}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={!!errors.prefix}>
            <Field.Label>{m.orders_est_settings_prefix()}</Field.Label>
            <Input bind:value={prefix} maxlength={4} autocomplete="off" class="uppercase" />
            <Field.Description
              >{m.orders_est_settings_prefix_help({
                next: q.data?.nextNumber ?? '',
              })}</Field.Description
            >
            {#if errors.prefix}<Field.Error>{errors.prefix}</Field.Error>{/if}
          </Field.Root>
        </div>
        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start justify-between gap-4 border-t pt-4"
        >
          <div class="flex min-w-0 flex-col gap-0.5">
            <Field.Label class="font-medium">{m.orders_est_settings_staff()}</Field.Label>
            <Field.Description>{m.orders_est_settings_staff_help()}</Field.Description>
          </div>
          <Switch bind:checked={staffCanCreate} />
        </Field.Root>
      {/if}

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button type="submit" loading={busy} disabled={q.isPending || q.isError}
          >{m.common_save()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
