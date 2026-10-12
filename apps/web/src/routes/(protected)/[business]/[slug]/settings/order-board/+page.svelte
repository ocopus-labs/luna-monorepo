<script lang="ts">
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import { DISPLAY_READY_WINDOW_CHOICES } from '@ocopus/domain/browser';
  import { Button, CopyButton, Field, Icon, Input, QrCode, Select, Switch } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';

  /**
   * Settings › Order board (public-display-tracking-brief §4.2, BE-PUB-01;
   * MANAGER+). The board shows order numbers on a screen for customers at
   * `/display/<slug>`. Off by default (D1): until it's on, the address
   * answers "Board not found" to anyone who isn't on the team. Available on
   * every plan (D3).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const business = businessQuery(ws);

  interface Draft {
    publicBoard: boolean;
    readyWindowMinutes: string;
  }

  const windowOptions = DISPLAY_READY_WINDOW_CHOICES.map((m) => ({
    value: String(m),
    label: `${m} minutes`,
  }));

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: 'Order board',
      seed: () =>
        business.data
          ? {
              publicBoard: business.data.display.publicBoard,
              readyWindowMinutes: String(business.data.display.readyWindowMinutes),
            }
          : null,
      editable: () => ws.access.sections['order-board'].write,
      save: async (d) => {
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          display: {
            publicBoard: d.publicBoard,
            readyWindowMinutes: Number(d.readyWindowMinutes),
          },
          expectedVersions: { display: business.data?.versions.display ?? 0 },
        });
        ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
        return {
          publicBoard: saved.display.publicBoard,
          readyWindowMinutes: String(saved.display.readyWindowMinutes),
        };
      },
      refetch: () => business.refetch(),
    }),
  );

  const boardUrl = $derived(
    browser ? `${location.origin}/display/${ws.slug}` : `/display/${ws.slug}`,
  );
  // Show the address once the switch is saved on, not while it's only drafted.
  const live = $derived(form.baseline?.publicBoard === true);
</script>

<svelte:head><title>Order board · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Order board"
  lead="Show order numbers on a screen by the counter, so customers know when to collect."
/>

{#if business.isError}
  <SectionError
    what="the order board settings"
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else if !form.loaded || !form.draft}
  <FormSkeleton rows={2} toggles />
{:else}
  {@const d = form.draft}
  {@const ro = !form.editable}
  <SettingsBlock
    id="board"
    title="Board"
    description="Preparing and Ready numbers, updated as the kitchen works."
  >
    <ConflictAlert {form} />
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          disabled={ro}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>Show the order board on a public screen</Field.Label>
            <Field.Description>Order numbers only. No names or items are shown.</Field.Description>
          </div>
          <Switch bind:checked={d.publicBoard} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
      <li class="py-4">
        <Field.Root disabled={ro} class="max-w-xs">
          <Field.Label>Ready orders stay on screen for</Field.Label>
          <Select options={windowOptions} bind:value={d.readyWindowMinutes} disabled={ro} />
          <Field.Description
            >Then the number leaves the board, even if it wasn't collected.</Field.Description
          >
        </Field.Root>
      </li>
    </ul>
  </SettingsBlock>

  {#if live}
    <SettingsBlock
      id="screen"
      title="Put it on a screen"
      description="Open the address in the TV's browser and leave it running. It keeps itself up to date."
    >
      <Field.Root class="max-w-xl">
        <Field.Label>Board address</Field.Label>
        <div class="flex items-center gap-2">
          <Input value={boardUrl} readonly class="font-mono text-sm" data-testid="board-url" />
          <CopyButton
            value={boardUrl}
            label="Copy"
            aria-label="Copy the board address"
            variant="outline"
          />
        </div>
      </Field.Root>
      <div class="flex flex-wrap items-center gap-6">
        <QrCode value={boardUrl} label="QR code for the order board address" size={152} />
        <div class="flex max-w-56 flex-col items-start gap-3">
          <p class="text-sm leading-6 text-muted-foreground">
            Scan with the TV's browser, or type the address.
          </p>
          <Button variant="outline" size="sm" href={boardUrl} target="_blank" rel="noopener">
            <Icon name="arrow-up-right" size={16} /> Open board
            <span class="sr-only">(opens in a new tab)</span>
          </Button>
        </div>
      </div>
    </SettingsBlock>
  {/if}

  <SaveBar {forms} />
{/if}
