<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import type { BusinessPalette } from '@ocopus/domain/browser';
  import { Field, RadioGroup } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import PaletteSwatch from '$lib/settings/PaletteSwatch.svelte';
  import { PALETTE_OPTIONS as options } from '$lib/settings/palettes';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Appearance (PRD 16 SET-FR-68): the business palette, owners
   * only. Choosing previews it at once; Save keeps it for the whole team.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const business = businessQuery(ws);

  interface Look {
    palette: string;
  }

  const forms = new PageForms();
  const look = forms.add(
    new SectionForm<Look>({
      label: m.settings_appearance_palette,
      seed: () => (business.data ? { palette: business.data.palette } : null),
      editable: () => ws.access.sections.appearance.write,
      save: async (d) => {
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          palette: d.palette as BusinessPalette,
          expectedVersions: { appearance: business.data?.versions.appearance ?? 0 },
        });
        ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
        await ws.refreshContext();
        return { palette: saved.palette };
      },
      refetch: () => business.refetch(),
    }),
  );

  // Live preview of the draft; the saved palette comes back when leaving or discarding.
  $effect(() => {
    const draft = look.draft?.palette;
    const saved = look.baseline?.palette;
    if (!draft) return;
    document.documentElement.dataset.palette = draft;
    return () => {
      if (saved) document.documentElement.dataset.palette = saved;
    };
  });
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_appearance(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_appearance()} lead={m.settings_appearance_lead()} />

{#if business.isError}
  <SectionError
    what={m.settings_appearance_noun()}
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsBlock
    id="palette"
    title={m.settings_appearance_palette()}
    description={m.settings_appearance_palette_desc()}
  >
    {#if !look.loaded || !look.draft}
      <FormSkeleton rows={2} />
    {:else}
      {@const draft = look.draft}
      <ConflictAlert form={look} />
      <Field.Root disabled={!look.editable}>
        <Field.Label class="sr-only">{m.settings_appearance_palette()}</Field.Label>
        <RadioGroup
          variant="card"
          columns={1}
          class="max-w-md"
          {options}
          bind:value={() => draft.palette, (v) => (look.draft = { palette: v })}
        >
          {#snippet trailing(option)}
            <PaletteSwatch palette={option.value} />
          {/snippet}
        </RadioGroup>
        <Field.Description>
          {m.settings_appearance_mode_hint()}
        </Field.Description>
      </Field.Root>
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
