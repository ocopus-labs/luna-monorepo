<script lang="ts">
  import {
    applyImportBatch,
    deleteImportTemplate,
    dryRunImport,
    errorRowsCsv,
    fetchImportTemplates,
    importKeys,
    importTemplatePath,
    inspectImport,
    mappingFromTemplate,
    runImport,
    saveImportTemplate,
    templateFromMapping,
    toPresentedError,
    type ImportDryRun,
    type ImportErrorRow,
    type ImportInspect,
    type ImportProgress,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    IMPORT_ENTITIES,
    verticalOf,
    type ImportEntity,
    type ImportMapping,
    type ImportPreset,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { PageHeader, Stepper, toast, type StepperStep } from '@ocopus/ui';
  import { downloadApiFileOrToast, saveText } from '$lib/files/save';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import ImportApplyStep from './ImportApplyStep.svelte';
  import ImportMapStep from './ImportMapStep.svelte';
  import ImportReviewStep from './ImportReviewStep.svelte';
  import ImportUploadStep from './ImportUploadStep.svelte';
  import { issueText, kindLabel } from './labels';

  /**
   * RX-16: Settings › Import, a five-step wizard (Upload → Map columns →
   * Review → Import → Done). The file stays on this device and goes with
   * every call; the server parses it each time and keeps only the run's
   * counts. The review is the server's dry run (nothing written); the import
   * sends 500 rows a call and can pause, continue, or pick up a stopped run
   * when the same file is chosen again.
   */
  interface Props {
    ws: SettingsWorkspace;
    initialKind?: string | null;
  }

  let { ws, initialKind = null }: Props = $props();

  type Step = 'upload' | 'map' | 'review' | 'apply' | 'done';
  const STEPS: readonly Step[] = ['upload', 'map', 'review', 'apply', 'done'];

  const vertical = $derived(verticalOf(ws.type));
  const features = $derived(new Set(ws.access.enabledFeatures));
  const unavailable = $derived.by(() => {
    const out: Partial<Record<ImportEntity, string>> = {};
    if (!features.has('menu') && !features.has('services')) {
      out.items = m.import_kind_off({ feature: kindLabel('items', vertical) });
    }
    if (!features.has('inventory')) {
      out.stock = m.import_kind_off({ feature: m.nav_inventory() });
      out.suppliers = m.import_kind_off({ feature: m.nav_inventory() });
    }
    return out;
  });
  const firstKind = (): ImportEntity => {
    const asked = IMPORT_ENTITIES.find((e) => e === initialKind);
    return asked ?? 'items';
  };

  let step = $state<Step>('upload');
  // svelte-ignore state_referenced_locally
  let entity = $state<ImportEntity>(firstKind());
  let preset = $state<ImportPreset>('luna');
  let file = $state<File | null>(null);
  let inspect = $state<ImportInspect | null>(null);
  let mapping = $state<ImportMapping>({});
  let templateId = $state('');
  let asOf = $state('');
  let dry = $state<ImportDryRun | null>(null);
  let progress = $state<ImportProgress | null>(null);
  let runState = $state<'running' | 'paused' | 'failed' | 'done'>('running');
  let busy = $state(false);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let stop: AbortController | null = null;

  const today = $derived(new Intl.DateTimeFormat('en-CA', { timeZone: ws.timezone }).format(new Date()));

  const templates = createQuery(() => ({
    queryKey: importKeys.templates(ws.businessId, entity),
    queryFn: () => fetchImportTemplates(ws.client, ws.businessId, entity),
    enabled: step === 'map',
  }));

  const stepLabel: Record<Step, () => string> = {
    upload: m.import_step_upload,
    map: m.import_step_map,
    review: m.import_step_review,
    apply: m.import_step_apply,
    done: m.import_step_done,
  };
  const steps = $derived<StepperStep[]>(
    STEPS.map((id, i) => {
      const at = STEPS.indexOf(step);
      const locked = step === 'apply' || step === 'done';
      return {
        id,
        label: stepLabel[id](),
        state: i < at ? 'done' : i === at ? 'current' : 'upcoming',
        // Back to an earlier step only before anything was written.
        reachable: !locked && i < at,
      };
    }),
  );

  const message = (e: unknown) => toPresentedError(e).message;

  function reset(keepKind = true) {
    step = 'upload';
    file = null;
    inspect = null;
    mapping = {};
    templateId = '';
    dry = null;
    progress = null;
    error = null;
    if (!keepKind) entity = firstKind();
  }

  async function readFile(f: File) {
    file = f;
    inspect = null;
    dry = null;
    error = null;
    busy = true;
    try {
      inspect = await inspectImport(ws.client, ws.businessId, { file: f, entity, preset });
      mapping = { ...inspect.mapping };
      templateId = '';
    } catch (e) {
      error = message(e);
    } finally {
      busy = false;
    }
  }

  function setEntity(e: ImportEntity) {
    if (e === entity) return;
    entity = e;
    if (file) void readFile(file);
  }

  function setPreset(p: ImportPreset) {
    preset = p;
    if (file) void readFile(file);
  }

  function setMapping(field: string, column: number | null) {
    const next: ImportMapping = {};
    for (const [k, v] of Object.entries(mapping)) {
      if (k !== field && v !== column) next[k] = v;
    }
    if (column !== null) next[field] = column;
    mapping = next;
    dry = null;
  }

  function useTemplate(id: string) {
    templateId = id;
    const t = templates.data?.find((x) => x.id === id);
    mapping = t && inspect ? mappingFromTemplate(t.mapping, inspect.headers) : { ...(inspect?.mapping ?? {}) };
    dry = null;
  }

  async function saveTemplate(name: string) {
    if (!inspect) return;
    saving = true;
    try {
      const t = await saveImportTemplate(ws.client, ws.businessId, {
        entity,
        name,
        mapping: templateFromMapping(mapping, inspect.headers),
      });
      await templates.refetch();
      templateId = t.id;
      toast.success(m.import_map_saved());
    } catch (e) {
      toast.error(message(e));
    } finally {
      saving = false;
    }
  }

  async function deleteTemplate(id: string) {
    try {
      await deleteImportTemplate(ws.client, ws.businessId, id);
      templateId = '';
      await templates.refetch();
    } catch (e) {
      toast.error(message(e));
    }
  }

  async function check() {
    if (!file) return;
    busy = true;
    error = null;
    try {
      dry = await dryRunImport(ws.client, ws.businessId, file, {
        entity,
        mapping,
        asOf: asOf || undefined,
      });
      step = 'review';
    } catch (e) {
      error = message(e);
    } finally {
      busy = false;
    }
  }

  async function apply(from = 0, runId?: string) {
    if (!file) return;
    const f = file;
    step = 'apply';
    runState = 'running';
    error = null;
    stop = new AbortController();
    try {
      const out = await runImport(
        (start, id) =>
          applyImportBatch(ws.client, ws.businessId, f, {
            entity,
            mapping,
            asOf: asOf || undefined,
            runId: id,
            from: start,
          }),
        {
          from,
          runId,
          signal: stop.signal,
          onProgress: (p) => (progress = mergeErrors(progress, p, from)),
          nextRowOf: (e) => {
            const pe = toPresentedError(e);
            const next = (pe.details as { nextRow?: unknown } | undefined)?.nextRow;
            return pe.code === 'IMPORT_OUT_OF_STEP' && typeof next === 'number' ? next : null;
          },
        },
      );
      if (out.nextRow >= out.totalRows) {
        runState = 'done';
        step = 'done';
      } else {
        runState = 'paused';
      }
    } catch (e) {
      runState = 'failed';
      error = message(e);
    }
  }

  /** Error rows of a run that was continued keep the earlier batches' rows. */
  function mergeErrors(
    before: ImportProgress | null,
    now: ImportProgress,
    from: number,
  ): ImportProgress {
    if (!before || from === 0) return now;
    const seen = new Set(now.errors.map((r) => r.line));
    return { ...now, errors: [...before.errors.filter((r) => !seen.has(r.line)), ...now.errors] };
  }

  function continueRun() {
    void apply(progress?.nextRow ?? 0, progress?.runId);
  }

  function resume() {
    const r = inspect?.resume;
    if (!r) return;
    mapping = { ...r.mapping };
    void apply(r.nextRow, r.runId);
  }

  function downloadErrors(rows: readonly ImportErrorRow[]) {
    if (!inspect || !file) return;
    const csv = errorRowsCsv(inspect.headers, rows, (i) => issueText(entity, i), {
      row: m.import_col_row(),
      problem: m.import_errors_csv_problem(),
    });
    const base = file.name.replace(/\.[^.]+$/, '');
    void saveText(csv, `${base}-to-fix.csv`, 'text/csv;charset=utf-8');
  }

  function selectStep(id: string) {
    const target = id as Step;
    if (STEPS.indexOf(target) < STEPS.indexOf(step) && step !== 'apply' && step !== 'done') {
      step = target;
    }
  }
</script>

<div class="flex flex-col gap-6">
  <PageHeader title={m.import_title()} description={m.import_lead()} />
  <div class="@container">
    <div class="flex flex-col gap-8 @3xl:flex-row @3xl:gap-10">
      <Stepper
        {steps}
        label={m.import_steps_label()}
        onSelect={selectStep}
        class="shrink-0 @3xl:w-48"
      />
      <div class="min-w-0 flex-1">
        {#if step === 'upload'}
          <ImportUploadStep
            {entity}
            {preset}
            {file}
            {vertical}
            {unavailable}
            resume={inspect?.resume ?? null}
            {busy}
            {error}
            onEntity={setEntity}
            onPreset={setPreset}
            onFile={(f) => void readFile(f)}
            onTemplate={() =>
              void downloadApiFileOrToast(
                importTemplatePath(ws.businessId, entity),
                `luna-${entity}-template.xlsx`,
              )}
            onNext={() => {
              if (inspect) step = 'map';
              else if (file) void readFile(file).then(() => inspect && (step = 'map'));
            }}
            onResume={resume}
          />
        {:else if step === 'map' && inspect && file}
          <ImportMapStep
            {entity}
            fileName={file.name}
            {inspect}
            {mapping}
            asOf={asOf || today}
            {today}
            templates={templates.data ?? []}
            {templateId}
            {busy}
            {saving}
            {error}
            onMapping={setMapping}
            onAsOf={(d) => (asOf = d)}
            onTemplate={useTemplate}
            onDeleteTemplate={(id) => void deleteTemplate(id)}
            onSaveTemplate={(n) => void saveTemplate(n)}
            onBack={() => (step = 'upload')}
            onCheck={() => void check()}
          />
        {:else if step === 'review' && dry}
          <ImportReviewStep
            {entity}
            {dry}
            tenant={ws.tenant}
            {busy}
            onBack={() => (step = 'map')}
            onStart={() => void apply()}
            onDownloadErrors={() => downloadErrors(dry?.errors ?? [])}
          />
        {:else if (step === 'apply' || step === 'done') && file}
          <ImportApplyStep
            {entity}
            fileName={file.name}
            totalRows={inspect?.totalRows ?? progress?.totalRows ?? 0}
            {progress}
            state={runState}
            {error}
            currency={ws.currency}
            tenant={ws.tenant}
            client={ws.client}
            businessId={ws.businessId}
            onPause={() => stop?.abort()}
            onContinue={continueRun}
            onDownloadErrors={() => downloadErrors(progress?.errors ?? [])}
            onAnother={() => reset()}
          />
        {/if}
      </div>
    </div>
  </div>
</div>
