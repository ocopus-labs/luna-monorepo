<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import TextTranslationFields from './TextTranslationFields.svelte';
  import {
    categoryBody,
    categoryDraft,
    categoryPatch,
    conflictVersion,
    fetchStationRows,
    isCatalogVersionConflict,
    routeCategoryToStation,
    settingsKeys,
    toPresentedError,
    withExpectedVersion,
    type CatalogCategory,
  } from '@ocopus/client-core';
  import { requiresKitchenByDefault } from '@ocopus/domain/browser';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { categoryDraftSchema, type CategoryDraft } from '@ocopus/validation';
  import { Button, Field, Input, Select, Sheet, Switch, Textarea, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import ConflictAlert from './ConflictAlert.svelte';
  import { DraftForm } from './form.svelte';
  import { businessCatalogHost, type CatalogHost } from './host';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { catalogVertical } from './vertical';

  /**
   * Create or edit a category in a side sheet (CAT-FR-30): the list stays in
   * view behind it. One schema for both paths; the sheet stays open with the
   * input intact when the server refuses (CAT-FR-39).
   *
   * Two kitchen settings sit together: "Ready to serve" (bottled water,
   * packaged snacks: handed over as sold, never on a kitchen ticket) and,
   * with the kitchen display on, the station its items print at (a tea
   * counter for chai and coffee, so the main kitchen never sees them). Ready
   * to serve wins: those items reach no station.
   */
  interface Props {
    catalog: CatalogPage;
    open: boolean;
    /** The category to edit; `null` to create. */
    category: CatalogCategory | null;
    onSaved?: (category: CatalogCategory) => void;
    /** RX-40: absent = this business. A brand host has no kitchen stations. */
    host?: CatalogHost;
  }

  let { catalog, open = $bindable(), category, onSaved, host }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const h = $derived(host ?? businessCatalogHost(client, queryClient, catalog));
  const brand = $derived(h.kind === 'brand');
  const vertical = $derived(catalogVertical(catalog, brand));
  /**
   * QA CAT-4: a shop has no kitchen, so "Ready to serve" is hidden there
   * unless this category still sends items to the kitchen (then it can be
   * turned off).
   */
  const showReady = $derived(vertical !== 'retail' || category?.requiresKitchen === true);

  /** `''` in the picker = no station (the all-stations kitchen screen). */
  const NO_STATION = '';

  const stations = createQuery(() => ({
    queryKey: settingsKeys.stations(catalog.businessId),
    queryFn: () => fetchStationRows(client, catalog.businessId),
    enabled: open && !brand && catalog.access.routeStations,
  }));
  const activeStations = $derived((stations.data ?? []).filter((s) => s.isActive));
  const currentStation = $derived(
    category
      ? (activeStations.find((s) => s.categoryIds.includes(category.id))?.id ?? NO_STATION)
      : NO_STATION,
  );
  const stationOptions = $derived([
    { value: NO_STATION, label: m.catalog_cat_no_station(), hint: m.catalog_cat_no_station_hint() },
    ...activeStations.map((s) => ({ value: s.id, label: s.name })),
  ]);
  const settingsHref = $derived(`${catalog.tenant}/settings/kitchen-stations`);

  // A fresh form each time the sheet opens on a record.
  const form = $derived(
    open
      ? new DraftForm<CategoryDraft>(
          // A new category's kitchen setting follows the business type (CAT-3).
          categoryDraft(category, {
            requiresKitchen: requiresKitchenByDefault(catalog.businessType),
          }),
          categoryDraftSchema,
        )
      : null,
  );
  /**
   * CQ-23 (CE-4): a new café category named like a bakery or desserts starts
   * ready to serve (off the kitchen), until staff set the switch themselves.
   */
  let kitchenTouched = $state(false);
  $effect(() => {
    if (open) kitchenTouched = false;
  });
  $effect(() => {
    if (!form || category || kitchenTouched) return;
    form.draft.requiresKitchen = requiresKitchenByDefault(catalog.businessType, form.draft.name);
  });
  // The picker's choice; `null` = untouched (follows the server).
  let pickedStation = $state<string | null>(null);
  $effect(() => {
    if (open) pickedStation = null;
  });
  const station = $derived(pickedStation ?? currentStation);
  let formRef = $state<HTMLFormElement | null>(null);

  // CAT-3: someone else saved this category since the sheet opened (409).
  let conflict = $state<{ currentVersion: number | null } | null>(null);
  $effect(() => {
    if (open) conflict = null;
  });

  /** Their version: close the sheet and refresh the list behind it. */
  async function reloadLatest() {
    conflict = null;
    open = false;
    await h.settle([]);
  }

  /** Save this edit over theirs on purpose (at the version the server reported). */
  function keepMyEdit() {
    const version = conflict?.currentVersion ?? null;
    conflict = null;
    void save(version);
  }

  /** `overVersion`: save over a newer category on purpose; absent: the version it opened at. */
  async function save(overVersion?: number | null) {
    // The sheet closes on success and drops its form; keep this one.
    const f = form;
    if (!f || !f.validate(formRef)) return;
    f.busy = true;
    f.formError = null;
    conflict = null;
    try {
      const draft = f.snapshot();
      const saved = category
        ? await h.updateCategory(
            category.id,
            withExpectedVersion(
              categoryPatch(f.original, draft),
              overVersion === undefined ? category.version : overVersion,
            ),
          )
        : await h.createCategory(categoryBody(draft));
      const routeTo = pickedStation;
      if (
        !brand &&
        catalog.access.routeStations &&
        routeTo !== null &&
        routeTo !== currentStation
      ) {
        try {
          await routeCategoryToStation(client, catalog.businessId, saved.id, routeTo || null);
          await queryClient.invalidateQueries({
            queryKey: settingsKeys.stations(catalog.businessId),
          });
        } catch (failure) {
          toast.error(m.catalog_cat_station_failed_toast({ name: saved.name }), {
            description: toPresentedError(failure).message,
          });
        }
      }
      await h.settle([]);
      toast.success(
        category
          ? m.catalog_item_saved_toast({ name: saved.name })
          : m.catalog_item_added_toast({ name: saved.name }),
      );
      f.rebase(draft);
      open = false;
      onSaved?.(saved);
    } catch (failure) {
      if (isCatalogVersionConflict(failure)) {
        conflict = { currentVersion: conflictVersion(failure) };
        return;
      }
      f.formError = toPresentedError(failure).message;
    } finally {
      f.busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(28rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 py-5 pr-14">
      <Sheet.Title
        >{category
          ? m.catalog_edit_named({ name: category.name })
          : m.catalog_cat_new()}</Sheet.Title
      >
      <Sheet.Description>
        {m.catalog_cat_sheet_desc({ vertical })}
      </Sheet.Description>
    </Sheet.Header>
    {#if form}
      {@const errors = form.errors}
      <form
        bind:this={formRef}
        novalidate
        class="flex min-h-0 flex-1 flex-col"
        onsubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onfocusout={(event) =>
          form?.touch(
            (event.target as HTMLElement).closest<HTMLElement>('[data-field]')?.dataset.field,
          )}
      >
        <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-6">
          {#if conflict}
            <ConflictAlert
              closesOnReload
              busy={form.busy}
              onReload={() => void reloadLatest()}
              onKeep={keepMyEdit}
            />
          {/if}
          <FormAlert message={form.formError} />
          <Field.Root required invalid={!!errors.name} data-field="name">
            <Field.Label>{m.common_name()}</Field.Label>
            <Input bind:value={form.draft.name} maxlength={50} autocomplete="off" />
            {#if errors.name}<Field.Error>{errors.name}</Field.Error>{:else}<Field.Description
                >{m.catalog_cat_name_hint({ vertical: vertical })}</Field.Description
              >{/if}
          </Field.Root>
          <Field.Root invalid={!!errors.description} data-field="description">
            <Field.Label
              >{m.catalog_description()}
              <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
              ></Field.Label
            >
            <Textarea bind:value={form.draft.description} rows={3} maxlength={200} />
            {#if errors.description}<Field.Error>{errors.description}</Field.Error>{/if}
          </Field.Root>
          <!-- i18n PR 4: the category in Hindi and Marathi (guests' language). -->
          <section class="flex flex-col gap-3" aria-labelledby="cat-languages">
            <div>
              <h3 id="cat-languages" class="text-sm font-medium">{m.catalog_tr_title()}</h3>
              <p class="text-sm text-muted-foreground">{m.catalog_tr_category_hint()}</p>
            </div>
            <TextTranslationFields
              bind:value={form.draft.translations}
              nameMax={50}
              descriptionMax={200}
              description
              errors={form.errorsUnder('translations')}
            />
          </section>
          <div class="flex flex-col divide-y border-y">
            <Field.Root orientation="horizontal" class="py-3">
              <Switch bind:checked={form.draft.isActive} />
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label>{m.catalog_cat_show({ vertical })}</Field.Label>
                <Field.Description>{m.catalog_cat_show_hint()}</Field.Description>
              </div>
            </Field.Root>
            {#if showReady}<Field.Root
                orientation="horizontal"
                class="py-3"
                data-field="readyToServe"
              >
                <Switch
                  bind:checked={
                    () => !form.draft.requiresKitchen,
                    (v) => {
                      kitchenTouched = true;
                      form.draft.requiresKitchen = !v;
                    }
                  }
                />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Field.Label>{m.catalog_item_kitchen_ready()}</Field.Label>
                  <Field.Description>{m.catalog_cat_ready_hint()}</Field.Description>
                </div>
              </Field.Root>{/if}
          </div>
          {#if !brand && catalog.access.routeStations}
            <Field.Root data-field="station">
              <Field.Label>{m.catalog_cat_station()}</Field.Label>
              {#if stations.isError}
                <Field.Description
                  >{m.catalog_cat_stations_failed({
                    reason: toPresentedError(stations.error).message,
                  })}</Field.Description
                >
              {:else}
                <!-- No options until the stations load, so the placeholder shows
                     instead of a wrong "No station". -->
                <Select
                  options={stations.isSuccess ? stationOptions : []}
                  value={station}
                  disabled={!stations.isSuccess}
                  placeholder={m.catalog_cat_loading_stations()}
                  onValueChange={(v) => (pickedStation = v)}
                />
                <Field.Description>
                  {#if !form.draft.requiresKitchen}
                    {m.catalog_cat_station_ready()}
                  {:else if stations.isSuccess && activeStations.length === 0}
                    <RichText text={m.catalog_cat_station_none({ link: slot('link') })}
                      >{#snippet part()}<a
                          href={settingsHref}
                          class="font-medium text-foreground underline underline-offset-2"
                          >{m.catalog_cat_add_station()}</a
                        >{/snippet}</RichText
                    >
                  {:else}
                    {m.catalog_cat_station_where()}
                    <a
                      href={settingsHref}
                      class="font-medium text-foreground underline underline-offset-2"
                      >{m.catalog_cat_manage_stations()}</a
                    >
                  {/if}
                </Field.Description>
              {/if}
            </Field.Root>
          {/if}
        </div>
        <Sheet.Footer class="border-t px-6 py-4">
          <Sheet.Close>
            {#snippet child({ props })}<Button {...props} variant="ghost"
                >{m.common_cancel()}</Button
              >{/snippet}
          </Sheet.Close>
          <Button type="submit" loading={form.busy}>
            {form.busy ? m.common_saving() : category ? m.common_save() : m.catalog_cat_add()}
          </Button>
        </Sheet.Footer>
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>
