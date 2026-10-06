<script lang="ts">
  import {
    categoryBody,
    categoryDraft,
    categoryPatch,
    createCatalogCategory,
    invalidateCatalog,
    toPresentedError,
    updateCatalogCategory,
    type CatalogCategory,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { categoryDraftSchema, type CategoryDraft } from '@ocopus/validation';
  import { Button, Field, Input, Sheet, Switch, Textarea, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { DraftForm } from './form.svelte';

  /**
   * Create or edit a category in a side sheet (CAT-FR-30): the list stays in
   * view behind it. One schema for both paths; the sheet stays open with the
   * input intact when the server refuses (CAT-FR-39).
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

  // A fresh form each time the sheet opens on a record.
  const form = $derived(
    open ? new DraftForm<CategoryDraft>(categoryDraft(category), categoryDraftSchema) : null,
  );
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
          <div class="flex flex-col divide-y border-y">
            <Field.Root orientation="horizontal" class="py-3">
              <Switch bind:checked={form.draft.isActive} />
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label>Show on the POS and menu</Field.Label>
                <Field.Description>Turn off to hide every item in it for now.</Field.Description>
              </div>
            </Field.Root>
            <Field.Root orientation="horizontal" class="py-3">
              <Switch bind:checked={form.draft.requiresKitchen} />
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label>Send to the kitchen</Field.Label>
                <Field.Description
                  >Off for things served at the counter, such as bottled drinks.</Field.Description
                >
              </div>
            </Field.Root>
          </div>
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
