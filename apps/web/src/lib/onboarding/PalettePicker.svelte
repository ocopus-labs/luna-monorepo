<script lang="ts">
  import { BUSINESS_PALETTES, type BusinessPalette } from '@ocopus/domain/browser';
  import {
    toPresentedError,
    updateBusinessPalette,
    type BusinessRecord,
  } from '@ocopus/client-core';
  import { Field, RadioGroup } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * The business's palette (owner setting; ONB-FR-32). Each option is a
   * genuinely selectable object, so radio cards with a live swatch; choosing
   * one repaints the wizard at once and saves it. Settings → Appearance will
   * host the same control (PRD 16).
   */
  interface Props {
    business: BusinessRecord;
    onSaved: (business: BusinessRecord) => void;
  }

  let { business, onSaved }: Props = $props();
  // svelte-ignore state_referenced_locally
  let value = $state<string>(business.palette);
  let saving = $state(false);
  let error = $state<string | null>(null);

  const LABELS: Record<BusinessPalette, { label: string; description: string }> = {
    ledger: { label: 'Ledger', description: 'Deep green on soft green-grey' },
    graphite: { label: 'Graphite', description: 'Ink blue on cool grey' },
    stone: { label: 'Stone', description: 'Near-black on warm stone' },
  };
  const options = BUSINESS_PALETTES.map((p) => ({ value: p, ...LABELS[p] }));

  async function choose(next: string) {
    const palette = next as BusinessPalette;
    error = null;
    document.documentElement.dataset.palette = palette; // live preview
    saving = true;
    try {
      onSaved(await updateBusinessPalette(browserStaffClient(), business.id, palette));
    } catch (cause) {
      error = toPresentedError(cause).message;
      value = business.palette;
      document.documentElement.dataset.palette = business.palette;
    } finally {
      saving = false;
    }
  }
</script>

<Field.Root disabled={saving}>
  <Field.Label>Palette</Field.Label>
  <RadioGroup variant="card" columns={2} {options} bind:value onValueChange={choose}>
    {#snippet trailing(option)}
      <span
        data-palette={option.value}
        class="flex h-9 w-16 shrink-0 overflow-hidden rounded-md border bg-canvas"
        aria-hidden="true"
      >
        <span class="w-1/2 bg-accent-panel"></span>
        <span class="flex w-1/2 flex-col justify-center gap-1 bg-background px-1.5">
          <span class="h-1 w-full rounded-full bg-primary"></span>
          <span class="h-1 w-2/3 rounded-full bg-muted-foreground/40"></span>
        </span>
      </span>
    {/snippet}
  </RadioGroup>
  {#if error}
    <Field.Error message={error} />
  {:else}
    <Field.Description>
      Everyone on your team sees this palette. Light or dark mode is each person's own choice.
    </Field.Description>
  {/if}
</Field.Root>
