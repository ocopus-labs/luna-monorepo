<script lang="ts">
  import { createTablesBulk, toPresentedError } from '@ocopus/client-core';
  import { Alert, Button, Field, Input } from '@ocopus/ui';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { Wizard } from '../wizard.svelte';
  import { m } from '@ocopus/i18n/messages';

  /** Step 4 (PRD 02 §5.5, ONB-FR-18): create the tables in one go. */
  interface Props {
    wizard: Wizard;
    canWrite: boolean;
    busy?: boolean;
  }

  let { wizard, canWrite, busy = $bindable(false) }: Props = $props();
  const PRESETS = [4, 8, 12, 16, 20];

  const intIn =
    (min: number, max: number, what: 'tables' | 'seats') =>
    (v: string): string | null => {
      const t = v.trim();
      if (!/^\d+$/.test(t)) {
        return what === 'tables' ? m.onboarding_tbl_whole_tables() : m.onboarding_tbl_whole_seats();
      }
      const n = Number(t);
      if (n >= min && n <= max) return null;
      return what === 'tables'
        ? m.onboarding_tbl_range_tables({ min, max })
        : m.onboarding_tbl_range_seats({ min, max });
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
      await wizard.complete(m.onboarding_tbl_summary({ tables: created || n, seats: c }));
    } catch (error) {
      const presented = toPresentedError(error);
      failure =
        presented.kind === 'feature-disabled' ? m.onboarding_tbl_feature_off() : presented.message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-6">
  {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
  {#if done}
    <Alert tone="success" role="none">
      {m.onboarding_tbl_done({
        summary: wizard.server.summaries?.tables ?? m.onboarding_cat_done(),
      })}
    </Alert>
  {:else}
    {#if !canWrite}
      <Alert tone="info" role="none">{m.onboarding_tbl_no_write()}</Alert>
    {/if}
    <Field.Root required disabled={!canWrite || busy}>
      <Field.Label>{m.onboarding_tbl_how_many()}</Field.Label>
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
          aria-label={m.onboarding_tbl_number()}
          class="w-24 tabular-nums"
          bind:value={count.value}
          bind:ref={count.ref}
          onblur={count.blur}
          oninput={() => (count.touched = true)}
        />
      </div>
      {#if count.error}<Field.Error message={count.error} />{:else}<Field.Description
          >{m.onboarding_tbl_up_to()}</Field.Description
        >{/if}
    </Field.Root>

    <Field.Root required disabled={!canWrite || busy}>
      <Field.Label>{m.onboarding_tbl_seats()}</Field.Label>
      <Input
        inputmode="numeric"
        class="w-24 tabular-nums"
        bind:value={seats.value}
        bind:ref={seats.ref}
        onblur={seats.blur}
      />
      {#if seats.error}<Field.Error message={seats.error} />{:else}<Field.Description
          >{m.onboarding_tbl_seats_hint()}</Field.Description
        >{/if}
    </Field.Root>

    {#if preview.length}
      <div class="flex flex-col gap-2">
        <p class="text-sm font-medium text-foreground">{m.onboarding_tbl_preview()}</p>
        <ul class="flex flex-wrap gap-2" aria-label={m.onboarding_tbl_to_create()}>
          {#each preview.slice(0, 24) as t (t)}
            <li
              class="flex h-10 min-w-12 items-center justify-center rounded-lg border bg-muted/50 px-2 text-sm font-medium text-foreground tabular-nums"
            >
              {t}
            </li>
          {/each}
          {#if preview.length > 24}
            <li class="flex h-10 items-center px-2 text-sm text-muted-foreground">
              {m.onboarding_more_count({ count: preview.length - 24 })}
            </li>
          {/if}
        </ul>
      </div>
    {/if}
  {/if}
</div>
