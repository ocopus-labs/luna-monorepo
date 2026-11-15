<script lang="ts">
  import {
    brandCatalogKeys,
    brandImportTemplatePath,
    dryRunBrandImport,
    errorRowsCsv,
    inspectBrandImport,
    isBrandOwner,
    runBrandImport,
    toPresentedError,
    type ImportDryRun,
    type ImportErrorRow,
    type ImportInspect,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import type { ImportMapping } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, FileButton, Icon, PageEmpty, Progress, Section } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { downloadApiFileOrToast, saveText } from '$lib/files/save';
  import { hqLocked } from '$lib/hq/admin';
  import ImportMapStep from '$lib/import/ImportMapStep.svelte';
  import ImportReviewStep from '$lib/import/ImportReviewStep.svelte';
  import { issueText } from '$lib/import/labels';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalogue › Import (ML-5, VE-1): a product sheet straight into the
   * brand catalogue, through the same steps as a location's import (choose
   * a file → map columns → review the server's dry run → import 500 rows at
   * a time). Items only; rows a location already sells as its own item are
   * rows to fix (share those from that location, which links every copy).
   * Owners only, while HQ is writable.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const writable = $derived(owner && (coverage?.writable ?? false));
  const env = publicEnv();
  const queryClient = useQueryClient();
  const catalog = brandCatalogQuery(() => brand?.id ?? null);
  const client = browserStaffClient();

  type Step = 'upload' | 'map' | 'review' | 'apply' | 'done';
  let step = $state<Step>('upload');
  let file = $state<File | null>(null);
  let inspect = $state<ImportInspect | null>(null);
  let mapping = $state<ImportMapping>({});
  let dry = $state<ImportDryRun | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let done = $state(0);
  let result = $state<{
    counts: { create: number; update: number; skip: number; error: number };
    errors: ImportErrorRow[];
  } | null>(null);

  const message = (e: unknown) => toPresentedError(e).message;

  async function readFile(f: File) {
    if (!brand) return;
    file = f;
    busy = true;
    error = null;
    try {
      inspect = await inspectBrandImport(client, brand.id, { file: f });
      mapping = { ...inspect.mapping };
      step = 'map';
    } catch (e) {
      error = message(e);
    } finally {
      busy = false;
    }
  }

  function setMapping(field: string, column: number | null) {
    const next: ImportMapping = {};
    for (const [k, v] of Object.entries(mapping)) {
      if (k !== field && v !== column) next[k] = v;
    }
    if (column !== null) next[field] = column;
    mapping = next;
  }

  async function check() {
    if (!brand || !file) return;
    busy = true;
    error = null;
    try {
      dry = await dryRunBrandImport(client, brand.id, { file, mapping });
      step = 'review';
    } catch (e) {
      error = message(e);
    } finally {
      busy = false;
    }
  }

  async function start() {
    if (!brand || !file) return;
    step = 'apply';
    error = null;
    done = 0;
    try {
      result = await runBrandImport(client, brand.id, {
        file,
        mapping,
        onBatch: (b) => (done = b.nextRow),
      });
      step = 'done';
      await queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(brand.id) });
    } catch (e) {
      error = message(e);
    }
  }

  function downloadErrors(rows: readonly ImportErrorRow[]) {
    if (!inspect || !file) return;
    const csv = errorRowsCsv(inspect.headers, rows, (i) => issueText('items', i), {
      row: m.import_col_row(),
      problem: m.import_errors_csv_problem(),
    });
    void saveText(csv, `${file.name.replace(/\.[^.]+$/, '')}-to-fix.csv`, 'text/csv;charset=utf-8');
  }

  function reset() {
    step = 'upload';
    file = null;
    inspect = null;
    dry = null;
    result = null;
    error = null;
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_imp_title(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_imp_title()}</title
  ></svelte:head
>

{#if brand}
  {#if !writable}
    <PageEmpty kind="locked" {...hqLocked(owner, owner ? 'readonly' : 'write')} />
  {:else}
    <Section title={m.hq_cat_imp_title()} description={m.hq_cat_imp_lead()} level={2}>
      {#if step === 'upload'}
        <div class="flex flex-col gap-6">
          <Field.Root required>
            <Field.Label>{m.import_file_label()}</Field.Label>
            <Field.Description>{m.import_file_desc()}</Field.Description>
            <div class="flex flex-wrap items-center gap-3">
              <FileButton
                accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={busy || !catalog.data}
                onSelect={(files) => files[0] && void readFile(files[0])}
              >
                <Icon name="upload" size={16} />{m.import_choose_file()}
              </FileButton>
              {#if busy}<span class="text-sm text-muted-foreground">{m.import_reading()}</span>{/if}
            </div>
            {#if error}<Field.Error>{error}</Field.Error>{/if}
          </Field.Root>
          <p class="text-sm text-muted-foreground">{m.hq_cat_imp_photos()}</p>
          <div class="border-t pt-6">
            <Button
              variant="ghost"
              onclick={() =>
                void downloadApiFileOrToast(
                  brandImportTemplatePath(brand.id),
                  'luna-items-template.xlsx',
                )}
            >
              <Icon name="download" size={16} />{m.import_template_download()}
            </Button>
          </div>
        </div>
      {:else if step === 'map' && inspect && file}
        <ImportMapStep
          entity="items"
          fileName={file.name}
          {inspect}
          {mapping}
          asOf=""
          today=""
          templates={[]}
          templateId=""
          {busy}
          saving={false}
          {error}
          saveTemplates={false}
          onMapping={setMapping}
          onAsOf={() => {}}
          onTemplate={() => {}}
          onDeleteTemplate={() => {}}
          onSaveTemplate={() => {}}
          onBack={reset}
          onCheck={() => void check()}
        />
      {:else if step === 'review' && dry}
        <ImportReviewStep
          entity="items"
          {dry}
          tenant={`/franchise/${encodeURIComponent(brand.slug)}`}
          {busy}
          onBack={() => (step = 'map')}
          onStart={() => void start()}
          onDownloadErrors={() => downloadErrors(dry?.errors ?? [])}
        />
      {:else if step === 'apply'}
        <div class="flex flex-col gap-4">
          <Progress
            value={done}
            max={Math.max(inspect?.totalRows ?? 1, 1)}
            label={m.hq_cat_imp_running({
              done: String(done),
              total: String(inspect?.totalRows ?? 0),
            })}
          />
          {#if error}
            <Alert tone="destructive">{error}</Alert>
            <div><Button onclick={() => void start()}>{m.common_retry()}</Button></div>
          {/if}
        </div>
      {:else if step === 'done' && result}
        {@const r = result}
        <div class="flex flex-col gap-4">
          <Alert tone={r.counts.error ? 'warning' : 'success'} role="status">
            {m.hq_cat_imp_done({
              created: String(r.counts.create),
              updated: String(r.counts.update),
              errors: String(r.counts.error),
            })}
          </Alert>
          <div class="flex flex-wrap gap-3">
            {#if r.errors.length}
              <Button variant="outline" onclick={() => downloadErrors(r.errors)}
                ><Icon name="download" size={16} />{m.hq_cat_imp_errors()}</Button
              >
            {/if}
            <Button variant="ghost" onclick={reset}>{m.hq_cat_imp_another()}</Button>
          </div>
        </div>
      {/if}
    </Section>
  {/if}
{/if}
