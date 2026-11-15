<script lang="ts">
  import LanguageName from '$lib/i18n/LanguageName.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';
  import OptionTranslationFields from './OptionTranslationFields.svelte';
  import {
    conflictVersion,
    createModifierGroup,
    invalidateCatalog,
    isCatalogVersionConflict,
    modifierGroupBody,
    modifierGroupDraft,
    toPresentedError,
    updateModifierGroup,
    withExpectedVersion,
    type ModifierGroup,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { modifierGroupDraftSchema, type ModifierGroupDraft } from '@ocopus/validation';
  import { Button, ConfirmDialog, Field, Input, Sheet, Switch, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import ConflictAlert from './ConflictAlert.svelte';
  import { DraftForm } from './form.svelte';
  import OptionListEditor from './OptionListEditor.svelte';
  import GroupOptionRecipes from './recipe/GroupOptionRecipes.svelte';

  /**
   * Create or edit a library modifier group (CAT-FR-34): the selection rule
   * in plain words, then the options. Min/max are checked against the number
   * of options before anything is sent; existing options keep their ids
   * through renames, reprices and reorders (CAT-FR-16).
   */
  interface Props {
    catalog: CatalogPage;
    open: boolean;
    group: ModifierGroup | null;
  }

  let { catalog, open = $bindable(), group }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const form = $derived(
    open
      ? new DraftForm<ModifierGroupDraft>(modifierGroupDraft(group), modifierGroupDraftSchema)
      : null,
  );
  let formRef = $state<HTMLFormElement | null>(null);
  let optionRecipes = $state<GroupOptionRecipes | null>(null);
  let discardOpen = $state(false);

  function summary(d: ModifierGroupDraft): string {
    const n = d.options.length;
    if (!d.multiSelect)
      return d.required ? m.catalog_grp_summary_exactly_one() : m.catalog_grp_summary_may_one();
    const max = d.maxSelections.trim() === '' ? n : Number(d.maxSelections);
    const min = d.minSelections.trim() === '' ? 0 : Number(d.minSelections);
    if (min > 0) return m.catalog_grp_summary_between({ min, max });
    return m.catalog_grp_summary_up_to({ max });
  }

  // CAT-3: someone else saved this group since the sheet opened (409).
  let conflict = $state<{ currentVersion: number | null } | null>(null);
  $effect(() => {
    if (open) conflict = null;
  });

  /**
   * Their version, in place: the group comes from the live groups query, so
   * the refetch rebuilds this form from it (dropping this edit).
   */
  async function reloadLatest() {
    conflict = null;
    await invalidateCatalog(queryClient, catalog.businessId);
  }

  /** Save this edit over theirs on purpose (at the version the server reported). */
  function keepMyEdit() {
    const version = conflict?.currentVersion ?? null;
    conflict = null;
    void save(version);
  }

  /** `overVersion`: save over a newer group on purpose; absent: the version it opened at. */
  async function save(overVersion?: number | null) {
    // The sheet closes on success and drops its form; keep this one.
    const f = form;
    if (!f || !f.validate(formRef)) return;
    f.busy = true;
    f.formError = null;
    conflict = null;
    try {
      const body = modifierGroupBody(f.snapshot());
      const saved = group
        ? await updateModifierGroup(
            client,
            catalog.businessId,
            group.id,
            withExpectedVersion(body, overVersion === undefined ? group.version : overVersion),
          )
        : await createModifierGroup(client, catalog.businessId, body);
      await invalidateCatalog(queryClient, catalog.businessId);
      // Option recipes (inventory on) save after the group, per option.
      const recipeError = (await optionRecipes?.save()) ?? null;
      if (recipeError) {
        f.formError = m.catalog_grp_saved_but({ reason: recipeError });
        return;
      }
      toast.success(
        group
          ? m.catalog_item_saved_toast({ name: saved.name })
          : m.catalog_item_added_toast({ name: saved.name }),
      );
      open = false;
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

<Sheet.Root
  bind:open={
    () => open,
    (v) => {
      // Unsaved option recipes: ask before they're dropped.
      if (!v && optionRecipes?.isDirty()) {
        discardOpen = true;
        return;
      }
      open = v;
    }
  }
>
  <Sheet.Content side="right" class="flex w-[min(36rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 py-5 pr-14">
      <Sheet.Title
        >{group ? m.catalog_edit_named({ name: group.name }) : m.catalog_grp_new()}</Sheet.Title
      >
      <Sheet.Description>
        {m.catalog_grp_sheet_desc()}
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
        <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-6">
          {#if conflict}
            <ConflictAlert
              busy={form.busy}
              onReload={() => void reloadLatest()}
              onKeep={keepMyEdit}
            />
          {/if}
          <FormAlert message={form.formError} />
          <Field.Root required invalid={!!errors.name} data-field="name">
            <Field.Label>{m.common_name()}</Field.Label>
            <Input bind:value={form.draft.name} maxlength={100} autocomplete="off" />
            {#if errors.name}<Field.Error>{errors.name}</Field.Error>{:else}<Field.Description
                >{m.catalog_grp_name_hint()}</Field.Description
              >{/if}
          </Field.Root>

          <fieldset class="flex flex-col gap-4">
            <legend class="mb-1 text-sm font-medium">{m.catalog_grp_rule()}</legend>
            <div class="flex flex-col divide-y border-y">
              <Field.Root orientation="horizontal" class="py-3">
                <Switch bind:checked={form.draft.required} />
                <Field.Label>{m.catalog_grp_required()}</Field.Label>
              </Field.Root>
              <Field.Root orientation="horizontal" class="py-3">
                <Switch bind:checked={form.draft.multiSelect} />
                <Field.Label>{m.catalog_grp_multi()}</Field.Label>
              </Field.Root>
            </div>
            {#if form.draft.multiSelect}
              <div class="grid grid-cols-2 gap-4">
                <Field.Root invalid={!!errors.minSelections} data-field="minSelections">
                  <Field.Label>{m.catalog_grp_at_least()}</Field.Label>
                  <Input
                    bind:value={form.draft.minSelections}
                    inputmode="numeric"
                    class="tabular-nums"
                  />
                  {#if errors.minSelections}<Field.Error>{errors.minSelections}</Field.Error>{/if}
                </Field.Root>
                <Field.Root invalid={!!errors.maxSelections} data-field="maxSelections">
                  <Field.Label>{m.catalog_grp_at_most()}</Field.Label>
                  <Input
                    bind:value={form.draft.maxSelections}
                    inputmode="numeric"
                    placeholder={m.catalog_grp_any()}
                    class="tabular-nums"
                  />
                  {#if errors.maxSelections}<Field.Error>{errors.maxSelections}</Field.Error
                    >{:else}<Field.Description>{m.catalog_grp_no_limit()}</Field.Description>{/if}
                </Field.Root>
              </div>
            {/if}
            <p class="text-sm text-muted-foreground" aria-live="polite">
              {summary(form.draft)}
            </p>
          </fieldset>

          <div class="flex flex-col gap-2" data-field="options">
            <h3 class="text-sm font-medium">{m.catalog_item_options()}</h3>
            <OptionListEditor
              label={m.catalog_item_options()}
              bind:options={form.draft.options}
              currency={catalog.currency}
              pickOne={!form.draft.multiSelect}
              errors={form.errorsUnder('options')}
              addLabel={m.catalog_add_option()}
              example={m.catalog_example_butter_naan()}
            />
          </div>
          <!-- i18n PR 4: the group and its options in Hindi and Marathi. -->
          <section class="flex flex-col gap-3" aria-labelledby="group-languages">
            <div>
              <h3 id="group-languages" class="text-sm font-medium">{m.catalog_tr_title()}</h3>
              <p class="text-sm text-muted-foreground">{m.catalog_tr_item_hint()}</p>
            </div>
            {#each ['hi', 'mr'] as const as locale (locale)}
              <Field.Root data-field={`translations.${locale}`}>
                <Field.Label
                  ><LanguageName
                    text={m.catalog_tr_group_name({ language: slot('language') })}
                    {locale}
                  /></Field.Label
                >
                <Input
                  lang={locale}
                  bind:value={
                    () => form.draft.translations?.[locale] ?? '',
                    (v) => (form.draft.translations = { ...form.draft.translations, [locale]: v })
                  }
                  maxlength={100}
                  placeholder={locale === 'hi'
                    ? m.catalog_tr_name_placeholder_hi()
                    : m.catalog_tr_name_placeholder_mr()}
                  autocomplete="off"
                />
              </Field.Root>
            {/each}
            <OptionTranslationFields
              lists={[{ label: m.catalog_tr_option_col(), options: form.draft.options }]}
            />
          </section>
          {#if catalog.stock && group}
            <GroupOptionRecipes bind:this={optionRecipes} {catalog} {group} />
          {/if}
        </div>
        <Sheet.Footer class="border-t px-6 py-4">
          <Sheet.Close>
            {#snippet child({ props })}<Button {...props} variant="ghost"
                >{m.common_cancel()}</Button
              >{/snippet}
          </Sheet.Close>
          <Button type="submit" loading={form.busy}>
            {form.busy ? m.common_saving() : group ? m.common_save() : m.catalog_grp_add()}
          </Button>
        </Sheet.Footer>
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>

<ConfirmDialog
  bind:open={discardOpen}
  title={m.catalog_grp_discard_title()}
  description={m.catalog_grp_discard_desc()}
  confirmLabel={m.common_discard()}
  cancelLabel={m.catalog_keep_editing()}
  tone="destructive"
  onConfirm={() => {
    discardOpen = false;
    open = false;
  }}
/>
