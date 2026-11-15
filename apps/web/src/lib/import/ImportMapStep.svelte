<script lang="ts">
  import {
    importFieldsOf,
    type ImportInspect,
    type ImportTemplate,
  } from '@ocopus/client-core';
  import {
    missingRequiredFields,
    type ImportEntity,
    type ImportMapping,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    Field,
    IconButton,
    Input,
    Select,
    SettingRow,
    SettingsGroup,
    countText,
  } from '@ocopus/ui';
  import { fieldLabel } from './labels';

  /**
   * RX-16 step 2: one row per field (required first) with the file's column
   * it reads from and that column's first value, so a wrong match shows
   * itself. A saved mapping applies to this file's headers; the current
   * one can be saved under a name for the next file from the same system.
   */
  interface Props {
    entity: ImportEntity;
    fileName: string;
    inspect: ImportInspect;
    mapping: ImportMapping;
    asOf: string;
    today: string;
    templates: readonly ImportTemplate[];
    templateId: string;
    busy: boolean;
    saving: boolean;
    error: string | null;
    onMapping: (field: string, column: number | null) => void;
    onAsOf: (date: string) => void;
    onTemplate: (id: string) => void;
    onDeleteTemplate: (id: string) => void;
    onSaveTemplate: (name: string) => void;
    onBack: () => void;
    onCheck: () => void;
    /** ML-5: the brand import keeps no saved mappings (they are per business). */
    saveTemplates?: boolean;
  }

  let {
    entity,
    fileName,
    inspect,
    mapping,
    asOf,
    today,
    templates,
    templateId,
    busy,
    saving,
    error,
    onMapping,
    onAsOf,
    onTemplate,
    onDeleteTemplate,
    onSaveTemplate,
    onBack,
    onCheck,
    saveTemplates = true,
  }: Props = $props();

  const NONE = '-';
  let templateName = $state('');

  const fields = $derived(importFieldsOf(entity));
  const columns = $derived([
    { value: NONE, label: m.import_map_none() },
    ...inspect.headers.map((h, i) => ({ value: String(i), label: h || `#${i + 1}` })),
  ]);
  const missing = $derived(missingRequiredFields(entity, mapping));
  const takesBalance = $derived(
    (entity === 'suppliers' || entity === 'customers') && mapping.openingBalance !== undefined,
  );
  const templateOptions = $derived([
    { value: '', label: m.import_map_template_guess() },
    ...templates.map((t) => ({ value: t.id, label: t.name })),
  ]);
  const example = (column: number | undefined) => {
    if (column === undefined) return null;
    const v = inspect.sample.find((r) => (r[column] ?? '').trim() !== '')?.[column];
    return v ? m.import_map_example({ value: v.length > 40 ? `${v.slice(0, 40)}…` : v }) : null;
  };
</script>

<div class="flex flex-col gap-8">
  <div class="flex flex-col gap-6">
      {#if templates.length}
        <Field.Root>
          <Field.Label>{m.import_map_template()}</Field.Label>
          <div class="flex items-center gap-2">
            <Select
              options={templateOptions}
              value={templateId}
              onValueChange={onTemplate}
              class="w-full sm:w-80"
            />
            {#if templateId}
              <IconButton
                icon="trash"
                label={m.import_map_template_delete()}
                onclick={() => onDeleteTemplate(templateId)}
              />
            {/if}
          </div>
        </Field.Root>
      {/if}

      <SettingsGroup
        title={m.import_map_title()}
        description={m.import_map_lead({ line: inspect.headerLine })}
      >
        {#snippet aside()}
          <span class="text-sm text-muted-foreground tabular-nums"
            >{m.import_map_rows({ count: countText(inspect.totalRows), name: fileName })}</span
          >
        {/snippet}
        {#each fields as def (def.key)}
          {@const col = mapping[def.key]}
          <SettingRow
            label={fieldLabel(entity, def.key)}
            description={example(col) ?? (def.required ? m.import_map_required() : undefined)}
          >
            {#snippet control()}
              <Select
                aria-label={fieldLabel(entity, def.key)}
                options={columns}
                value={col === undefined ? NONE : String(col)}
                onValueChange={(v) => onMapping(def.key, v === NONE ? null : Number(v))}
                class="w-full sm:w-64"
              />
            {/snippet}
          </SettingRow>
        {/each}
      </SettingsGroup>

      {#if takesBalance}
        <Field.Root required>
          <Field.Label>{m.import_as_of_label()}</Field.Label>
          <Field.Description>{m.import_as_of_desc()}</Field.Description>
          <Input
            type="date"
            value={asOf}
            max={today}
            oninput={(e) => onAsOf((e.currentTarget as HTMLInputElement).value)}
            class="w-full sm:w-56"
          />
        </Field.Root>
      {/if}

      {#if saveTemplates}<Field.Root>
        <Field.Label>{m.import_map_save_label()}</Field.Label>
        <Field.Description>{m.import_map_save_desc()}</Field.Description>
        <div class="flex flex-wrap items-center gap-2">
          <Input bind:value={templateName} maxlength={60} class="w-full sm:w-64" />
          <Button
            variant="outline"
            disabled={!templateName.trim() || saving}
            onclick={() => onSaveTemplate(templateName.trim())}>{m.import_map_save()}</Button
          >
        </div>
      </Field.Root>{/if}
  </div>

  <div class="flex flex-col gap-3 border-t pt-6">
    {#if missing.length}
      <p class="text-sm text-warning-ink">
        {m.import_map_missing({ fields: missing.map((f) => fieldLabel(entity, f)).join(', ') })}
      </p>
    {/if}
    {#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <Button variant="ghost" onclick={onBack}>{m.import_back()}</Button>
      <Button onclick={onCheck} disabled={busy || missing.length > 0 || (takesBalance && !asOf)}>
        {busy ? m.import_checking() : m.import_check()}
      </Button>
    </div>
  </div>
</div>
