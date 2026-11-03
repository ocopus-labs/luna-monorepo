<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import type { BusinessPalette } from '@ocopus/domain/browser';
  import {
    ErrorState,
    FormSkeleton,
    PageHeader,
    RadioGroup,
    SettingRow,
    SettingsGroup,
  } from '@ocopus/ui';
  import PaletteSwatch from '$lib/settings/PaletteSwatch.svelte';
  import { PALETTE_OPTIONS as options } from '$lib/settings/palettes';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Appearance (PRD 16 SET-FR-68): the business palette, owners
   * only. Choosing previews it at once; Save keeps it for the whole team.
   * UI-4f: one `SettingsGroup` with the palette cards as a stacked
   * `SettingRow`, and the shared `FormFooter` (`SettingsSave`).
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

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_appearance()} description={m.settings_appearance_lead()} />

  {#if business.isError && !business.data}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_appearance_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(business.error).message })}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    />
  {:else if !look.loaded || !look.draft}
    <FormSkeleton rows={4} />
  {:else}
    {@const draft = look.draft}
    <SettingsGroup
      id="palette"
      title={m.settings_appearance_palette()}
      description={m.settings_appearance_palette_desc()}
    >
      <ConflictAlert form={look} />
      <SettingRow
        label={m.settings_appearance_palette()}
        description={m.settings_appearance_mode_hint()}
        layout="stacked"
        disabled={!look.editable}
      >
        {#snippet control()}
          <RadioGroup
            variant="card"
            columns={1}
            {options}
            disabled={!look.editable}
            bind:value={() => draft.palette, (v) => (look.draft = { palette: v })}
          >
            {#snippet trailing(option)}
              <PaletteSwatch palette={option.value} />
            {/snippet}
          </RadioGroup>
        {/snippet}
      </SettingRow>
    </SettingsGroup>

    <SettingsSave {forms} />
  {/if}
</div>
