<script lang="ts">
  import { browser } from '$app/environment';
  import {
    catalogKeys,
    createCatalogItem,
    createItemBody,
    deleteCatalogItem,
    droppedFields,
    fetchCatalogItems,
    formatMoney,
    invalidateCatalog,
    lookupBarcode,
    toPresentedError,
    updateCatalogItem,
    updateItemPatch,
    type CatalogCategory,
    type CatalogItem,
    type ModifierGroup,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import type { MenuItemDraft } from '@ocopus/validation';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    Combobox,
    Field,
    IconButton,
    Input,
    MoneyInput,
    RadioGroup,
    ReorderList,
    Select,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { beforeNavigate, goto } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { settleItems } from './cache';
  import type { DraftForm } from './form.svelte';
  import ImageField from './ImageField.svelte';
  import OptionListEditor from './OptionListEditor.svelte';
  import OptionTranslationFields from './OptionTranslationFields.svelte';
  import TextTranslationFields from './TextTranslationFields.svelte';
  import { m } from '@ocopus/i18n/messages';
  import RecipeSection from './recipe/RecipeSection.svelte';

  /**
   * The item editor (PRD 08 §5.3), one page for create and edit: settings-style
   * sections (label column, fields beside it, hairlines between), a sticky
   * save bar, and one shared schema for both paths (CAT-FR-10). Edits send a
   * diff with `null` for cleared fields (CAT-FR-12); the response is checked
   * against what was sent, so a field the server drops is reported, never
   * passed off as saved (CAT-FR-11).
   */
  interface Props {
    catalog: CatalogPage;
    form: DraftForm<MenuItemDraft>;
    /** The item being edited; `null` when creating. */
    item: CatalogItem | null;
    categories: readonly CatalogCategory[];
    /** The library, when items can link groups (BE-43); `null` hides the section. */
    modifierGroups: readonly ModifierGroup[] | null;
    /** The business's default GST rate, when known. */
    defaultTaxRate: number | null;
    /** Fields a previous save didn't keep (shown as an error). */
    dropped?: readonly string[];
    /** The item was created but its recipe save failed (kept on screen, not a toast). */
    recipeUnsaved?: string | null;
    /** Ids that still exist, to flag combo parts deleted elsewhere; null = unknown. */
    knownItemIds?: ReadonlySet<string> | null;
  }

  let {
    catalog,
    form,
    item,
    categories,
    modifierGroups,
    defaultTaxRate,
    dropped = [],
    recipeUnsaved = null,
    knownItemIds = null,
  }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const access = $derived(catalog.access);
  const readOnly = $derived(!access.editItems);
  const d = $derived(form.draft);
  const errors = $derived(form.errors);
  let formRef = $state<HTMLFormElement | null>(null);
  let uploading = $state(false);
  let deleteOpen = $state(false);
  // Inventory on (D24): the Recipe section, saved after the item.
  let recipeSection = $state<RecipeSection | null>(null);
  const recipeDirty = () => recipeSection?.isDirty() ?? false;

  // Ready to serve (no kitchen): the item follows its category unless it
  // overrides it either way. The inherit option says what it inherits.
  const categoryReady = $derived(
    categories.find((c) => c.id === d.categoryId)?.requiresKitchen === false,
  );
  const kitchenOptions = $derived([
    {
      value: 'inherit',
      label: 'Same as its category',
      description: d.categoryId
        ? categoryReady
          ? 'Ready to serve, like the rest of the category.'
          : 'Goes to the kitchen, like the rest of the category.'
        : 'Follows the category you choose.',
    },
    {
      value: 'ready',
      label: 'Ready to serve',
      description: 'Skips the kitchen (e.g. bottled water, packaged snacks).',
    },
    {
      value: 'prep',
      label: 'Needs the kitchen',
      description: 'Always on the kitchen ticket and screen.',
    },
  ]);

  const categoryOptions = $derived(
    categories.map((c) => ({
      value: c.id,
      label: c.name,
      hint: c.isActive ? undefined : 'Hidden from POS',
    })),
  );

  // ── Rate in effect (CAT-FR-18): never computes the CGST/SGST split ─────
  const rateInEffect = $derived.by(() => {
    const custom = d.customTaxRate.trim();
    if (custom !== '' && /^\d+(\.\d{1,2})?$/.test(custom)) return `${custom}% GST on this item`;
    return defaultTaxRate === null || defaultTaxRate <= 0
      ? 'No GST yet: the business has no GST rate set up.'
      : `${defaultTaxRate}% GST, the business rate`;
  });

  // ── Barcode (CAT-FR-19): warn on a duplicate before saving ─────────────
  async function checkBarcode(): Promise<boolean> {
    const code = d.barcode.trim();
    if (!code || code === (item?.barcode ?? '')) return true;
    try {
      const owner = await lookupBarcode(client, catalog.businessId, code);
      if (owner && owner.id !== item?.id) {
        form.setServerError('barcode', `Already used by ${owner.name}.`);
        return false;
      }
    } catch {
      // The lookup is a courtesy; the server still enforces uniqueness (CAT-33).
    }
    return true;
  }

  // ── Combo picker: paged, server-searched when the API can ──────────────
  let comboQuery = $state('');
  const comboCandidates = createQuery(() => ({
    queryKey: catalogKeys.items(catalog.businessId, {
      limit: 100,
      offset: 0,
      ...(comboQuery ? { q: comboQuery } : {}),
    }),
    queryFn: () =>
      fetchCatalogItems(client, catalog.businessId, {
        limit: 100,
        offset: 0,
        ...(comboQuery ? { q: comboQuery } : {}),
      }),
    enabled: browser && d.isCombo && !readOnly,
  }));
  const comboOptions = $derived(
    (comboCandidates.data?.items ?? [])
      .filter((i) => i.id !== item?.id && !d.comboComponents.some((c) => c.menuItemId === i.id))
      .map((i) => ({ value: i.id, label: i.name, hint: formatMoney(i.price, catalog.currency) })),
  );
  let comboPick = $state('');
  function addComponent(id: string) {
    const picked = comboCandidates.data?.items.find((i) => i.id === id);
    if (!picked) return;
    d.comboComponents.push({ menuItemId: picked.id, name: picked.name, quantity: '1' });
    comboPick = '';
  }

  // ── Linked modifier groups (BE-43), ordered ────────────────────────────
  const groupsById = $derived(new Map((modifierGroups ?? []).map((g) => [g.id, g])));
  const unlinkedGroups = $derived(
    (modifierGroups ?? [])
      .filter((g) => !d.modifierGroupIds.includes(g.id))
      .map((g) => ({ value: g.id, label: g.name, hint: ruleText(g) })),
  );
  let groupPick = $state('');
  function ruleText(g: ModifierGroup): string {
    const n = g.options.length;
    if (!g.multiSelect) return g.required ? 'Pick 1, required' : 'Pick up to 1';
    const max = g.maxSelections ?? n;
    const min = g.minSelections;
    return min > 0 ? `Pick ${min}–${max}` : `Pick up to ${max}`;
  }

  // ── Removals: plain text rows ──────────────────────────────────────────
  let removalText = $state('');
  function addRemoval() {
    const value = removalText.trim();
    if (!value || d.modifiers.removals.includes(value)) return;
    d.modifiers.removals.push(value);
    removalText = '';
  }

  // ── Save ───────────────────────────────────────────────────────────────
  const flags = $derived({ modifierGroups: access.linkModifierGroups });

  const isDeleted = (id: string) => knownItemIds !== null && !knownItemIds.has(id);

  async function save() {
    form.formError = null;
    for (const c of d.comboComponents) if (isDeleted(c.menuItemId)) c.deleted = true;
    const recipeOk = recipeSection?.validate() ?? true;
    if (!form.validate(formRef) || !recipeOk) {
      if (!recipeOk) form.formError = 'Check the recipe rows marked in red.';
      return;
    }
    if (!(await checkBarcode())) {
      form.validate(formRef);
      return;
    }
    form.busy = true;
    try {
      const draft = form.snapshot();
      if (item) {
        const patch = updateItemPatch(form.original, draft, flags);
        if (Object.keys(patch).length === 0 && !recipeDirty()) {
          form.rebase(draft);
          return;
        }
        let name = item.name;
        let lost: string[] = [];
        if (Object.keys(patch).length > 0) {
          const saved = await updateCatalogItem(client, catalog.businessId, item.id, patch);
          await settleItems(queryClient, catalog.businessId, [saved]);
          lost = droppedFields(patch, saved);
          name = saved.name;
        }
        form.rebase(draft);
        const recipeError = await recipeSection?.save(item.id);
        if (lost.length > 0) {
          form.formError = `Saved, but these weren't stored: ${lost.join(', ')}. Try again or contact support.`;
        } else if (recipeError) {
          form.formError = recipeError;
        } else {
          toast.success(`${name} saved`);
        }
      } else {
        const body = createItemBody(draft, flags);
        const saved = await createCatalogItem(client, catalog.businessId, body);
        await settleItems(queryClient, catalog.businessId, [saved]);
        const lost = droppedFields(body, saved);
        form.rebase(draft);
        const recipeError = await recipeSection?.save(saved.id);
        // The item exists now, so the page moves to it; a failed recipe save
        // stays on screen there (with the reason) rather than a passing toast.
        const query = [
          ...(lost.length ? [`dropped=${encodeURIComponent(lost.join(','))}`] : []),
          ...(recipeError ? [`recipe=${encodeURIComponent(recipeError)}`] : []),
        ]
          .join('&')
          .replace(/^(?=.)/, '?');
        if (!lost.length && !recipeError) toast.success(`${saved.name} added`);
        await goto(`${catalog.base}/items/${saved.id}${query}`, { replaceState: true });
      }
    } catch (failure) {
      const presented = toPresentedError(failure);
      if (presented.status === 409 && /barcode/i.test(presented.message)) {
        form.setServerError('barcode', presented.message);
      } else {
        form.formError = presented.message;
      }
    } finally {
      form.busy = false;
    }
  }

  async function remove() {
    if (!item) return;
    await deleteCatalogItem(client, catalog.businessId, item.id);
    form.rebase(form.snapshot());
    await invalidateCatalog(queryClient, catalog.businessId);
    toast.success(`${item.name} deleted`);
    await goto(`${catalog.base}/items`);
  }

  // Leaving with unsaved changes asks first (account-area brief §4).
  beforeNavigate((navigation) => {
    if ((form.dirty || recipeDirty()) && !form.busy && !readOnly && navigation.type !== 'leave') {
      if (!confirm('Discard your unsaved changes?')) navigation.cancel();
    }
  });
</script>

<form
  bind:this={formRef}
  novalidate
  class="flex flex-col"
  onsubmit={(event) => {
    event.preventDefault();
    void save();
  }}
  onfocusout={(event) =>
    form.touch((event.target as HTMLElement).closest<HTMLElement>('[data-field]')?.dataset.field)}
>
  {#if dropped.length > 0}
    <Alert tone="destructive" title="Some fields weren't stored" class="mb-6">
      Saved, but these weren't stored: {dropped.join(', ')}. Edit them again or contact support.
    </Alert>
  {/if}
  {#if recipeUnsaved}
    <Alert tone="destructive" title="The item was added, but its recipe wasn't saved" class="mb-6">
      {recipeUnsaved} Add the ingredients again in Recipe and save.
    </Alert>
  {/if}
  <div class="mb-6 empty:hidden"><FormAlert message={form.formError} /></div>

  <fieldset disabled={readOnly || form.busy} class="contents">
    <SettingsSection
      id="item-basics"
      title="Basics"
      description="What guests and staff see on the POS, the bill and your online menu."
    >
      <Field.Root required invalid={!!errors.name} data-field="name">
        <Field.Label>Name</Field.Label>
        <Input bind:value={d.name} maxlength={100} autocomplete="off" />
        {#if errors.name}<Field.Error>{errors.name}</Field.Error>{/if}
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root required invalid={!!errors.categoryId} data-field="categoryId">
          <Field.Label>Category</Field.Label>
          <Select
            options={categoryOptions}
            bind:value={d.categoryId}
            placeholder="Choose a category"
            disabled={readOnly}
          />
          {#if errors.categoryId}<Field.Error>{errors.categoryId}</Field.Error>{/if}
        </Field.Root>
        <Field.Root required invalid={!!errors.price} data-field="price">
          <Field.Label>Price</Field.Label>
          <MoneyInput bind:value={d.price} currency={catalog.currency} disabled={readOnly} />
          {#if errors.price}<Field.Error>{errors.price}</Field.Error>{:else}<Field.Description
              >Before tax. 0 is allowed for a free item.</Field.Description
            >{/if}
        </Field.Root>
      </div>
      <Field.Root invalid={!!errors.description} data-field="description">
        <Field.Label
          >Description <span class="font-normal text-muted-foreground">(optional)</span
          ></Field.Label
        >
        <Textarea bind:value={d.description} rows={3} maxlength={500} />
        {#if errors.description}<Field.Error>{errors.description}</Field.Error>{/if}
      </Field.Root>
    </SettingsSection>

    <SettingsSection
      id="item-food"
      title="Food type"
      description="The veg or non-veg mark printed beside the name, as the FSSAI rules ask."
    >
      <RadioGroup
        aria-label="Food type"
        value={d.foodType}
        onValueChange={(v) => (d.foodType = v as MenuItemDraft['foodType'])}
        disabled={readOnly}
        options={[
          { value: 'veg', label: 'Veg', description: 'Green dot' },
          { value: 'non_veg', label: 'Non-veg', description: 'Brown triangle' },
          { value: 'unmarked', label: 'Not marked', description: 'Drinks, packaged goods' },
        ]}
      />
      <div class="flex flex-wrap gap-x-8 gap-y-3">
        <Field.Root orientation="horizontal">
          <Checkbox bind:checked={d.isVegan} />
          <Field.Label>Vegan</Field.Label>
        </Field.Root>
        <Field.Root orientation="horizontal">
          <Checkbox bind:checked={d.isGlutenFree} />
          <Field.Label>Gluten-free</Field.Label>
        </Field.Root>
      </div>
    </SettingsSection>

    <SettingsSection
      id="item-photo"
      title="Photo"
      description="Shown on your online menu and the POS tile. Square photos look best."
    >
      <ImageField
        bind:value={d.image}
        name={d.name}
        disabled={readOnly}
        onBusy={(b) => (uploading = b)}
      />
    </SettingsSection>

    <SettingsSection
      id="item-options"
      title="Options"
      description="Choices for this item only. Prices are added to the item price."
    >
      <div class="flex flex-col gap-1.5" data-field="modifiers.sizes">
        <h3 class="text-sm font-medium">Sizes</h3>
        <p class="text-sm text-muted-foreground">Guests pick one, such as Half or Full.</p>
        <OptionListEditor
          label="Sizes"
          bind:options={d.modifiers.sizes}
          currency={catalog.currency}
          pickOne
          errors={form.errorsUnder('modifiers.sizes')}
          disabled={readOnly}
          addLabel="Add size"
          example="Full"
        />
      </div>
      <div class="flex flex-col gap-1.5 border-t pt-5" data-field="modifiers.addOns">
        <h3 class="text-sm font-medium">Add-ons</h3>
        <p class="text-sm text-muted-foreground">Guests pick any, such as extra cheese.</p>
        <OptionListEditor
          label="Add-ons"
          bind:options={d.modifiers.addOns}
          currency={catalog.currency}
          errors={form.errorsUnder('modifiers.addOns')}
          disabled={readOnly}
          addLabel="Add add-on"
          example="Extra cheese"
        />
      </div>
      <div class="flex flex-col gap-1.5 border-t pt-5" data-field="modifiers.spiceLevels">
        <h3 class="text-sm font-medium">Spice levels</h3>
        <p class="text-sm text-muted-foreground">Guests pick one; usually free.</p>
        <OptionListEditor
          label="Spice levels"
          bind:options={d.modifiers.spiceLevels}
          currency={catalog.currency}
          pickOne
          errors={form.errorsUnder('modifiers.spiceLevels')}
          disabled={readOnly}
          addLabel="Add spice level"
          example="Medium"
        />
      </div>
      <div class="flex flex-col gap-2 border-t pt-5">
        <h3 class="text-sm font-medium" id="removals-title">Can be left out</h3>
        {#if d.modifiers.removals.length > 0}
          <ul class="flex flex-wrap gap-2" aria-labelledby="removals-title">
            {#each d.modifiers.removals as removal, i (removal)}
              <li>
                <Badge tone="outline" class="h-8 gap-1 pr-1 pl-3 text-sm font-normal">
                  {removal}
                  {#if !readOnly}
                    <IconButton
                      icon="close"
                      size="sm"
                      label="Remove {removal}"
                      class="size-6"
                      onclick={() => d.modifiers.removals.splice(i, 1)}
                    />
                  {/if}
                </Badge>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="text-sm text-muted-foreground">Nothing yet, such as onion or garlic.</p>
        {/if}
        {#if !readOnly}
          <div class="flex max-w-sm gap-2">
            <Field.Root class="flex-1">
              <Field.Label class="sr-only">Ingredient that can be left out</Field.Label>
              <Input
                bind:value={removalText}
                placeholder="Onion"
                maxlength={100}
                onkeydown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addRemoval();
                  }
                }}
              />
            </Field.Root>
            <Button variant="outline" onclick={addRemoval}>Add</Button>
          </div>
        {/if}
      </div>
    </SettingsSection>

    <!-- i18n PR 4: the multilingual menu (names only; prices untouched). -->
    <SettingsSection
      id="item-languages"
      title={m.catalog_tr_title()}
      description={m.catalog_tr_item_hint()}
    >
      <TextTranslationFields
        bind:value={d.translations}
        name={d.name}
        englishDescription={d.description}
        nameMax={100}
        descriptionMax={500}
        description
        errors={form.errorsUnder('translations')}
        disabled={readOnly}
      />
      <OptionTranslationFields
        lists={[
          { label: m.pos_mod_size(), options: d.modifiers.sizes },
          { label: m.pos_mod_addons(), options: d.modifiers.addOns },
          { label: m.pos_mod_spice(), options: d.modifiers.spiceLevels },
        ]}
        disabled={readOnly}
      />
    </SettingsSection>

    {#if catalog.stock}
      <RecipeSection bind:this={recipeSection} {catalog} {item} />
    {/if}

    {#if modifierGroups}
      <SettingsSection
        id="item-groups"
        title="Modifier groups"
        description="Shared choices from your library, asked in this order at the POS and online."
      >
        {#if d.modifierGroupIds.length > 0}
          <ReorderList
            items={d.modifierGroupIds}
            key={(id) => id}
            label={(id) => groupsById.get(id)?.name ?? 'Deleted group'}
            onReorder={(next) => (d.modifierGroupIds = next)}
            listLabel="Linked modifier groups"
            disabled={readOnly}
          >
            {#snippet row({ item: groupId, index, handle })}
              {@const group = groupsById.get(groupId)}
              <div class="flex min-h-14 items-center gap-3 py-1.5">
                {@render handle()}
                <span class="w-5 text-sm text-muted-foreground tabular-nums">{index + 1}</span>
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm font-medium">{group?.name ?? 'Deleted group'}</span>
                  <span class="text-xs text-muted-foreground"
                    >{group
                      ? `${ruleText(group)} · ${group.options.length} options`
                      : 'Remove it to save'}</span
                  >
                </div>
                {#if !readOnly}
                  <IconButton
                    icon="close"
                    label="Unlink {group?.name ?? 'deleted group'}"
                    onclick={() =>
                      (d.modifierGroupIds = d.modifierGroupIds.filter((g) => g !== groupId))}
                  />
                {/if}
              </div>
            {/snippet}
          </ReorderList>
        {:else}
          <p class="text-sm text-muted-foreground">No groups linked.</p>
        {/if}
        {#if !readOnly && unlinkedGroups.length > 0}
          <Field.Root class="max-w-sm">
            <Field.Label>Link a group</Field.Label>
            <Select
              options={unlinkedGroups}
              bind:value={groupPick}
              placeholder="Choose a group"
              onValueChange={(v) => {
                if (v) d.modifierGroupIds = [...d.modifierGroupIds, v];
                groupPick = '';
              }}
            />
          </Field.Root>
        {/if}
      </SettingsSection>
    {/if}

    <SettingsSection
      id="item-combo"
      title="Combo"
      description="Sell several items together at one price. Each part still goes to the kitchen."
    >
      <Field.Root orientation="horizontal">
        <Switch bind:checked={d.isCombo} />
        <Field.Label>This item is a combo</Field.Label>
      </Field.Root>
      {#if d.isCombo}
        <div class="flex flex-col gap-3" data-field="comboComponents">
          {#if d.comboComponents.length > 0}
            <ul class="divide-y border-y" aria-label="Combo items">
              {#each d.comboComponents as component, i (component.menuItemId)}
                {@const qtyError = errors[`comboComponents.${i}.quantity`]}
                {@const idError = errors[`comboComponents.${i}.menuItemId`]}
                <li class="flex flex-wrap items-center gap-3 py-2">
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm font-medium">{component.name}</span>
                    {#if component.deleted || isDeleted(component.menuItemId)}<span
                        class="text-xs text-destructive">Deleted item</span
                      >{/if}
                    {#if idError}<span class="text-xs text-destructive" role="alert">{idError}</span
                      >{/if}
                  </div>
                  <Field.Root invalid={!!qtyError} class="w-24 gap-1">
                    <Field.Label class="sr-only">Quantity of {component.name}</Field.Label>
                    <Input
                      inputmode="numeric"
                      bind:value={component.quantity}
                      class="text-right tabular-nums"
                    />
                    {#if qtyError}<Field.Error>{qtyError}</Field.Error>{/if}
                  </Field.Root>
                  {#if !readOnly}
                    <IconButton
                      icon="trash"
                      label="Remove {component.name}"
                      onclick={() => d.comboComponents.splice(i, 1)}
                    />
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
          {#if errors.comboComponents}<p class="text-sm text-destructive" role="alert">
              {errors.comboComponents}
            </p>{/if}
          {#if !readOnly}
            <Field.Root class="max-w-sm">
              <Field.Label>Add an item</Field.Label>
              <Combobox
                options={comboOptions}
                bind:value={comboPick}
                placeholder="Search your menu"
                emptyText={comboCandidates.isPending ? 'Loading…' : 'No items'}
                onSearch={access.search ? (q) => (comboQuery = q.trim()) : undefined}
                onValueChange={(v) => v && addComponent(v)}
              />
            </Field.Root>
          {/if}
        </div>
      {/if}
    </SettingsSection>

    <SettingsSection
      id="item-tax"
      title="Tax"
      description="GST for this item. The bill splits it into CGST and SGST or IGST."
    >
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!errors.taxCode} data-field="taxCode">
          <Field.Label
            >HSN/SAC code <span class="font-normal text-muted-foreground">(optional)</span
            ></Field.Label
          >
          <Input bind:value={d.taxCode} inputmode="numeric" maxlength={8} class="tabular-nums" />
          {#if errors.taxCode}<Field.Error>{errors.taxCode}</Field.Error>{:else}<Field.Description
              >Restaurant service is usually 996331.</Field.Description
            >{/if}
        </Field.Root>
        <Field.Root invalid={!!errors.customTaxRate} data-field="customTaxRate">
          <Field.Label
            >GST rate (%) <span class="font-normal text-muted-foreground">(optional)</span
            ></Field.Label
          >
          <Input bind:value={d.customTaxRate} inputmode="decimal" class="tabular-nums" />
          {#if errors.customTaxRate}<Field.Error>{errors.customTaxRate}</Field.Error
            >{:else}<Field.Description>Leave empty to use the business rate.</Field.Description
            >{/if}
        </Field.Root>
      </div>
      <p class="text-sm text-muted-foreground" aria-live="polite">
        In effect: <span class="font-medium text-foreground">{rateInEffect}</span>
      </p>
    </SettingsSection>

    <SettingsSection
      id="item-kitchen"
      title="Kitchen and stock"
      description="Prep time sets the kitchen's timer. A barcode lets the POS scan packaged goods."
    >
      <Field.Root data-field="kitchen">
        <Field.Label>Kitchen</Field.Label>
        <RadioGroup
          options={kitchenOptions}
          value={d.kitchen}
          disabled={readOnly}
          onValueChange={(v) => (d.kitchen = v === 'ready' || v === 'prep' ? v : 'inherit')}
        />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!errors.preparationTime} data-field="preparationTime">
          <Field.Label
            >Prep time (minutes) <span class="font-normal text-muted-foreground">(optional)</span
            ></Field.Label
          >
          <Input bind:value={d.preparationTime} inputmode="numeric" class="tabular-nums" />
          {#if errors.preparationTime}<Field.Error>{errors.preparationTime}</Field.Error>{/if}
        </Field.Root>
        <Field.Root invalid={!!errors.barcode} data-field="barcode">
          <Field.Label
            >Barcode <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
          >
          <Input
            bind:value={d.barcode}
            maxlength={100}
            autocomplete="off"
            class="tabular-nums"
            onblur={() => void checkBarcode()}
          />
          {#if errors.barcode}<Field.Error>{errors.barcode}</Field.Error>{/if}
        </Field.Root>
      </div>
    </SettingsSection>

    <SettingsSection
      id="item-availability"
      title="Availability"
      description="Sold-out items stay on the menu but can't be ordered."
    >
      <Field.Root orientation="horizontal">
        <Switch bind:checked={d.isAvailable} />
        <Field.Label>Available to order</Field.Label>
      </Field.Root>
    </SettingsSection>

    {#if item && !readOnly}
      <SettingsSection
        id="item-delete"
        title="Delete item"
        description="Removes it from the menu, the POS and your online store. Past orders keep it."
      >
        <div>
          <Button variant="outline" class="text-destructive" onclick={() => (deleteOpen = true)}
            >Delete {item.name}…</Button
          >
        </div>
      </SettingsSection>
    {/if}
  </fieldset>

  {#if !readOnly}
    <div
      class="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 -mx-4 mt-4 flex items-center justify-end gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur sm:-mx-8 sm:px-8 md:bottom-0 lg:-mx-12 lg:px-12"
    >
      <p class="mr-auto text-sm text-muted-foreground" aria-live="polite">
        {#if uploading}Uploading photo…{:else if form.dirty || recipeSection?.isDirty()}Unsaved
          changes{:else if item}All changes saved{/if}
      </p>
      <Button variant="ghost" href="{catalog.base}/items">Cancel</Button>
      <Button type="submit" loading={form.busy} disabled={uploading}>
        {form.busy ? 'Saving…' : item ? 'Save changes' : 'Add item'}
      </Button>
    </div>
  {/if}
</form>

{#if item}
  <ConfirmDialog
    bind:open={deleteOpen}
    title="Delete {item.name}?"
    description="It goes from the menu, the POS tabs, combos and favourites. Orders already taken keep it."
    confirmLabel="Delete item"
    busyLabel="Deleting…"
    tone="destructive"
    onConfirm={remove}
  />
{/if}
