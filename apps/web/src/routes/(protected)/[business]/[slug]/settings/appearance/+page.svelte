<script lang="ts">
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import { BUSINESS_PALETTES, type BusinessPalette } from '@ocopus/domain/browser';
  import { Field, RadioGroup } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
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

  const LABELS: Record<BusinessPalette, { label: string; description: string }> = {
    ledger: { label: 'Ledger', description: 'Deep green on soft green-grey' },
    graphite: { label: 'Graphite', description: 'Ink blue on cool grey' },
    stone: { label: 'Stone', description: 'Near-black on warm stone' },
  };
  const options = BUSINESS_PALETTES.map((p) => ({ value: p, ...LABELS[p] }));

  interface Look {
    palette: string;
  }

  const forms = new PageForms();
  const look = forms.add(
    new SectionForm<Look>({
      label: 'Palette',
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

<svelte:head><title>Appearance · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader title="Appearance" lead="The colours everyone on your team sees in the app." />

{#if business.isError}
  <SectionError
    what="the palette"
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsBlock
    id="palette"
    title="Palette"
    description="Pick one to preview it here. It changes for the whole team when you save."
  >
    {#if !look.loaded || !look.draft}
      <FormSkeleton rows={2} />
    {:else}
      {@const draft = look.draft}
      <ConflictAlert form={look} />
      <Field.Root disabled={!look.editable}>
        <Field.Label class="sr-only">Palette</Field.Label>
        <RadioGroup
          variant="card"
          columns={1}
          class="max-w-md"
          {options}
          bind:value={() => draft.palette, (v) => (look.draft = { palette: v })}
        >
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
        <Field.Description>
          Light and dark mode are set on each device in your account menu.
        </Field.Description>
      </Field.Root>
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
