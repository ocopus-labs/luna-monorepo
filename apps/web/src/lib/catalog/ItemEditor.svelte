<script lang="ts">
  import { browser } from '$app/environment';
  import { onMount } from 'svelte';
  import {
    canSuggestProduct,
    catalogKeys,
    conflictVersion,
    copySuggestedPhoto,
    fetchProductSuggestion,
    createItemBody,
    droppedFields,
    fetchCatalogItems,
    formatMoney,
    isCatalogVersionConflict,
    toPresentedError,
    updateItemPatch,
    withExpectedVersion,
    type CatalogCategory,
    type CatalogItem,
    type ModifierGroup,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import type { MenuItemDraft } from '@ocopus/validation';
  import TaxSlabHint from './TaxSlabHint.svelte';
  import { needsGstRateReview } from '@ocopus/domain/browser';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    Combobox,
    Field,
    FormFooter,
    IconButton,
    Input,
    MoneyInput,
    RadioGroup,
    ReorderList,
    Section,
    Select,
    SettingsGroup,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { beforeNavigate, goto } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { businessCatalogHost, type CatalogHost } from './host';
  import type { DraftForm } from './form.svelte';
  import ConflictAlert from './ConflictAlert.svelte';
  import ImageField from './ImageField.svelte';
  import OptionListEditor from './OptionListEditor.svelte';
  import SizesEditor from './SizesEditor.svelte';
  import OptionTranslationFields from './OptionTranslationFields.svelte';
  import TextTranslationFields from './TextTranslationFields.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { track } from '$lib/analytics/gate';
  import RecipeEditor from './recipe/RecipeEditor.svelte';
  import VariantsEditor from './VariantsEditor.svelte';
  import VariantGenerator from './VariantGenerator.svelte';
  import { catalogVertical } from './vertical';
  import { styleFromName } from './variant-matrix';
  import ScanInput from '$lib/scan/ScanInput.svelte';
  import CodeOwnerNote from './CodeOwnerNote.svelte';
  import { codeTakenField, findCodeOwner, otherOwner, type CodeOwner } from './scan-to-add';
  import ProductSuggestionNote from './ProductSuggestionNote.svelte';
  import {
    applySuggestion,
    clearSuggestion,
    creditLine,
    keepsSuggestedPhoto,
    type AppliedSuggestion,
    type SuggestionState,
  } from './product-suggestion';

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
    /** CQ-6A: the business's tax regime when tax is on (explains a price slab), else null. */
    taxRegime?: string | null;
    /**
     * CQ-6A: prices include GST (MRP), for the slab's inclusive-band warning.
     * CQ-17b: also the price field's hint; `null` = not known (tax off, or a
     * brand with no outlet yet), so the hint doesn't claim either way.
     */
    pricesIncludeTax?: boolean | null;
    /** Fields a previous save didn't keep (shown as an error). */
    dropped?: readonly string[];
    /** The item was created but its recipe save failed (kept on screen, not a toast). */
    recipeUnsaved?: string | null;
    /** QA CAT-1: the item was created but its variants weren't (the reason). */
    variantsUnsaved?: string | null;
    /** Ids that still exist, to flag combo parts deleted elsewhere; null = unknown. */
    knownItemIds?: ReadonlySet<string> | null;
    /**
     * RX-40: where writes go; absent = this business's own catalog. A brand
     * host (HQ) hides recipes, combos and the barcode lookup.
     */
    host?: CatalogHost;
    /** After an edit saved cleanly (UI-4b: the outlet's edit page goes back to the product page). */
    onSaved?: (item: CatalogItem) => void;
    /**
     * Scan to add: the code the new item was started from. With sizes and
     * colours it goes on the first variant made (the default one), not on
     * the style.
     */
    scannedBarcode?: string | null;
    /**
     * Scan to add: a new item saved cleanly. The page takes over (toast and
     * where to go: the next scan, the till); absent = open its edit page.
     */
    onCreated?: (item: CatalogItem) => void | Promise<void>;
  }

  let {
    catalog,
    form,
    item,
    categories,
    modifierGroups,
    defaultTaxRate,
    taxRegime = null,
    pricesIncludeTax = false,
    dropped = [],
    recipeUnsaved = null,
    variantsUnsaved = null,
    knownItemIds = null,
    host,
    onSaved,
    scannedBarcode = null,
    onCreated,
  }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const access = $derived(catalog.access);
  const h = $derived(host ?? businessCatalogHost(client, queryClient, catalog));
  /** RX-40: the brand catalog HQ edits (no stock, till or combos there). */
  const brand = $derived(h.kind === 'brand');
  const vertical = $derived(catalogVertical(catalog, brand));
  /**
   * QA CAT-1: a shop's item form. Restaurant sections (food type, sizes and
   * add-ons, spice, leave-out, combo, kitchen routing, prep time, modifier
   * groups) are hidden unless the item already uses them, so nothing saved
   * is ever hidden; the variant matrix shows on create.
   */
  const retail = $derived(vertical === 'retail');
  const usesFoodMarks = $derived(
    !!item && (item.isVegetarian !== null || item.isVegan || item.isGlutenFree),
  );
  const usesOptions = $derived(
    !!item &&
      (item.modifiers.sizes.length > 0 ||
        item.modifiers.addOns.length > 0 ||
        item.modifiers.spiceLevels.length > 0 ||
        item.modifiers.removals.length > 0),
  );
  const showFood = $derived(!retail || usesFoodMarks);
  const showOptions = $derived(!retail || usesOptions);
  /**
   * CQ-1: sizes take a full price each (on by default for food), the item's
   * price then being the cheapest size's, set from Sizes.
   */
  let eachSizeChoice = $state<boolean | null>(null);
  const eachSize = $derived(eachSizeChoice ?? !retail);
  const showCombo = $derived(!brand && (!retail || !!item?.isCombo));
  const showKitchen = $derived(!retail || (!!item && item.requiresKitchen !== null));
  const showPrepTime = $derived(!retail || (!!item && item.preparationTime !== null));
  const showGroups = $derived(
    !!modifierGroups && (!retail || (item?.modifierGroupIds.length ?? 0) > 0),
  );
  /** New retail item: the size × colour matrix, generated right after the create. */
  const showMatrix = $derived(!item && retail && access.editItems);
  let matrix = $state<VariantGenerator | null>(null);
  let pendingVariants = $state(0);
  /**
   * CQ-17b: the sizes × colours grid (and its EAN-13 generator) is a shop's;
   * a dish shows it only when it already has variants, so none is hidden.
   */
  const showVariants = $derived(!!item && (retail || item.variants.length > 0));
  /** RX-13: SKU and style code fields: shops, or an item that already has them. */
  const showRetailCodes = $derived(
    brand || catalog.businessType === 'retail' || !!item?.sku || !!item?.styleCode,
  );
  const readOnly = $derived(!access.editItems);
  const d = $derived(form.draft);
  const priceFromSizes = $derived(showOptions && eachSize && d.modifiers.sizes.length > 0);
  const errors = $derived(form.errors);
  let formRef = $state<HTMLFormElement | null>(null);
  let uploading = $state(false);
  let deleteOpen = $state(false);
  // Inventory on (D24): the Recipe section, saved after the item.
  let recipeSection = $state<RecipeEditor | null>(null);
  const recipeDirty = () => recipeSection?.isDirty() ?? false;

  // Ready to serve (no kitchen): the item follows its category unless it
  // overrides it either way. The inherit option says what it inherits.
  const categoryReady = $derived(
    categories.find((c) => c.id === d.categoryId)?.requiresKitchen === false,
  );
  const kitchenOptions = $derived([
    {
      value: 'inherit',
      label: m.catalog_item_kitchen_inherit(),
      description: d.categoryId
        ? categoryReady
          ? m.catalog_item_kitchen_inherit_ready()
          : m.catalog_item_kitchen_inherit_prep()
        : m.catalog_item_kitchen_inherit_none(),
    },
    {
      value: 'ready',
      label: m.catalog_item_kitchen_ready(),
      description: m.catalog_item_kitchen_ready_desc(),
    },
    {
      value: 'prep',
      label: m.catalog_item_kitchen_prep(),
      description: m.catalog_item_kitchen_prep_desc(),
    },
  ]);

  const categoryOptions = $derived(
    categories.map((c) => ({
      value: c.id,
      label: c.name,
      hint: c.isActive ? undefined : m.catalog_hidden_from_pos(),
    })),
  );

  // CQ-18: a rate GST 2.0 removed (12%, 28%) stays as stored, but is flagged.
  const retiredGstRate = $derived(taxRegime === 'gst_india' && needsGstRateReview(d.customTaxRate));

  // ── Rate in effect (CAT-FR-18): never computes the CGST/SGST split ─────
  const rateInEffect = $derived.by(() => {
    const custom = d.customTaxRate.trim();
    if (custom !== '' && /^\d+(\.\d{1,2})?$/.test(custom))
      return m.catalog_item_rate_custom({ rate: custom });
    // CQ-17b: a brand item has no business rate; each outlet applies its own.
    if (brand) return m.catalog_item_rate_brand();
    return defaultTaxRate === null || defaultTaxRate <= 0
      ? m.catalog_item_rate_none()
      : m.catalog_item_rate_business({ rate: defaultTaxRate });
  });

  // CQ-17b: the price hint says what the business's (or brand's) prices are.
  const priceHint = $derived(
    pricesIncludeTax === true
      ? m.catalog_item_price_hint_incl()
      : pricesIncludeTax === false
        ? m.catalog_item_price_hint()
        : brand
          ? m.catalog_item_price_hint_brand()
          : m.catalog_item_price_hint_plain(),
  );

  // ── Barcode (CAT-FR-19): warn on a duplicate before saving ─────────────
  // Any item or variant barcode or SKU of the business counts (the unified
  // scan lookup); the brand catalog has no lookup, the server refuses there.
  let barcodeOwner = $state<CodeOwner | null>(null);
  let checkedCode = '';
  async function checkBarcode(): Promise<boolean> {
    const code = d.barcode.trim();
    if (brand || !code || code === (item?.barcode ?? '')) {
      barcodeOwner = null;
      return true;
    }
    if (code !== checkedCode) {
      checkedCode = code;
      try {
        barcodeOwner = otherOwner(
          await findCodeOwner(client, catalog.businessId, code),
          item?.id ?? null,
        );
      } catch {
        // The lookup is a courtesy; the server still enforces uniqueness (CAT-33).
        barcodeOwner = null;
      }
    }
    return !barcodeOwner;
  }
  // ── Scan product suggestion: details for an unknown barcode ────────────
  // A new item started from a scan (or with a barcode scanned in while the
  // name is still empty) asks the public product databases through our
  // API. Only empty fields are filled; nothing is saved; Clear undoes it.
  let suggestion = $state<SuggestionState>({ kind: 'idle' });
  let applied = $state.raw<AppliedSuggestion | null>(null);
  let suggestedFor = '';
  async function suggestFor(raw: string) {
    const code = raw.trim();
    if (item || brand || readOnly || code === suggestedFor || !canSuggestProduct(code)) return;
    if (d.name.trim()) return;
    suggestedFor = code;
    suggestion = { kind: 'loading' };
    try {
      const found = await queryClient.fetchQuery({
        queryKey: catalogKeys.productSuggestion(catalog.businessId, code),
        queryFn: () => fetchProductSuggestion(client, catalog.businessId, code),
        staleTime: Infinity,
      });
      // The barcode changed while it was looked up: this answer is for another code.
      if (d.barcode.trim() !== code) {
        suggestion = { kind: 'idle' };
        return;
      }
      if (!found) {
        suggestion = { kind: 'none' };
        return;
      }
      applied = applySuggestion(d, code, found, categories);
      suggestion = { kind: 'found', source: found.sourceName };
    } catch {
      suggestion = { kind: 'failed' };
    }
  }
  function clearSuggested() {
    if (applied) clearSuggestion(d, applied);
    applied = null;
    suggestion = { kind: 'idle' };
  }
  const suggestedPhoto = $derived(keepsSuggestedPhoto(d, applied));
  onMount(() => {
    if (scannedBarcode) void suggestFor(scannedBarcode);
  });

  /** Scan to add: the scanned code moves to the first generated variant. */
  const scannedOnStyle = $derived(
    !item && !!scannedBarcode && d.barcode.trim() === scannedBarcode.trim(),
  );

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
    enabled: browser && d.isCombo && !readOnly && !brand,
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
    if (!g.multiSelect)
      return g.required ? m.catalog_rule_pick_one_required() : m.catalog_rule_pick_up_to_one();
    const max = g.maxSelections ?? n;
    const min = g.minSelections;
    return min > 0 ? m.catalog_rule_pick_range({ min, max }) : m.catalog_rule_pick_up_to({ max });
  }

  // ── Removals: plain text rows ──────────────────────────────────────────
  let removalText = $state('');
  function addRemoval() {
    const value = removalText.trim();
    if (!value || d.modifiers.removals.includes(value)) return;
    d.modifiers.removals.push(value);
    removalText = '';
  }

  /** How many fields differ from the saved item (the footer says it in words). */
  const changeCount = $derived.by(() => {
    const now = form.snapshot() as Record<string, unknown>;
    const was = form.original as Record<string, unknown>;
    const fields = Object.keys(now).filter(
      (k) => JSON.stringify(now[k]) !== JSON.stringify(was[k]),
    ).length;
    return fields + (recipeSection?.isDirty() ? 1 : 0);
  });

  function discard() {
    form.rebase(form.original);
    recipeSection?.reset();
    conflict = null;
  }

  // ── Save ───────────────────────────────────────────────────────────────
  const flags = $derived({ modifierGroups: access.linkModifierGroups });

  const isDeleted = (id: string) => knownItemIds !== null && !knownItemIds.has(id);

  // CAT-3: someone else saved this item since it opened here (409). The
  // edit stays on screen until the person picks Reload or Keep my edit.
  let conflict = $state<{ currentVersion: number | null } | null>(null);

  /** Their version, dropping this edit (the page rebuilds the form from it). */
  async function reloadLatest() {
    if (!item) return;
    conflict = null;
    await queryClient.refetchQueries({ queryKey: h.itemKey(item.id) });
  }

  /** Save this edit over theirs, on purpose (at the version the server reported). */
  function keepMyEdit() {
    const version = conflict?.currentVersion ?? null;
    conflict = null;
    void save(version);
  }

  /**
   * `overVersion`: save over a newer row on purpose ("Keep my edit"); `null`
   * sends no version (last writer wins). Absent: the version this opened at.
   */
  async function save(overVersion?: number | null) {
    form.formError = null;
    conflict = null;
    for (const c of d.comboComponents) if (isDeleted(c.menuItemId)) c.deleted = true;
    const recipeOk = recipeSection?.validate() ?? true;
    if (!form.validate(formRef) || !recipeOk) {
      if (!recipeOk) form.formError = m.catalog_item_recipe_check();
      return;
    }
    if (!(await checkBarcode())) {
      form.validate(formRef);
      formRef
        ?.querySelector<HTMLElement>('[data-field="barcode"]')
        ?.scrollIntoView({ block: 'center' });
      return;
    }
    form.busy = true;
    try {
      // The suggested photo is copied into our storage only now, when the
      // item is saved with it (the API fetches it from the source).
      if (applied && keepsSuggestedPhoto(d, applied)) {
        try {
          const copied = await copySuggestedPhoto(client, catalog.businessId, applied.code);
          d.image = copied.url;
          d.imageCredit = copied.credit;
        } catch {
          form.formError = m.catalog_suggest_photo_failed();
          return;
        }
      }
      const draft = form.snapshot();
      if (item) {
        const patch = withExpectedVersion(
          updateItemPatch(form.original, draft, flags),
          overVersion === undefined ? item.version : overVersion,
        );
        if (Object.keys(patch).length === 0 && !recipeDirty()) {
          form.rebase(draft);
          return;
        }
        let name = item.name;
        let lost: string[] = [];
        if (Object.keys(patch).length > 0) {
          const saved = await h.updateItem(item.id, patch);
          await h.settle([saved]);
          lost = droppedFields(patch, saved);
          name = saved.name;
        }
        form.rebase(draft);
        const recipeError = await recipeSection?.save(item.id);
        if (lost.length > 0) {
          form.formError = m.catalog_item_saved_lost({ fields: lost.join(', ') });
        } else if (recipeError) {
          form.formError = recipeError;
        } else {
          toast.success(m.catalog_item_saved_toast({ name }));
          onSaved?.({ ...item, name });
        }
      } else {
        let variantBody: ReturnType<VariantGenerator['request']> = null;
        try {
          variantBody = matrix?.request() ?? null;
        } catch {
          return; // The matrix shows its problem; nothing is saved yet.
        }
        // The default SKU pattern starts with the style code: a new product
        // made with its sizes and colours gets one from its name if none was
        // typed (the field shows it once saved).
        const style = variantBody && !draft.styleCode?.trim() ? styleFromName(draft.name) : '';
        // Scan to add: the scanned code belongs to the default variant.
        const firstBarcode = variantBody && scannedOnStyle ? draft.barcode.trim() : null;
        const body = createItemBody(
          {
            ...draft,
            ...(style && { styleCode: style }),
            ...(firstBarcode && { barcode: '' }),
          },
          flags,
        );
        const saved = await h.createItem(body);
        if (!brand) track('menu_item_created');
        await h.settle([saved]);
        const lost = droppedFields(body, saved);
        form.rebase(draft);
        const recipeError = await recipeSection?.save(saved.id);
        // QA CAT-1: the matrix becomes variants once the item exists. A
        // refusal (a SKU in use) keeps the item and says so on its page,
        // where the generator opens again.
        let variantError: string | null = null;
        if (variantBody) {
          try {
            const made = await h.generateVariants(saved.id, {
              ...variantBody,
              ...(firstBarcode && { firstBarcode }),
              ...(saved.version !== undefined && { expectedVersion: saved.version }),
            });
            await h.settle([made.item]);
          } catch (failure) {
            variantError = toPresentedError(failure).message;
          }
        }
        // The item exists now, so the page moves to it; a failed recipe save
        // stays on screen there (with the reason) rather than a passing toast.
        const query = [
          ...(lost.length ? [`dropped=${encodeURIComponent(lost.join(','))}`] : []),
          ...(recipeError ? [`recipe=${encodeURIComponent(recipeError)}`] : []),
          ...(variantError ? [`variants=${encodeURIComponent(variantError)}`] : []),
        ]
          .join('&')
          .replace(/^(?=.)/, '?');
        if (!lost.length && !recipeError && !variantError && onCreated) {
          await onCreated(saved);
          return;
        }
        if (!lost.length && !recipeError && !variantError)
          toast.success(m.catalog_item_added_toast({ name: saved.name }));
        await goto(`${h.editHref(saved.id)}${query}`, { replaceState: true });
      }
    } catch (failure) {
      if (isCatalogVersionConflict(failure)) {
        conflict = { currentVersion: conflictVersion(failure) };
        return;
      }
      const presented = toPresentedError(failure);
      const taken = codeTakenField(presented, d.sku ?? null);
      if (taken) {
        form.setServerError(taken, presented.message);
      } else {
        form.formError = presented.message;
      }
    } finally {
      form.busy = false;
    }
  }

  async function remove() {
    if (!item) return;
    await h.deleteItem(item.id);
    form.rebase(form.snapshot());
    await h.settle([]);
    toast.success(m.catalog_item_deleted_toast({ name: item.name }));
    await goto(h.listHref);
  }

  // Leaving with unsaved changes asks first (account-area brief §4).
  beforeNavigate((navigation) => {
    if ((form.dirty || recipeDirty()) && !form.busy && !readOnly && navigation.type !== 'leave') {
      if (!confirm(m.catalog_discard_confirm())) navigation.cancel();
    }
  });
