<script lang="ts">
  import LanguageName from '$lib/i18n/LanguageName.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';
  import OptionTranslationFields from './OptionTranslationFields.svelte';
  import {
    createModifierGroup,
    invalidateCatalog,
    modifierGroupBody,
    modifierGroupDraft,
    toPresentedError,
    updateModifierGroup,
    type ModifierGroup,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { modifierGroupDraftSchema, type ModifierGroupDraft } from '@ocopus/validation';
  import { Button, ConfirmDialog, Field, Input, Sheet, Switch, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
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
      return d.required ? 'Guests must pick exactly one.' : 'Guests may pick one.';
    const max = d.maxSelections.trim() === '' ? n : Number(d.maxSelections);
    const min = d.minSelections.trim() === '' ? 0 : Number(d.minSelections);
    if (min > 0) return `Guests pick between ${min} and ${max}.`;
    return `Guests may pick up to ${max}.`;
  }

  async function save() {
    // The sheet closes on success and drops its form; keep this one.
    const f = form;
    if (!f || !f.validate(formRef)) return;
    f.busy = true;
    f.formError = null;
    try {
      const body = modifierGroupBody(f.snapshot());
      const saved = group
        ? await updateModifierGroup(client, catalog.businessId, group.id, body)
        : await createModifierGroup(client, catalog.businessId, body);
      await invalidateCatalog(queryClient, catalog.businessId);
      // Option recipes (inventory on) save after the group, per option.
      const recipeError = (await optionRecipes?.save()) ?? null;
      if (recipeError) {
        f.formError = `The group saved, but: ${recipeError}`;
        return;
      }
      toast.success(group ? `${saved.name} saved` : `${saved.name} added`);
      open = false;
    } catch (failure) {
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
      <Sheet.Title>{group ? `Edit ${group.name}` : 'New modifier group'}</Sheet.Title>
      <Sheet.Description>
        A set of choices you can attach to many items, such as breads or sauces.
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
          <FormAlert message={form.formError} />
          <Field.Root required invalid={!!errors.name} data-field="name">
            <Field.Label>Name</Field.Label>
            <Input bind:value={form.draft.name} maxlength={100} autocomplete="off" />
            {#if errors.name}<Field.Error>{errors.name}</Field.Error>{:else}<Field.Description
                >Guests see it as the question: Choose your bread.</Field.Description
              >{/if}
          </Field.Root>

          <fieldset class="flex flex-col gap-4">
            <legend class="mb-1 text-sm font-medium">Rule</legend>
            <div class="flex flex-col divide-y border-y">
              <Field.Root orientation="horizontal" class="py-3">
                <Switch bind:checked={form.draft.required} />
                <Field.Label>Guests must choose</Field.Label>
              </Field.Root>
              <Field.Root orientation="horizontal" class="py-3">
                <Switch bind:checked={form.draft.multiSelect} />
                <Field.Label>Guests can pick more than one</Field.Label>
              </Field.Root>
            </div>
            {#if form.draft.multiSelect}
              <div class="grid grid-cols-2 gap-4">
                <Field.Root invalid={!!errors.minSelections} data-field="minSelections">
                  <Field.Label>At least</Field.Label>
                  <Input
                    bind:value={form.draft.minSelections}
                    inputmode="numeric"
                    class="tabular-nums"
                  />
                  {#if errors.minSelections}<Field.Error>{errors.minSelections}</Field.Error>{/if}
                </Field.Root>
                <Field.Root invalid={!!errors.maxSelections} data-field="maxSelections">
                  <Field.Label>At most</Field.Label>
                  <Input
                    bind:value={form.draft.maxSelections}
                    inputmode="numeric"
                    placeholder="Any"
                    class="tabular-nums"
                  />
                  {#if errors.maxSelections}<Field.Error>{errors.maxSelections}</Field.Error
                    >{:else}<Field.Description>Empty means no limit.</Field.Description>{/if}
                </Field.Root>
              </div>
            {/if}
            <p class="text-sm text-muted-foreground" aria-live="polite">
              {summary(form.draft)}
            </p>
          </fieldset>

          <div class="flex flex-col gap-2" data-field="options">
            <h3 class="text-sm font-medium">Options</h3>
            <OptionListEditor
              label="Options"
              bind:options={form.draft.options}
              currency={catalog.currency}
              pickOne={!form.draft.multiSelect}
              errors={form.errorsUnder('options')}
              addLabel="Add option"
              example="Butter naan"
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
                  ><LanguageName text={m.catalog_tr_group_name({ language: slot('language') })} {locale} /></Field.Label
                >
                <Input
                  lang={locale}
                  bind:value={
                    () => form.draft.translations?.[locale] ?? '',
                    (v) => (form.draft.translations = { ...form.draft.translations, [locale]: v })
                  }
                  maxlength={100}
                  placeholder={form.draft.name}
                  autocomplete="off"
                />
              </Field.Root>
            {/each}
            <OptionTranslationFields lists={[{ label: m.catalog_tr_option_col(), options: form.draft.options }]} />
          </section>
          {#if catalog.stock && group}
            <GroupOptionRecipes bind:this={optionRecipes} {catalog} {group} />
          {/if}
        </div>
        <Sheet.Footer class="border-t px-6 py-4">
          <Sheet.Close>
            {#snippet child({ props })}<Button {...props} variant="ghost">Cancel</Button>{/snippet}
          </Sheet.Close>
          <Button type="submit" loading={form.busy}>
            {form.busy ? 'Saving…' : group ? 'Save' : 'Add group'}
          </Button>
        </Sheet.Footer>
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>

<ConfirmDialog
  bind:open={discardOpen}
  title="Discard the option recipe changes?"
  description="The stock you set for this group's options hasn't been saved."
  confirmLabel="Discard"
  cancelLabel="Keep editing"
  tone="destructive"
  onConfirm={() => {
    discardOpen = false;
    open = false;
  }}
/>
