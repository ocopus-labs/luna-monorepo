<script lang="ts">
  import type { ImportInspect } from '@ocopus/client-core';
  import {
    IMPORT_ENTITIES,
    type ImportEntity,
    type ImportPreset,
    type Vertical,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, FileButton, Icon, RadioGroup, Select } from '@ocopus/ui';
  import { kindDescription, kindLabel } from './labels';

  /**
   * RX-16 step 1: what is being imported, where the file came from, and
   * the file itself. Kinds whose feature is off are listed but can't be
   * picked, with the reason; the Luna template downloads per kind.
   */
  interface Props {
    entity: ImportEntity;
    preset: ImportPreset;
    file: File | null;
    vertical: Vertical;
    /** Why a kind can't be picked (feature off), by kind. */
    unavailable: Partial<Record<ImportEntity, string>>;
    resume: ImportInspect['resume'] | null;
    busy: boolean;
    error: string | null;
    onEntity: (e: ImportEntity) => void;
    onPreset: (p: ImportPreset) => void;
    onFile: (f: File) => void;
    onTemplate: () => void;
    onNext: () => void;
    onResume: () => void;
  }

  let {
    entity,
    preset,
    file,
    vertical,
    unavailable,
    resume,
    busy,
    error,
    onEntity,
    onPreset,
    onFile,
    onTemplate,
    onNext,
    onResume,
  }: Props = $props();

  const kinds = $derived(
    IMPORT_ENTITIES.map((e) => ({
      value: e,
      label: kindLabel(e, vertical),
      description: unavailable[e] ?? kindDescription(e),
      disabled: !!unavailable[e],
    })),
  );
  const presets = $derived([
    { value: 'luna', label: m.import_source_luna() },
    { value: 'vasy', label: m.import_source_vasy() },
  ]);
  const size = (bytes: number) =>
    bytes >= 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
</script>

<div class="flex max-w-2xl flex-col gap-8">
  <Field.Root required>
    <Field.Label>{m.import_kind_label()}</Field.Label>
    <RadioGroup
      variant="card"
      columns={2}
      name="import-kind"
      options={kinds}
      value={entity}
      onValueChange={(v) => onEntity(v as ImportEntity)}
    />
  </Field.Root>

  <Field.Root>
    <Field.Label>{m.import_source_label()}</Field.Label>
    <Select
      options={presets}
      value={preset}
      onValueChange={(v) => onPreset(v as ImportPreset)}
      class="w-full sm:w-80"
    />
    {#if preset === 'vasy'}
      <Field.Description>{m.import_source_vasy_desc()}</Field.Description>
    {/if}
  </Field.Root>

  <Field.Root required>
    <Field.Label>{m.import_file_label()}</Field.Label>
    <Field.Description>{m.import_file_desc()}</Field.Description>
    <div class="flex flex-wrap items-center gap-3">
      <FileButton
        accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        variant={file ? 'outline' : 'primary'}
        disabled={busy}
        onSelect={(files) => files[0] && onFile(files[0])}
      >
        <Icon name="upload" size={16} />{file ? m.import_change_file() : m.import_choose_file()}
      </FileButton>
      {#if file}
        <span class="min-w-0 truncate text-sm text-foreground tabular-nums"
          >{m.import_file_picked({ name: file.name, size: size(file.size) })}</span
        >
      {/if}
    </div>
    {#if error}<Field.Error>{error}</Field.Error>{/if}
  </Field.Root>

  {#if resume && file}
    <Alert tone="info" title={m.import_resume_title({ row: resume.nextRow, total: resume.totalRows })}>
      {m.import_resume_body()}
      {#snippet actions()}
        <Button size="sm" onclick={onResume} disabled={busy}>{m.import_resume()}</Button>
      {/snippet}
    </Alert>
  {/if}

  <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-6">
    <Button variant="ghost" onclick={onTemplate}>
      <Icon name="download" size={16} />{m.import_template_download()}
    </Button>
    <Button onclick={onNext} disabled={!file || busy}>
      {busy ? m.import_reading() : m.import_next()}
    </Button>
  </div>
</div>
