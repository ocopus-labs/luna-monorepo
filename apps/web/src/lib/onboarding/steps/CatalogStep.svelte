<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { menuTemplatesFor, offersStarterLibrary, verticalOf } from '@ocopus/domain/browser';
  import {
    catalogSummary,
    createCatalogItem,
    createMenuCategory,
    createMenuItem,
    generateVariants,
    fetchMenuCategories,
    formatMoney,
    importMenu,
    parseMenuCsv,
    parsePrice,
    seedMenuTemplate,
    toPresentedError,
    type MenuCategory,
  } from '@ocopus/client-core';
  import { Alert, Badge, Button, Field, FileButton, Input, RadioGroup, Textarea } from '@ocopus/ui';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { Wizard } from '../wizard.svelte';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { csvErrorText, templateLabel } from '../labels';
  import { styleFromName } from '$lib/catalog/variant-matrix';
  import { tenantBase } from '$lib/tenant/paths';
  import StarterLibraryPicker from '$lib/catalog/starter/StarterLibraryPicker.svelte';

  /**
   * Step 3, the menu (PRD 02 §5.4, ONB-FR-14..17): a template, a spreadsheet
   * or items by hand. After the first success templates and import are
   * closed (parity); "Add more" stays for single items. QA ONB-2: a shop
   * reads its own words, gets retail templates (styles with sizes and
   * colours) and, by hand, sizes × colours made into variants (RX-13).
   */
  interface Props {
    wizard: Wizard;
    canWrite: boolean;
    busy?: boolean;
  }

  let { wizard, canWrite, busy = $bindable(false) }: Props = $props();
  // The step remounts per business, so these are read once on purpose.
  // svelte-ignore state_referenced_locally
  const businessId = wizard.business!.id;
  // svelte-ignore state_referenced_locally
  const templates = menuTemplatesFor(wizard.business!.type);
  // svelte-ignore state_referenced_locally
  const vertical = verticalOf(wizard.business!.type);
  const retail = vertical === 'retail';
  // CQ-13 (V-7): the full import (RX-16) reads what this step's CSV doesn't.
  // svelte-ignore state_referenced_locally
  const importHref = `${tenantBase(wizard.business!.type, wizard.business!.slug)}/settings/import?kind=items`;
  // RX-71: an Indian shop or cafe starts from the starter library.
  // svelte-ignore state_referenced_locally
  const library = offersStarterLibrary(wizard.business!, wizard.business!.subType);

  const CSV_PLACEHOLDER = [
    'name,price,category,description',
    retail
      ? 'Cotton T-shirt,499,Men,"Round neck, 100% cotton"'
      : 'Masala dosa,120,Breakfast,"Crisp, with chutney"',
  ].join(String.fromCharCode(10));
  let mode = $state<string>(library ? 'library' : 'template');
  let template = $state(templates[0]?.key ?? '');
  let csvText = $state('');
  let failure = $state<string | null>(null);
  /** Items/categories created in this visit (a fallback when the count can't be re-read). */
  let added = $state<{ items: number; categories: number } | null>(null);
  /**
   * CQ-13 (A-11): the business already sells something, from the server's
   * count, so a resumed wizard remembers items from an earlier visit (or
   * from Products). The stored flag only stands in when no count came back.
   */
  const hasItems = $derived(
    wizard.catalog ? wizard.catalog.items > 0 : wizard.server.completed?.catalog === true,
  );
  const closed = $derived(hasItems || added !== null);
  /** "Products added: 12 items in 3 categories" from the server count; this visit's tally otherwise. */
  const doneText = $derived.by(() => {
    if (wizard.catalog && wizard.catalog.items > 0)
      return m.onboarding_cat_menu_added({ vertical, summary: catalogSummary(wizard.catalog) });
    if (added)
      return m.onboarding_cat_added({ summary: summaryText(added.items, added.categories) });
    return hasItems
      ? m.onboarding_cat_menu_added({ vertical, summary: m.onboarding_cat_done() })
      : null;
  });

  const preview = $derived(csvText.trim() ? parseMenuCsv(csvText) : null);
  const validRows = $derived(preview?.rows.filter((r) => r.errors.length === 0) ?? []);
  const badRows = $derived(preview ? preview.rows.length - validRows.length : 0);

  // Manual mode
  const itemName = new FormField('', (v) => (v.trim() ? null : m.onboarding_cat_rule_name()));
  const itemPrice = new FormField('', (v) =>
    parsePrice(v) === null ? m.onboarding_cat_rule_price() : null,
  );
  const itemCategory = new FormField('', (v) =>
    v.trim() ? null : m.onboarding_cat_rule_category(),
  );
  // Retail by hand: sizes × colours become variants once the item exists.
  let sizesText = $state('');
  let coloursText = $state('');
  const splitList = (v: string) => [
    ...new Map(
      v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => [x.toLowerCase(), x] as const),
    ).values(),
  ];
  let categories = $state<MenuCategory[]>([]);
  let manualAdded = $state<string[]>([]);

  $effect(() => {
    if (mode === 'manual') void refreshCategories();
  });

  async function refreshCategories() {
    try {
      categories = await fetchMenuCategories(browserStaffClient(), businessId);
    } catch {
      /* suggestions only */
    }
  }

  function summaryText(items: number, cats: number): string {
    return m.onboarding_cat_summary({
      items: m.onboarding_cat_items({ count: items }),
      categories: m.onboarding_cat_categories({ count: cats }),
    });
  }

  function record(result: { items: number; categories: number }) {
    added = {
      items: (added?.items ?? 0) + result.items,
      categories: (added?.categories ?? 0) + result.categories,
    };
    // The summary is the server's count of everything, not this visit's tally (V-19).
    void wizard.refreshCatalog();
  }

  async function addTemplate() {
    failure = null;
    busy = true;
    try {
      record(await seedMenuTemplate(browserStaffClient(), businessId, template));
    } catch (error) {
      failure = presentCatalogError(error);
    } finally {
      busy = false;
    }
  }

  async function importCsv() {
    failure = null;
    if (validRows.length === 0) {
      failure = m.onboarding_cat_no_valid_rows();
      return;
    }
    busy = true;
    try {
      record(
        await importMenu(
          browserStaffClient(),
          businessId,
          validRows.map((r) => ({
            name: r.name,
            price: r.price!,
            category: r.category,
            ...(r.description ? { description: r.description } : {}),
            // i18n PR 4: name_hi / name_mr (… description_*) columns.
            ...(r.translations ? { translations: r.translations } : {}),
          })),
        ),
      );
      csvText = '';
    } catch (error) {
      failure = presentCatalogError(error);
    } finally {
      busy = false;
    }
  }

  async function addItem(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    if (!validateFields([itemName, itemPrice, itemCategory])) return;
    busy = true;
    try {
      // ONB-FR-15: existing categories match case-insensitively; a new name is
      // created first. Read uncached so another tab's category is seen.
      await refreshCategories();
      const wanted = itemCategory.value.trim();
      let category = categories.find((c) => c.name.toLowerCase() === wanted.toLowerCase());
      let newCategory = 0;
      if (!category) {
        category = await createMenuCategory(browserStaffClient(), businessId, wanted);
        newCategory = 1;
      }
      const name = itemName.value.trim();
      const price = parsePrice(itemPrice.value)!;
      const axes = [
        { key: 'colour', label: m.catalog_gen_axis_colour(), values: splitList(coloursText) },
        { key: 'size', label: m.catalog_gen_axis_size(), values: splitList(sizesText) },
      ].filter((a) => a.values.length > 0);
      if (retail && axes.length > 0) {
        const created = await createCatalogItem(browserStaffClient(), businessId, {
          name,
          price,
          categoryId: category.id,
          isAvailable: true,
        });
        record({ items: 1, categories: newCategory });
        try {
          await generateVariants(browserStaffClient(), businessId, created.id, {
            ...(created.version !== undefined && { expectedVersion: created.version }),
            axes,
            barcode: 'internal',
            // The default SKU pattern starts with the style code.
            styleCode: styleFromName(name),
          });
        } catch (error) {
          // The item is saved; its variants can be made again in Products.
          failure = m.onboarding_cat_variants_failed({ name, reason: presentCatalogError(error) });
        }
      } else {
        await createMenuItem(browserStaffClient(), businessId, {
          name,
          price,
          categoryId: category.id,
        });
        record({ items: 1, categories: newCategory });
      }
      manualAdded = [...manualAdded, name];
      itemName.reset('');
      itemPrice.reset('');
      sizesText = '';
      coloursText = '';
      itemName.ref?.focus();
      await refreshCategories();
    } catch (error) {
      failure = presentCatalogError(error);
    } finally {
      busy = false;
    }
  }

  function presentCatalogError(error: unknown): string {
    const presented = toPresentedError(error);
    if (presented.kind === 'feature-disabled') return m.onboarding_cat_menu_off({ vertical });
    return presented.message;
  }

  async function readCsvFile(files: File[]) {
    const file = files[0];
    if (!file) return;
    if (file.size > 1024 * 1024) {
      failure = m.onboarding_cat_file_big();
      return;
    }
    csvText = await file.text();
  }

  export async function submit(): Promise<void> {
    if (!added && !hasItems) {
      failure = m.onboarding_cat_need_item();
      return;
    }
    if (added) await wizard.refreshCatalog();
    await wizard.complete(finalSummary());
  }

  /** Stored for older readers of `summaries`; the step list derives it from the count. */
  function finalSummary(): string | null {
    const count = wizard.catalog;
    if (count && count.items > 0) return catalogSummary(count);
    if (added) return summaryText(added.items, added.categories);
    return wizard.server.summaries?.catalog ?? null;
  }

  const modeOptions = $derived([
    ...(library
      ? [
          {
            value: 'library',
            label: m.onboarding_cat_mode_library(),
            description: m.onboarding_cat_mode_library_desc(),
          },
        ]
      : []),
    {
      value: 'template',
      label: m.onboarding_cat_mode_template(),
      description: m.onboarding_cat_mode_template_desc({ vertical }),
    },
    {
      value: 'csv',
      label: m.onboarding_cat_mode_csv(),
      description: m.onboarding_cat_mode_csv_desc(),
    },
    {
      value: 'manual',
      label: m.onboarding_cat_mode_manual(),
      description: m.onboarding_cat_mode_manual_desc(),
    },
  ]);
