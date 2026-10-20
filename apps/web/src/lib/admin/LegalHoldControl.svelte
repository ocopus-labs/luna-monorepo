<script lang="ts">
  import {
    formatDate,
    setBusinessLegalHold,
    type PolicyClient,
    UserInputError,
  } from '@ocopus/client-core';
  import { Button, Field, Input, Select, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { withStepUp } from './step-up.svelte';

  /**
   * A business's legal hold (compliance PR-3/PR-4): while it lasts, the
   * retention engine neither purges its audit log nor offboards it. Set for
   * litigation, a regulator, a tax audit or a police request; the reason
   * code and the before/after go into the platform audit log.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    until: string | null;
    onChanged: () => Promise<unknown> | void;
  }

  let { client, businessId, until, onChanged }: Props = $props();

  const REASONS = [
    { value: 'litigation', label: 'Litigation or a claim' },
    { value: 'regulator', label: 'A regulator’s inquiry' },
    { value: 'tax_audit', label: 'Tax audit' },
    { value: 'law_enforcement', label: 'Law enforcement request' },
    { value: 'other', label: 'Other (note it in the case file)' },
  ];

  const active = $derived(!!until && new Date(until).getTime() > Date.now());
  let open = $state(false);
  let clearing = $state(false);
  let date = $state('');
  let reason = $state('litigation');

  const isoDay = (d: Date) => d.toISOString().slice(0, 10);
  function start(clear: boolean) {
    clearing = clear;
    const oneYear = new Date(Date.now() + 365 * 86_400_000);
    date = until && active ? until.slice(0, 10) : isoDay(oneYear);
    reason = 'litigation';
    open = true;
  }

  async function save() {
    let iso: string | null = null;
    if (!clearing) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
        throw new UserInputError('Choose the day the hold ends.');
      // The end of that day in India.
      iso = new Date(`${date}T23:59:59+05:30`).toISOString();
    }
    // A fresh 2FA code (step-up) is required: the prompt opens, then this retries.
    await withStepUp(() =>
      setBusinessLegalHold(client, businessId, {
        until: iso,
        reason: reason as 'litigation',
      }),
    );
    await onChanged();
    toast.success(clearing ? 'Legal hold lifted' : 'Legal hold set');
  }
</script>

<div class="flex flex-col gap-2 border-y py-3 sm:flex-row sm:items-center sm:justify-between">
  <div class="flex min-w-0 flex-col gap-0.5 text-sm">
    <span class="font-medium">Legal hold</span>
    <span class="text-muted-foreground">
      {#if active && until}
        Until {formatDate(until)}: its audit log isn’t purged and it can’t be offboarded.
      {:else}
        None. Retention runs normally.
      {/if}
    </span>
  </div>
  <div class="flex gap-2">
    <Button variant="outline" size="sm" onclick={() => start(false)}
      >{active ? 'Change' : 'Set hold'}</Button
    >
    {#if active}
      <Button variant="ghost" size="sm" onclick={() => start(true)}>Lift</Button>
    {/if}
  </div>
</div>

<ConfirmDialog
  bind:open
  title={clearing ? 'Lift the legal hold?' : 'Set a legal hold'}
  description={clearing
    ? 'Retention resumes: audit entries past their term and a closing business’s data can be erased again.'
    : 'Until it ends, this business’s audit log is kept past its term and the business is not offboarded.'}
  confirmLabel={clearing ? 'Lift hold' : 'Set hold'}
  tone={clearing ? 'destructive' : 'primary'}
  onConfirm={save}
>
  <div class="flex flex-col gap-5">
    {#if !clearing}
      <Field.Root required>
        <Field.Label>Hold until</Field.Label>
        <Input
          type="date"
          bind:value={date}
          min={isoDay(new Date(Date.now() + 86_400_000))}
          max={isoDay(new Date(Date.now() + 3650 * 86_400_000))}
          class="max-w-xs"
        />
        <Field.Description
          >Up to ten years. Extend it before it ends if the matter isn’t closed.</Field.Description
        >
      </Field.Root>
    {/if}
    <Field.Root required>
      <Field.Label>Reason</Field.Label>
      <Select options={REASONS} value={reason} onValueChange={(v) => (reason = v)} />
    </Field.Root>
  </div>
</ConfirmDialog>
