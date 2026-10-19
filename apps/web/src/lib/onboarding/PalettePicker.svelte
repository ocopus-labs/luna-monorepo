<script lang="ts">
  import type { BusinessPalette } from '@ocopus/domain/browser';
  import {
    toPresentedError,
    updateBusinessPalette,
    type BusinessRecord,
  } from '@ocopus/client-core';
  import { Field, RadioGroup } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import PaletteSwatch from '$lib/settings/PaletteSwatch.svelte';
  import { PALETTE_OPTIONS as options } from '$lib/settings/palettes';
  import { m } from '@ocopus/i18n/messages';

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
  <Field.Label>{m.onboarding_palette()}</Field.Label>
  <RadioGroup variant="card" columns={2} {options} bind:value onValueChange={choose}>
    {#snippet trailing(option)}
      <PaletteSwatch palette={option.value} />
    {/snippet}
  </RadioGroup>
  {#if error}
    <Field.Error message={error} />
  {:else}
    <Field.Description>
      {m.onboarding_palette_hint()}
    </Field.Description>
  {/if}
</Field.Root>