</script>

<form
  bind:this={formRef}
  novalidate
  class="flex flex-col gap-8"
  onsubmit={(event) => {
    event.preventDefault();
    void save();
  }}
  onfocusout={(event) =>
    form.touch((event.target as HTMLElement).closest<HTMLElement>('[data-field]')?.dataset.field)}
>
  {#if dropped.length > 0}
    <Alert tone="destructive" title={m.catalog_item_dropped_title()}>
      {m.catalog_item_dropped_body({ fields: dropped.join(', ') })}
    </Alert>
  {/if}
  {#if recipeUnsaved}
    <Alert tone="destructive" title={m.catalog_item_recipe_unsaved_title()}>
      {m.catalog_item_recipe_unsaved_body({ reason: recipeUnsaved })}
    </Alert>
  {/if}
  {#if variantsUnsaved}
    <Alert tone="destructive" title={m.catalog_item_variants_failed_title()}>
      {m.catalog_item_variants_failed_body({ reason: variantsUnsaved })}
    </Alert>
  {/if}
  {#if conflict}
    <ConflictAlert busy={form.busy} onReload={() => void reloadLatest()} onKeep={keepMyEdit} />
  {/if}
  <div class="empty:hidden"><FormAlert message={form.formError} /></div>
  {#if suggestion.kind !== 'idle'}
    <ProductSuggestionNote status={suggestion} disabled={form.busy} onClear={clearSuggested} />
  {/if}

  <fieldset disabled={readOnly || form.busy} class="contents">
    <SettingsGroup
      id="item-basics"
      title={m.catalog_item_basics()}
      description={m.catalog_item_basics_desc({ vertical })}
    >
      <div class="flex flex-col gap-5">
        <Field.Root required invalid={!!errors.name} data-field="name">
          <Field.Label>{m.common_name()}</Field.Label>
          <Input bind:value={d.name} maxlength={100} autocomplete="off" />
          {#if errors.name}<Field.Error>{errors.name}</Field.Error>{/if}
        </Field.Root>
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root required invalid={!!errors.categoryId} data-field="categoryId">
            <Field.Label>{m.catalog_category()}</Field.Label>
            <Select
              options={categoryOptions}
              bind:value={d.categoryId}
              placeholder={m.catalog_choose_category()}
              disabled={readOnly}
            />
            {#if errors.categoryId}<Field.Error>{errors.categoryId}</Field.Error>{/if}
          </Field.Root>
          <Field.Root required invalid={!!errors.price} data-field="price">
            <Field.Label>{m.catalog_price()}</Field.Label>
            <MoneyInput
              bind:value={d.price}
              currency={catalog.currency}
              disabled={readOnly || priceFromSizes}
            />
            {#if errors.price}<Field.Error>{errors.price}</Field.Error>{:else}<Field.Description
                >{priceFromSizes ? m.catalog_item_price_from_sizes() : priceHint}</Field.Description
              >{/if}
          </Field.Root>
        </div>
        <Field.Root invalid={!!errors.description} data-field="description">
          <Field.Label
            >{m.catalog_description()}
            <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
            ></Field.Label
          >
          <Textarea bind:value={d.description} rows={3} maxlength={500} />
          {#if errors.description}<Field.Error>{errors.description}</Field.Error>{/if}
        </Field.Root>
      </div>
    </SettingsGroup>

    {#if showFood}<SettingsGroup
        id="item-food"
        title={m.catalog_food_type()}
        description={m.catalog_food_type_desc()}
      >
        <div class="flex flex-col gap-5">
          <RadioGroup
            aria-label={m.catalog_food_type()}
            value={d.foodType}
            onValueChange={(v) => (d.foodType = v as MenuItemDraft['foodType'])}
            disabled={readOnly}
            options={[
              { value: 'veg', label: m.catalog_food_veg(), description: m.catalog_food_veg_desc() },
              {
                value: 'non_veg',
                label: m.catalog_food_non_veg(),
                description: m.catalog_food_non_veg_desc(),
              },
              {
                value: 'unmarked',
                label: m.catalog_food_unmarked(),
                description: m.catalog_food_unmarked_desc(),
              },
            ]}
          />
          <div class="flex flex-wrap gap-x-8 gap-y-3">
            <Field.Root orientation="horizontal">
              <Checkbox bind:checked={d.isVegan} />
              <Field.Label>{m.catalog_vegan()}</Field.Label>
            </Field.Root>
            <Field.Root orientation="horizontal">
              <Checkbox bind:checked={d.isGlutenFree} />
              <Field.Label>{m.catalog_gluten_free()}</Field.Label>
            </Field.Root>
          </div>
        </div>
      </SettingsGroup>{/if}

    <SettingsGroup
      id="item-photo"
      title={m.catalog_photo()}
      description={m.catalog_item_photo_desc({ vertical })}
    >
      <div class="flex flex-col gap-5">
        <ImageField
          bind:value={d.image}
          bind:credit={
            () =>
              suggestedPhoto && applied ? creditLine(applied.suggestion) : (d.imageCredit ?? null),
            (v) => (d.imageCredit = v)
          }
          name={d.name}
          disabled={readOnly}
          onBusy={(b) => (uploading = b)}
        />
      </div>
    </SettingsGroup>

    {#if showOptions}<SettingsGroup
        id="item-options"
        title={m.catalog_item_options()}
        description={m.catalog_item_options_desc()}
      >
        <div class="flex flex-col gap-5">
          <div class="flex flex-col gap-1.5" data-field="modifiers.sizes">
            <h3 class="text-sm font-medium">{m.catalog_sizes()}</h3>
            <p class="text-sm text-muted-foreground">{m.catalog_sizes_hint()}</p>
            <SizesEditor
              bind:price={d.price}
              bind:sizes={d.modifiers.sizes}
              currency={catalog.currency}
              {eachSize}
              onEachSizeChange={(on) => (eachSizeChoice = on)}
              errors={form.errorsUnder('modifiers.sizes')}
              disabled={readOnly}
            />
          </div>
          <div class="flex flex-col gap-1.5 border-t pt-5" data-field="modifiers.addOns">
            <h3 class="text-sm font-medium">{m.catalog_addons()}</h3>
            <p class="text-sm text-muted-foreground">{m.catalog_addons_hint()}</p>
            <OptionListEditor
              label={m.catalog_addons()}
              bind:options={d.modifiers.addOns}
              currency={catalog.currency}
              errors={form.errorsUnder('modifiers.addOns')}
              disabled={readOnly}
              addLabel={m.catalog_add_addon()}
              example={m.catalog_example_extra_cheese()}
            />
          </div>
          <div class="flex flex-col gap-1.5 border-t pt-5" data-field="modifiers.spiceLevels">
            <h3 class="text-sm font-medium">{m.catalog_spice_levels()}</h3>
            <p class="text-sm text-muted-foreground">{m.catalog_spice_hint()}</p>
            <OptionListEditor
              label={m.catalog_spice_levels()}
              bind:options={d.modifiers.spiceLevels}
              currency={catalog.currency}
              pickOne
              errors={form.errorsUnder('modifiers.spiceLevels')}
              disabled={readOnly}
              addLabel={m.catalog_add_spice()}
              example={m.catalog_example_medium()}
            />
          </div>
          <div class="flex flex-col gap-2 border-t pt-5">
            <h3 class="text-sm font-medium" id="removals-title">{m.catalog_removals()}</h3>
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
                          label={m.catalog_remove_named({ name: removal })}
                          class="size-6"
                          onclick={() => d.modifiers.removals.splice(i, 1)}
                        />
                      {/if}
                    </Badge>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="text-sm text-muted-foreground">{m.catalog_removals_empty()}</p>
            {/if}
            {#if !readOnly}
              <div class="flex max-w-sm gap-2">
                <Field.Root class="flex-1">
                  <Field.Label class="sr-only">{m.catalog_removal_label()}</Field.Label>
                  <Input
                    bind:value={removalText}
                    placeholder={m.catalog_example_onion()}
                    maxlength={100}
                    onkeydown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addRemoval();
                      }
                    }}
                  />
                </Field.Root>
                <Button variant="outline" onclick={addRemoval}>{m.common_add()}</Button>
              </div>
            {/if}
          </div>
        </div>
      </SettingsGroup>{/if}

    <!-- i18n PR 4: the multilingual menu (names only; prices untouched). -->
    <SettingsGroup
      id="item-languages"
      title={m.catalog_tr_title()}
      description={m.catalog_tr_item_hint()}
    >
      <div class="flex flex-col gap-5">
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
        {#if showOptions}<OptionTranslationFields
            lists={[
              { label: m.pos_mod_size(), options: d.modifiers.sizes },
              { label: m.pos_mod_addons(), options: d.modifiers.addOns },
              { label: m.pos_mod_spice(), options: d.modifiers.spiceLevels },
            ]}
            disabled={readOnly}
          />{/if}
      </div>
    </SettingsGroup>

    {#if item && showVariants}
      <!-- CAT-9: sizes and colours, a SKU each, saved on their own (full width: the grid). -->
      <VariantsEditor {catalog} {item} {readOnly} host={h} />
    {:else if showMatrix}
      <Section
        id="item-variants"
        title={m.catalog_variants_title()}
        description={m.catalog_variants_hint()}
      >
        <VariantGenerator
          bind:this={matrix}
          oncount={(n) => (pendingVariants = n)}
          {catalog}
          host={h}
          item={null}
          styleCode={d.styleCode?.trim() || styleFromName(d.name)}
        />
      </Section>
    {/if}

    {#if catalog.stock && !brand}
      {#if retail && (pendingVariants > 0 || (item?.variants.length ?? 0) > 0)}
        <!-- Each size and colour gets its own stock item; an item recipe on top would count twice. -->
        <SettingsGroup id="item-recipe" title={m.catalog_rec_title({ vertical })}>
          <p class="text-sm leading-6 text-muted-foreground" data-stock-per-variant>
            {m.catalog_ed_stock_per_variant()}
          </p>
        </SettingsGroup>
      {:else}
        <RecipeEditor bind:this={recipeSection} {catalog} {item} />
      {/if}
    {/if}

    {#if modifierGroups && showGroups}
      <SettingsGroup
        id="item-groups"
        title={m.catalog_item_groups()}
        description={m.catalog_item_groups_desc()}
      >
        <div class="flex flex-col gap-5">
          {#if d.modifierGroupIds.length > 0}
            <ReorderList
              items={d.modifierGroupIds}
              key={(id) => id}
              label={(id) => groupsById.get(id)?.name ?? m.catalog_deleted_group()}
              onReorder={(next) => (d.modifierGroupIds = next)}
              listLabel={m.catalog_linked_groups()}
              disabled={readOnly}
            >
              {#snippet row({ item: groupId, index, handle })}
                {@const group = groupsById.get(groupId)}
                <div class="flex min-h-14 items-center gap-3 py-1.5">
                  {@render handle()}
                  <span class="w-5 text-sm text-muted-foreground tabular-nums">{index + 1}</span>
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm font-medium"
                      >{group?.name ?? m.catalog_deleted_group()}</span
                    >
                    <span class="text-xs text-muted-foreground"
                      >{group
                        ? m.catalog_group_rule_options({
                            rule: ruleText(group),
                            count: group.options.length,
                          })
                        : m.catalog_remove_to_save()}</span
                    >
                  </div>
                  {#if !readOnly}
                    <IconButton
                      icon="close"
                      label={group
                        ? m.catalog_unlink_named({ name: group.name })
                        : m.catalog_unlink_deleted()}
                      onclick={() =>
                        (d.modifierGroupIds = d.modifierGroupIds.filter((g) => g !== groupId))}
                    />
                  {/if}
                </div>
              {/snippet}
            </ReorderList>
          {:else}
            <p class="text-sm text-muted-foreground">{m.catalog_no_groups_linked()}</p>
          {/if}
          {#if !readOnly && unlinkedGroups.length > 0}
            <Field.Root class="max-w-sm">
              <Field.Label>{m.catalog_link_group()}</Field.Label>
              <Select
                options={unlinkedGroups}
                bind:value={groupPick}
                placeholder={m.catalog_choose_group()}
                onValueChange={(v) => {
                  if (v) d.modifierGroupIds = [...d.modifierGroupIds, v];
                  groupPick = '';
                }}
              />
            </Field.Root>
          {/if}
        </div>
      </SettingsGroup>
    {/if}

    {#if showCombo}
      <SettingsGroup id="item-combo" title={m.catalog_combo()} description={m.catalog_combo_desc()}>
        <div class="flex flex-col gap-5">
          <Field.Root orientation="horizontal">
            <Switch bind:checked={d.isCombo} />
            <Field.Label>{m.catalog_combo_toggle()}</Field.Label>
          </Field.Root>
          {#if d.isCombo}
            <div class="flex flex-col gap-3" data-field="comboComponents">
              {#if d.comboComponents.length > 0}
                <ul class="divide-y border-y" aria-label={m.catalog_combo_items()}>
                  {#each d.comboComponents as component, i (component.menuItemId)}
                    {@const qtyError = errors[`comboComponents.${i}.quantity`]}
                    {@const idError = errors[`comboComponents.${i}.menuItemId`]}
                    <li class="flex flex-wrap items-center gap-3 py-2">
                      <div class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate text-sm font-medium">{component.name}</span>
                        {#if component.deleted || isDeleted(component.menuItemId)}<span
                            class="text-xs text-destructive">{m.catalog_deleted_item()}</span
                          >{/if}
                        {#if idError}<span class="text-xs text-destructive" role="alert"
                            >{idError}</span
                          >{/if}
                      </div>
                      <Field.Root invalid={!!qtyError} class="w-24 gap-1">
                        <Field.Label class="sr-only"
                          >{m.catalog_quantity_of({ name: component.name })}</Field.Label
                        >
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
                          label={m.catalog_remove_named({ name: component.name })}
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
                  <Field.Label>{m.catalog_add_an_item()}</Field.Label>
                  <Combobox
                    options={comboOptions}
                    bind:value={comboPick}
                    placeholder={m.catalog_search_menu({ vertical })}
                    emptyText={comboCandidates.isPending
                      ? m.catalog_loading()
                      : m.catalog_no_items()}
                    onSearch={access.search ? (q) => (comboQuery = q.trim()) : undefined}
                    onValueChange={(v) => v && addComponent(v)}
                  />
                </Field.Root>
              {/if}
            </div>
          {/if}
        </div>
      </SettingsGroup>
    {/if}

    <SettingsGroup id="item-tax" title={m.catalog_tax()} description={m.catalog_tax_desc()}>
      <div class="flex flex-col gap-5">
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!errors.taxCode} data-field="taxCode">
            <Field.Label
              >{m.catalog_hsn_code()}
              <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
              ></Field.Label
            >
            <Input bind:value={d.taxCode} inputmode="numeric" maxlength={8} class="tabular-nums" />
            {#if errors.taxCode}<Field.Error>{errors.taxCode}</Field.Error>{:else}<Field.Description
                >{m.catalog_hsn_hint({ vertical })}</Field.Description
              >{/if}
          </Field.Root>
          <Field.Root invalid={!!errors.customTaxRate} data-field="customTaxRate">
            <Field.Label
              >{m.catalog_gst_rate()}
              <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
              ></Field.Label
            >
            <Input bind:value={d.customTaxRate} inputmode="decimal" class="tabular-nums" />
            {#if errors.customTaxRate}<Field.Error>{errors.customTaxRate}</Field.Error
              >{:else if retiredGstRate}<Field.Description class="text-warning"
                ><span data-testid="gst-rate-retired"
                  >{m.catalog_gst_rate_retired({ rate: d.customTaxRate.trim() })}</span
                ></Field.Description
              >{:else}<Field.Description>{m.catalog_gst_rate_hint()}</Field.Description>{/if}
          </Field.Root>
        </div>
        <p class="text-sm text-muted-foreground" aria-live="polite">
          {m.catalog_in_effect()} <span class="font-medium text-foreground">{rateInEffect}</span>
        </p>
        <TaxSlabHint
          hsn={d.taxCode ?? ''}
          regime={taxRegime}
          price={d.price}
          pricesIncludeTax={pricesIncludeTax === true}
        />
      </div>
    </SettingsGroup>

    <SettingsGroup
      id="item-kitchen"
      title={m.catalog_item_kitchen_stock({ vertical })}
      description={m.catalog_item_kitchen_stock_desc({ vertical })}
    >
      <div class="flex flex-col gap-5">
        {#if showKitchen}
          <Field.Root data-field="kitchen">
            <Field.Label>{m.catalog_kitchen()}</Field.Label>
            <RadioGroup
              options={kitchenOptions}
              value={d.kitchen}
              disabled={readOnly}
              onValueChange={(v) => (d.kitchen = v === 'ready' || v === 'prep' ? v : 'inherit')}
            />
          </Field.Root>
        {/if}
        <div class="grid gap-5 sm:grid-cols-2">
          {#if showPrepTime}
            <Field.Root invalid={!!errors.preparationTime} data-field="preparationTime">
              <Field.Label
                >{m.catalog_prep_time()}
                <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
                ></Field.Label
              >
              <Input bind:value={d.preparationTime} inputmode="numeric" class="tabular-nums" />
              {#if errors.preparationTime}<Field.Error>{errors.preparationTime}</Field.Error>{/if}
            </Field.Root>
          {/if}
          <Field.Root invalid={!!errors.barcode || !!barcodeOwner} data-field="barcode">
            <Field.Label
              >{m.catalog_barcode()}
              <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
              ></Field.Label
            >
            <ScanInput
              bind:value={() => d.barcode, (v) => ((d.barcode = v), (barcodeOwner = null))}
              disabled={readOnly}
              scanLabel={m.catalog_scan_barcode_of({ field: m.catalog_barcode() })}
              onCommit={(code) =>
                void checkBarcode().then((free) => {
                  if (free) void suggestFor(code);
                })}
            />
            {#if barcodeOwner}
              <CodeOwnerNote owner={barcodeOwner} base={catalog.base} />
            {:else if errors.barcode}<Field.Error>{errors.barcode}</Field.Error>{/if}
            {#if showMatrix && scannedOnStyle}
              <Field.Description>{m.catalog_scan_first_variant_note()}</Field.Description>
            {/if}
          </Field.Root>
          {#if showRetailCodes}
            <!-- RX-13: the item's own SKU and the style code its variants share. -->
            <Field.Root invalid={!!errors.sku} data-field="sku">
              <Field.Label
                >{m.catalog_item_sku()}
                <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
                ></Field.Label
              >
              <Input
                bind:value={() => d.sku ?? '', (v) => (d.sku = v)}
                maxlength={64}
                autocomplete="off"
                class="font-mono"
              />
              {#if errors.sku}<Field.Error>{errors.sku}</Field.Error>{/if}
            </Field.Root>
            <Field.Root invalid={!!errors.styleCode} data-field="styleCode">
              <Field.Label
                >{m.catalog_item_style()}
                <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
                ></Field.Label
              >
              <Input
                bind:value={() => d.styleCode ?? '', (v) => (d.styleCode = v)}
                maxlength={40}
                autocomplete="off"
                class="font-mono"
              />
              <Field.Description>{m.catalog_gen_style_hint()}</Field.Description>
              {#if errors.styleCode}<Field.Error>{errors.styleCode}</Field.Error>{/if}
            </Field.Root>
          {/if}
        </div>
      </div>
    </SettingsGroup>

    <SettingsGroup
      id="item-availability"
      title={m.catalog_availability()}
      description={m.catalog_availability_desc({ vertical })}
    >
      <div class="flex flex-col gap-5">
        <Field.Root orientation="horizontal">
          <Switch bind:checked={d.isAvailable} />
          <Field.Label>{m.catalog_available_to_order()}</Field.Label>
        </Field.Root>
      </div>
    </SettingsGroup>

    <!-- UI-4b: the outlet's Delete is in the product page's overflow menu; the brand editor keeps it here. -->
    {#if item && !readOnly && brand}
      <SettingsGroup
        id="item-delete"
        title={m.catalog_delete_item()}
        description={m.catalog_delete_item_desc({ vertical })}
      >
        <div class="flex flex-col gap-5">
          <div>
            <Button variant="outline" class="text-destructive" onclick={() => (deleteOpen = true)}
              >{m.catalog_delete_named_ellipsis({ name: item.name })}</Button
            >
          </div>
        </div>
      </SettingsGroup>
    {/if}
  </fieldset>

  {#if !readOnly}
    <FormFooter
      changes={changeCount}
      saving={form.busy || uploading}
      error={null}
      onSave={() => void save()}
      onDiscard={discard}
      class="max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))]"
    >
      {#snippet summary()}{#if uploading}{m.catalog_uploading_photo()}{/if}{/snippet}
    </FormFooter>
  {/if}
</form>

{#if item}
  <ConfirmDialog
    bind:open={deleteOpen}
    title={m.catalog_delete_named_q({ name: item.name })}
    description={m.catalog_delete_item_confirm({ vertical })}
    confirmLabel={m.catalog_delete_item()}
    busyLabel={m.catalog_deleting()}
    tone="destructive"
    onConfirm={remove}
  />
{/if}