</script>

<div class="flex flex-col gap-6">
  {#if !canWrite}
    <Alert tone="info" role="none">{m.onboarding_cat_no_write({ vertical })}</Alert>
  {/if}
  {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}

  {#if doneText}
    <div
      class="flex items-start gap-3 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-success-soft-foreground"
    >
      <Icon name="check-circle" class="mt-0.5 size-5 shrink-0" />
      <div class="flex flex-col gap-0.5 text-sm" role="status">
        <p class="font-medium" data-testid="catalog-done">{doneText}</p>
        <p>{m.onboarding_cat_edit_later({ vertical })}</p>
      </div>
    </div>
  {/if}

  <Field.Root disabled={!canWrite}>
    <Field.Label>{m.onboarding_cat_how({ vertical })}</Field.Label>
    <RadioGroup options={modeOptions} bind:value={mode} />
  </Field.Root>

  {#if mode === 'library'}
    <section aria-label={m.catalog_starter_title()}>
      <StarterLibraryPicker
        {businessId}
        businessType={wizard.business!.type}
        subType={wizard.business!.subType}
        currency={wizard.business!.currency}
        {canWrite}
        bind:busy
        onAdded={(r) => {
          if (r.itemsCreated > 0)
            record({ items: r.itemsCreated, categories: r.categoriesCreated });
        }}
      />
    </section>
  {:else if mode === 'template'}
    <section class="flex flex-col gap-4" aria-label={m.onboarding_cat_templates()}>
      {#if closed}
        <p class="text-sm text-muted-foreground">
          {m.onboarding_cat_templates_closed({ vertical })}
        </p>
      {:else}
        <Field.Root disabled={!canWrite || busy}>
          <Field.Label>{m.onboarding_cat_template()}</Field.Label>
          <RadioGroup
            options={templates.map((t) => ({
              value: t.key,
              label: templateLabel(t.key, t.label),
              description: m.onboarding_cat_template_desc({
                items: t.items,
                categories: t.categories,
              }),
            }))}
            bind:value={template}
          />
        </Field.Root>
        <div>
          <Button variant="secondary" loading={busy} disabled={!canWrite} onclick={addTemplate}
            >{m.onboarding_cat_add_menu({ vertical })}</Button
          >
        </div>
      {/if}
    </section>
  {:else if mode === 'csv'}
    <section class="flex flex-col gap-4" aria-label={m.onboarding_cat_csv_label()}>
      {#if retail && canWrite}
        <!-- CQ-13 (V-7): a shop's sheet has sizes, colours, barcodes, MRP and HSN; the full import reads them. -->
        <Alert tone="info" title={m.onboarding_cat_retail_import_title()}>
          {m.onboarding_cat_retail_import_body()}
          {#snippet actions()}
            <Button size="sm" href={importHref}>{m.onboarding_cat_open_full_import()}</Button>
          {/snippet}
        </Alert>
      {/if}
      {#if closed}
        <p class="text-sm text-muted-foreground">
          {m.onboarding_cat_import_closed({ vertical })}
        </p>
      {:else}
        <Field.Root disabled={!canWrite || busy}>
          <Field.Label>{m.onboarding_cat_paste_rows()}</Field.Label>
          <Textarea
            rows={6}
            showCount={false}
            spellcheck={false}
            class="font-mono text-sm"
            placeholder={CSV_PLACEHOLDER}
            bind:value={csvText}
          />
          <Field.Description>
            {m.onboarding_cat_columns_hint()}
          </Field.Description>
        </Field.Root>
        <!-- R-11: the import button sits under the box, not below the preview table. -->
        <div class="flex flex-wrap items-center gap-2">
          {#if preview}
            <Button
              variant="secondary"
              size="sm"
              loading={busy}
              disabled={!canWrite || validRows.length === 0}
              onclick={importCsv}
              data-testid="csv-import"
            >
              {m.onboarding_cat_import_n({ count: validRows.length })}
            </Button>
          {/if}
          <FileButton
            accept=".csv,text/csv"
            size="sm"
            disabled={!canWrite || busy}
            onSelect={readCsvFile}
          >
            {m.onboarding_cat_upload_csv()}
          </FileButton>
        </div>
        {#if preview && preview.unreadColumns > 0}
          <div data-testid="csv-unread">
            <Alert tone="warning" title={m.onboarding_cat_unread_title()}>
              {preview.ignoredColumns.length
                ? m.onboarding_cat_unread_named({ columns: preview.ignoredColumns.join(', ') })
                : m.onboarding_cat_unread_unnamed()}
              {m.onboarding_cat_unread_use_import()}
              {#snippet actions()}
                <Button size="sm" variant="outline" href={importHref}
                  >{m.onboarding_cat_open_import()}</Button
                >
              {/snippet}
            </Alert>
          </div>
        {/if}
        {#if preview}
          <div class="flex flex-col gap-2">
            <p class="text-sm text-muted-foreground" aria-live="polite">
              {#if badRows}<RichText
                  text={m.onboarding_cat_ready_bad({ count: slot('count'), bad: slot('bad') })}
                  >{#snippet part(name)}{#if name === 'bad'}<span
                        class="font-medium text-destructive">{badRows}</span
                      >{:else}<span class="font-medium text-foreground">{validRows.length}</span
                      >{/if}{/snippet}</RichText
                >{:else}<RichText text={m.onboarding_cat_ready({ count: slot('count') })}
                  >{#snippet part()}<span class="font-medium text-foreground"
                      >{validRows.length}</span
                    >{/snippet}</RichText
                >{/if}
            </p>
            <div class="max-h-72 overflow-auto border-y">
              <table class="w-full text-sm">
                <caption class="sr-only">{m.onboarding_cat_rows_caption()}</caption>
                <thead class="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" class="px-3 py-2 font-medium">{m.onboarding_cat_col_row()}</th>
                    <th scope="col" class="px-3 py-2 font-medium">{m.onboarding_cat_col_name()}</th>
                    <th scope="col" class="px-3 py-2 text-right font-medium"
                      >{m.onboarding_cat_col_price()}</th
                    >
                    <th scope="col" class="px-3 py-2 font-medium"
                      >{m.onboarding_cat_col_category()}</th
                    >
                  </tr>
                </thead>
                <tbody class="divide-y">
                  {#each preview.rows as row (row.line)}
                    <tr class={row.errors.length ? 'bg-destructive-soft/40' : ''}>
                      <th
                        scope="row"
                        class="px-3 py-2 text-left font-normal text-muted-foreground tabular-nums"
                        >{row.line}</th
                      >
                      <td class="px-3 py-2">
                        {row.name || '—'}
                        {#if row.errors.length}
                          <span class="block text-xs font-medium text-destructive"
                            >{row.errors.map(csvErrorText).join('. ')}</span
                          >
                        {/if}
                      </td>
                      <td class="px-3 py-2 text-right tabular-nums"
                        >{row.price !== null
                          ? formatMoney(row.price, 'INR')
                          : row.priceText || '—'}</td
                      >
                      <td class="px-3 py-2">{row.category}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </div>
        {/if}
      {/if}
    </section>
  {:else}
    <section class="flex flex-col gap-4" aria-label={m.onboarding_cat_add_item_label()}>
      <form class="flex flex-col gap-4" onsubmit={addItem} novalidate>
        <div class="grid gap-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Field.Root required disabled={!canWrite || busy}>
            <Field.Label>{m.onboarding_cat_item_name()}</Field.Label>
            <Input
              placeholder={m.onboarding_cat_example_item({ vertical })}
              maxlength={100}
              bind:value={itemName.value}
              bind:ref={itemName.ref}
              onblur={itemName.blur}
            />
            <Field.Error message={itemName.error} />
          </Field.Root>
          <Field.Root required disabled={!canWrite || busy}>
            <Field.Label>{m.onboarding_cat_price_rupees()}</Field.Label>
            <Input
              inputmode="decimal"
              placeholder={retail ? '499' : '120'}
              class="tabular-nums"
              bind:value={itemPrice.value}
              bind:ref={itemPrice.ref}
              onblur={itemPrice.blur}
            />
            <Field.Error message={itemPrice.error} />
          </Field.Root>
        </div>
        <Field.Root required disabled={!canWrite || busy}>
          <Field.Label>{m.onboarding_cat_col_category()}</Field.Label>
          <Input
            placeholder={m.onboarding_cat_example_category({ vertical })}
            maxlength={50}
            bind:value={itemCategory.value}
            bind:ref={itemCategory.ref}
            onblur={itemCategory.blur}
          />
          {#if itemCategory.error}
            <Field.Error message={itemCategory.error} />
          {:else}
            <Field.Description>{m.onboarding_cat_category_hint()}</Field.Description>
          {/if}
        </Field.Root>
        {#if categories.length}
          <div class="flex flex-wrap gap-2" aria-label={m.onboarding_cat_your_categories()}>
            {#each categories as c (c.id)}
              <Button
                size="sm"
                variant={itemCategory.value.trim().toLowerCase() === c.name.toLowerCase()
                  ? 'secondary'
                  : 'outline'}
                aria-pressed={itemCategory.value.trim().toLowerCase() === c.name.toLowerCase()}
                onclick={() => itemCategory.reset(c.name)}
              >
                {c.name}
              </Button>
            {/each}
          </div>
        {/if}
        {#if retail}
          <div class="grid gap-4 sm:grid-cols-2">
            <Field.Root disabled={!canWrite || busy}>
              <Field.Label
                >{m.onboarding_cat_sizes()}
                <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
                ></Field.Label
              >
              <Input
                placeholder={m.onboarding_cat_sizes_example()}
                maxlength={500}
                bind:value={sizesText}
              />
            </Field.Root>
            <Field.Root disabled={!canWrite || busy}>
              <Field.Label
                >{m.onboarding_cat_colours()}
                <span class="font-normal text-muted-foreground">{m.catalog_optional()}</span
                ></Field.Label
              >
              <Input
                placeholder={m.onboarding_cat_colours_example()}
                maxlength={500}
                bind:value={coloursText}
              />
            </Field.Root>
            <p class="text-sm text-muted-foreground sm:col-span-2">
              {m.onboarding_cat_variants_hint()}
            </p>
          </div>
        {/if}
        <div>
          <Button type="submit" variant="secondary" loading={busy} disabled={!canWrite}>
            {manualAdded.length ? m.onboarding_cat_add_another() : m.onboarding_cat_add_item()}
          </Button>
        </div>
      </form>
      {#if manualAdded.length}
        <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>{m.onboarding_cat_added_label()}</span>
          {#each manualAdded as item, i (i)}<Badge tone="success">{item}</Badge>{/each}
        </div>
      {/if}
    </section>
  {/if}
</div>
