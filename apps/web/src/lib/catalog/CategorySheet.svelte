<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import TextTranslationFields from './TextTranslationFields.svelte';
  import {
    categoryBody,
    categoryDraft,
    categoryPatch,
    createCatalogCategory,
    fetchStationRows,
    invalidateCatalog,
    routeCategoryToStation,
    settingsKeys,
    toPresentedError,
    updateCatalogCategory,
    type CatalogCategory,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { categoryDraftSchema, type CategoryDraft } from '@ocopus/validation';
  import { Button, Field, Input, Select, Sheet, Switch, Textarea, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { DraftForm } from './form.svelte';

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
  }

  let { catalog, open = $bindable(), category, onSaved }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  /** `''` in the picker = no station (the all-stations kitchen screen). */
  const NO_STATION = '';

  const stations = createQuery(() => ({
    queryKey: settingsKeys.stations(catalog.businessId),
    queryFn: () => fetchStationRows(client, catalog.businessId),
    enabled: open && catalog.access.routeStations,
  }));
  const activeStations = $derived((stations.data ?? []).filter((s) => s.isActive));
  const currentStation = $derived(
    category ? (activeStations.find((s) => s.categoryIds.includes(category.id))?.id ?? NO_STATION) : NO_STATION,
  );
  const stationOptions = $derived([
    { value: NO_STATION, label: 'No station', hint: 'The all-stations kitchen screen' },
    ...activeStations.map((s) => ({ value: s.id, label: s.name })),
  ]);
  const settingsHref = $derived(`${catalog.tenant}/settings/kitchen-stations`);

  // A fresh form each time the sheet opens on a record.
  const form = $derived(
    open ? new DraftForm<CategoryDraft>(categoryDraft(category), categoryDraftSchema) : null,
  );
  // The picker's choice; `null` = untouched (follows the server).
  let pickedStation = $state<string | null>(null);
  $effect(() => {
    if (open) pickedStation = null;
  });
  const station = $derived(pickedStation ?? currentStation);
  let formRef = $state<HTMLFormElement | null>(null);

  async function save() {
    // The sheet closes on success and drops its form; keep this one.
    const f = form;
    if (!f || !f.validate(formRef)) return;
    f.busy = true;
    f.formError = null;
    try {
      const draft = f.snapshot();
      const saved = category
        ? await updateCatalogCategory(
            client,
            catalog.businessId,
            category.id,
            categoryPatch(f.original, draft),
          )
        : await createCatalogCategory(client, catalog.businessId, categoryBody(draft));
      const routeTo = pickedStation;
      if (catalog.access.routeStations && routeTo !== null && routeTo !== currentStation) {
        try {
          await routeCategoryToStation(client, catalog.businessId, saved.id, routeTo || null);
          await queryClient.invalidateQueries({
            queryKey: settingsKeys.stations(catalog.businessId),
          });
        } catch (failure) {
          toast.error(`${saved.name} saved, but its station didn't change`, {
            description: toPresentedError(failure).message,
          });
        }
      }
      await invalidateCatalog(queryClient, catalog.businessId);
      toast.success(category ? `${saved.name} saved` : `${saved.name} added`);
      f.rebase(draft);
      open = false;
      onSaved?.(saved);
    } catch (failure) {
      f.formError = toPresentedError(failure).message;
    } finally {
      f.busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(28rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 py-5 pr-14">
      <Sheet.Title>{category ? `Edit ${category.name}` : 'New category'}</Sheet.Title>
      <Sheet.Description>
        Categories group items on the menu and become the tabs on your POS.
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
          form.touch(
            (event.target as HTMLElement).closest<HTMLElement>('[data-field]')?.dataset.field,
          )}
      >
        <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-6">
          <FormAlert message={form.formError} />
          <Field.Root required invalid={!!errors.name} data-field="name">
            <Field.Label>Name</Field.Label>
            <Input bind:value={form.draft.name} maxlength={50} autocomplete="off" />
            {#if errors.name}<Field.Error>{errors.name}</Field.Error>{:else}<Field.Description
                >Short works best on the POS: Starters, Mains, Drinks.</Field.Description
              >{/if}
          </Field.Root>
          <Field.Root invalid={!!errors.description} data-field="description">
            <Field.Label
              >Description <span class="font-normal text-muted-foreground">(optional)</span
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
              name={form.draft.name}
              englishDescription={form.draft.description}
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
                <Field.Label>Show on the POS and menu</Field.Label>
                <Field.Description>Turn off to hide every item in it for now.</Field.Description>
              </div>
            </Field.Root>
            <Field.Root orientation="horizontal" class="py-3" data-field="readyToServe">
              <Switch
                bind:checked={
                  () => !form.draft.requiresKitchen, (v) => (form.draft.requiresKitchen = !v)
                }
              />
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label>Ready to serve</Field.Label>
                <Field.Description
                  >Skips the kitchen (e.g. bottled water, packaged snacks). Items are ready as soon
                  as they're ordered. An item can override this.</Field.Description
                >
              </div>
            </Field.Root>
          </div>
          {#if catalog.access.routeStations}
            <Field.Root data-field="station">
              <Field.Label>Kitchen station</Field.Label>
              {#if stations.isError}
                <Field.Description
                  >Couldn't load the stations. {toPresentedError(stations.error).message}</Field.Description
                >
              {:else}
                <!-- No options until the stations load, so the placeholder shows
                     instead of a wrong "No station". -->
                <Select
                  options={stations.isSuccess ? stationOptions : []}
                  value={station}
                  disabled={!stations.isSuccess}
                  placeholder="Loading stations…"
                  onValueChange={(v) => (pickedStation = v)}
                />
                <Field.Description>
                  {#if !form.draft.requiresKitchen}
                    Ready-to-serve items skip every station, so this only applies if you turn that
                    off.
                  {:else if stations.isSuccess && activeStations.length === 0}
                    Made at another counter, like chai or coffee? <a
                      href={settingsHref}
                      class="font-medium text-foreground underline underline-offset-2">Add a station</a
                    >, such as a Tea counter, and its items print there instead of the main kitchen.
                  {:else}
                    Where this category's tickets print. The main kitchen never sees items sent to
                    another station. <a
                      href={settingsHref}
                      class="font-medium text-foreground underline underline-offset-2"
                      >Manage stations</a
                    >
                  {/if}
                </Field.Description>
              {/if}
            </Field.Root>
          {/if}
        </div>
        <Sheet.Footer class="border-t px-6 py-4">
          <Sheet.Close>
            {#snippet child({ props })}<Button {...props} variant="ghost">Cancel</Button>{/snippet}
          </Sheet.Close>
          <Button type="submit" loading={form.busy}>
            {form.busy ? 'Saving…' : category ? 'Save' : 'Add category'}
          </Button>
        </Sheet.Footer>
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>
