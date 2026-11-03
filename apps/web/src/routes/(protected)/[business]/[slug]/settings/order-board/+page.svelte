<script lang="ts">
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import { DISPLAY_READY_WINDOW_CHOICES } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    CopyButton,
    ErrorState,
    FormSkeleton,
    Icon,
    Input,
    PageHeader,
    QrCode,
    Select,
    SettingRow,
    SettingsGroup,
    Switch,
  } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Order board (public-display-tracking-brief §4.2, BE-PUB-01;
   * MANAGER+). The board shows order numbers on a screen for customers at
   * `/display/<slug>`. Off by default (D1): until it's on, the address
   * answers "Board not found" to anyone who isn't on the team. Available on
   * every plan (D3). UI-4f: Settings-form archetype (groups of rows, one
   * shared footer); the copy doesn't mention a kitchen outside restaurants
   * (the rail hides the page there, but a saved board keeps working).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const business = businessQuery(ws);

  interface Draft {
    publicBoard: boolean;
    readyWindowMinutes: string;
  }

  const windowOptions = $derived(
    DISPLAY_READY_WINDOW_CHOICES.map((minutes) => ({
      value: String(minutes),
      label: m.settings_board_minutes({ minutes }),
    })),
  );

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_rail_order_board,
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
  const vertical = $derived(businessVertical());
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_order_board(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_order_board()} description={m.settings_board_lead()} />

  {#if business.isError && !business.data}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_board_noun() })}
      message={m.settings_section_error_body({
        message: toPresentedError(business.error).message,
      })}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
      class="items-start text-left"
    />
  {:else if !form.loaded || !form.draft}
    <FormSkeleton rows={2} toggles />
  {:else}
    {@const d = form.draft}
    {@const ro = !form.editable}
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    <ConflictAlert {form} />
    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="board"
        title={m.settings_board_board()}
        description={m.settings_u4o_board_board_desc({ vertical })}
      >
        <SettingRow label={m.settings_board_public()} description={m.settings_board_public_hint()}>
          {#snippet control()}
            <Switch bind:checked={d.publicBoard} disabled={ro} />
          {/snippet}
        </SettingRow>
        {#if d.publicBoard}
          <SettingRow
            indent
            label={m.settings_board_ready_window()}
            description={m.settings_board_ready_window_hint()}
          >
            {#snippet control()}
              <Select
                options={windowOptions}
                bind:value={d.readyWindowMinutes}
                disabled={ro}
                class="w-40"
              />
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      {#if live}
        <SettingsGroup
          id="screen"
          title={m.settings_board_screen_title()}
          description={m.settings_board_screen_desc()}
        >
          <SettingRow layout="stacked" label={m.settings_board_address()}>
            {#snippet control()}
              <div class="flex items-center gap-2">
                <Input
                  value={boardUrl}
                  readonly
                  class="min-w-0 font-mono text-sm"
                  data-testid="board-url"
                />
                <CopyButton
                  value={boardUrl}
                  label={m.common_copy()}
                  aria-label={m.settings_board_copy_aria()}
                  variant="outline"
                />
              </div>
            {/snippet}
          </SettingRow>
          <SettingRow
            layout="stacked"
            label={m.settings_board_qr_label()}
            description={m.settings_board_scan()}
          >
            {#snippet control()}
              <div class="flex flex-wrap items-end gap-6">
                <QrCode value={boardUrl} label={m.settings_board_qr_label()} size={152} />
                <Button variant="outline" size="sm" href={boardUrl} target="_blank" rel="noopener">
                  <Icon name="arrow-up-right" size={16} />
                  {m.settings_board_open()}
                  <span class="sr-only">{m.settings_new_tab()}</span>
                </Button>
              </div>
            {/snippet}
          </SettingRow>
        </SettingsGroup>
      {/if}
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
