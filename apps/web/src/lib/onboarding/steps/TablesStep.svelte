<script lang="ts">
  import { createTablesBulk, toPresentedError } from '@ocopus/client-core';
  import { Alert, Button, Field, Input } from '@ocopus/ui';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { Wizard } from '../wizard.svelte';

  /** Step 4 (PRD 02 §5.5, ONB-FR-18): create the tables in one go. */
  interface Props {
    wizard: Wizard;
    canWrite: boolean;
    busy?: boolean;
  }

  let { wizard, canWrite, busy = $bindable(false) }: Props = $props();
  const PRESETS = [4, 8, 12, 16, 20];

  const intIn = (min: number, max: number, what: string) => (v: string) => {
    const t = v.trim();
    if (!/^\d+$/.test(t)) return `Enter a whole number of ${what}.`;
    const n = Number(t);
    return n >= min && n <= max ? null : `Use ${min}–${max} ${what}.`;
  };
  const count = new FormField<string>('8', intIn(1, 50, 'tables'));
  const seats = new FormField<string>('4', intIn(1, 20, 'seats'));
  let failure = $state<string | null>(null);
  const done = $derived(wizard.server.completed?.tables === true);

  const preview = $derived.by(() => {
    const n = Number(count.value);
    return count.valid ? Array.from({ length: n }, (_, i) => `T${i + 1}`) : [];
  });

  export async function submit(): Promise<void> {
    failure = null;
    if (done) {
      await wizard.complete(wizard.server.summaries?.tables ?? null);
      return;
    }
    if (!validateFields([count, seats])) return;
    busy = true;
    try {
      const n = Number(count.value);
      const c = Number(seats.value);
      const { created } = await createTablesBulk(browserStaffClient(), wizard.business!.id, {
        count: n,
        defaultCapacity: c,
      });
      await wizard.complete(`${created || n} tables, ${c} seats each`);
    } catch (error) {
      const presented = toPresentedError(error);
      failure =
        presented.kind === 'feature-disabled'
          ? 'Tables is turned off for this business. Go back to Features to turn it on.'
          : presented.message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-6">
  {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
  {#if done}
    <Alert tone="success" role="none">
      Tables are set up: {wizard.server.summaries?.tables ?? 'done'}. Arrange them on the floor plan
      later.
    </Alert>
  {:else}
    {#if !canWrite}
      <Alert tone="info" role="none"
        >Only an owner or manager can create tables. You can skip this step.</Alert
      >
    {/if}
    <Field.Root required disabled={!canWrite || busy}>
      <Field.Label>How many tables?</Field.Label>
      <div class="flex flex-wrap items-center gap-2">
        {#each PRESETS as preset (preset)}
          <Button
            size="sm"
            variant={count.value === String(preset) ? 'secondary' : 'outline'}
            aria-pressed={count.value === String(preset)}
            class="min-w-12 tabular-nums"
            disabled={!canWrite || busy}
            onclick={() => count.reset(String(preset))}
          >
            {preset}
          </Button>
        {/each}
        <Input
          inputmode="numeric"
          aria-label="Number of tables"
          class="w-24 tabular-nums"
          bind:value={count.value}
          bind:ref={count.ref}
          onblur={count.blur}
          oninput={() => (count.touched = true)}
        />
      </div>
      {#if count.error}<Field.Error message={count.error} />{:else}<Field.Description
          >Up to 50 now; add more from the floor plan.</Field.Description
        >{/if}
    </Field.Root>

    <Field.Root required disabled={!canWrite || busy}>
      <Field.Label>Seats per table</Field.Label>
      <Input
        inputmode="numeric"
        class="w-24 tabular-nums"
        bind:value={seats.value}
        bind:ref={seats.ref}
        onblur={seats.blur}
      />
      {#if seats.error}<Field.Error message={seats.error} />{:else}<Field.Description
          >Change single tables later; this is the default.</Field.Description
        >{/if}
    </Field.Root>

    {#if preview.length}
      <div class="flex flex-col gap-2">
        <p class="text-sm font-medium text-foreground">Preview</p>
        <ul class="flex flex-wrap gap-2" aria-label="Tables to create">
          {#each preview.slice(0, 24) as t (t)}
            <li
              class="flex h-10 min-w-12 items-center justify-center rounded-lg border bg-muted/50 px-2 text-sm font-medium text-foreground tabular-nums"
            >
              {t}
            </li>
          {/each}
          {#if preview.length > 24}
            <li class="flex h-10 items-center px-2 text-sm text-muted-foreground">
              +{preview.length - 24} more
            </li>
          {/if}
        </ul>
      </div>
    {/if}
  {/if}
</div>
