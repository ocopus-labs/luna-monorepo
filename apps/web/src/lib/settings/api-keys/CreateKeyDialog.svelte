<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    createApiKey,
    fetchGrantable,
    settingsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import type { ApiKeyCatalogue } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    ErrorState,
    Field,
    Input,
    SegmentedControl,
    Skeleton,
  } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import ExpiryField from './ExpiryField.svelte';
  import {
    areaEmptyUnder,
    expiryInstant,
    grantLabel,
    refusalOf,
    templatePermissions,
    type AccessTemplate,
    type ExpiryChoice,
    type Refusal,
  } from './present';

  /**
   * Create a key (ai12). Every option comes from `grantable` (what this
   * caller may give), labelled by the catalogue (BE-KEY-10). "Read only" is
   * preselected; neither template ever adds `destructive`, which is its own
   * owner-only checkbox (D14). Expiry is required (D13). Refusals come back
   * coded and are shown where they happened (BE-KEY-03).
   */
  interface Props {
    open: boolean;
    ws: SettingsWorkspace;
    catalogue: ApiKeyCatalogue;
    online: boolean;
    onCreated: (created: { secret: string; name: string }) => void;
  }

  let { open = $bindable(false), ws, catalogue, online, onCreated }: Props = $props();

  const grantable = createQuery(() => ({
    queryKey: settingsKeys.grantable(ws.businessId),
    queryFn: () => fetchGrantable(ws.client, ws.businessId),
    staleTime: 0,
    enabled: open,
  }));

  const TEMPLATES = $derived([
    { value: 'read', label: m.settings_keys_read_only() },
    { value: 'write', label: m.settings_keys_read_write() },
    { value: 'custom', label: m.settings_keys_custom() },
  ]);

  let name = $state('');
  let template = $state<AccessTemplate>('read');
  let areas = $state<string[]>([]);
  let custom = $state<string[]>([]);
  let destructive = $state(false);
  let expiry = $state<ExpiryChoice>('90');
  let customDate = $state('');
  let tried = $state(false);
  let busy = $state(false);
  let refusal = $state<Refusal | null>(null);

  const granted = $derived(grantable.data?.permissions ?? []);
  const canDestructive = $derived(grantable.data?.scopes.includes('destructive') ?? false);
  const labelOf = (id: string) => grantLabel(catalogue, id);

  /** Grantable areas in catalogue order, with only the permissions this caller holds. */
  const areaRows = $derived.by(() => {
    const scopes = new Set(grantable.data?.scopes ?? []);
    const held = new Set(granted);
    return catalogue.scopes
      .filter((s) => !s.destructive && scopes.has(s.id))
      .map((s) => ({
        ...s,
        perms: [...s.read, ...s.write].filter((p, i, all) => held.has(p) && all.indexOf(p) === i),
      }))
      .filter((s) => s.perms.length > 0);
  });

  const usable = $derived(
    template === 'custom'
      ? areaRows
      : areaRows.filter(
          (a) => !areaEmptyUnder(template as 'read' | 'write', a.id, catalogue, granted),
        ),
  );
  const allSelected = $derived(usable.length > 0 && usable.every((a) => areas.includes(a.id)));

  const permissions = $derived.by(() => {
    if (template !== 'custom') {
      return templatePermissions(template, areas, catalogue, granted);
    }
    const inAreas = new Set(areaRows.filter((a) => areas.includes(a.id)).flatMap((a) => a.perms));
    return custom.filter((p) => inAreas.has(p));
  });

  const permLabel = (id: string) => catalogue.permissions.find((p) => p.id === id);

  const expiresAt = $derived(
    expiryInstant(expiry, customDate, ws.timezone, catalogue.maxExpiryDays),
  );

  const errors = $derived({
    name: !name.trim()
      ? m.settings_keys_err_name()
      : name.trim().length > 100
        ? m.settings_keep_to({ max: 100 })
        : '',
    areas: areas.length === 0 ? m.settings_keys_err_areas() : '',
    permissions:
      areas.length > 0 && permissions.length === 0
        ? template === 'custom'
          ? m.settings_keys_err_permissions()
          : m.settings_keys_err_nothing_to_read()
        : '',
    expiry: !expiresAt ? m.settings_keys_err_date() : '',
  });
  const shown = $derived(tried ? errors : { name: '', areas: '', permissions: '', expiry: '' });

  function toggle(list: string[], value: string, on: boolean): string[] {
    return on ? [...new Set([...list, value])] : list.filter((v) => v !== value);
  }

  function setTemplate(next: AccessTemplate) {
    if (next === 'custom' && template !== 'custom') {
      // Start Custom from what the current template would give.
      custom = templatePermissions(template, areas, catalogue, granted);
    }
    template = next;
    if (next === 'read') {
      destructive = false;
      areas = areas.filter((a) => !areaEmptyUnder('read', a, catalogue, granted));
    }
  }

  function toggleArea(id: string, on: boolean) {
    areas = toggle(areas, id, on);
    if (on && template === 'custom') {
      const row = areaRows.find((a) => a.id === id);
      const reads = row ? row.read.filter((p) => row.perms.includes(p)) : [];
      custom = [...new Set([...custom, ...reads])];
    }
  }

  function reset() {
    name = '';
    template = 'read';
    areas = [];
    custom = [];
    destructive = false;
    expiry = '90';
    customDate = '';
    tried = false;
    busy = false;
    refusal = null;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    refusal = null;
    if (Object.values(errors).some(Boolean) || !expiresAt) return;
    busy = true;
    try {
      const created = await createApiKey(ws.client, ws.businessId, {
        name: name.trim(),
        scopes: destructive ? [...areas, 'destructive'] : [...areas],
        permissions,
        expiresAt,
      });
      const keyName = name.trim();
      open = false;
      reset();
      onCreated({ secret: created.key, name: keyName });
    } catch (error) {
      refusal = refusalOf(error, labelOf, catalogue.limit);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root
  bind:open
  onOpenChange={(next) => {
    if (!next) reset();
  }}
>
  <Dialog.Content class="max-w-[35rem]" data-testid="create-key-dialog">
    <Dialog.Header>
      <Dialog.Title>{m.settings_keys_new_title()}</Dialog.Title>
      <Dialog.Description>
        {m.settings_keys_new_desc()}
      </Dialog.Description>
    </Dialog.Header>

    {#if grantable.isError}
      <ErrorState
        level={3}
        title={m.settings_keys_grantable_error()}
        message={m.settings_keys_grantable_error_body({
          message: toPresentedError(grantable.error).message,
        })}
        onRetry={() => grantable.refetch()}
        retrying={grantable.isFetching}
        class="items-start text-left"
      />
    {:else if !grantable.data}
      <div class="flex flex-col gap-4" aria-busy="true">
        <span class="sr-only">{m.settings_loading()}</span>
        <Skeleton class="h-11 w-full" />
        <Skeleton class="h-10 w-72 max-w-full" />
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-2">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}<Skeleton class="h-6 w-28" />{/each}
        </div>
      </div>
    {:else if areaRows.length === 0}
      <p class="text-sm text-muted-foreground" data-testid="nothing-grantable">
        {m.settings_keys_nothing_grantable()}
      </p>
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
      </Dialog.Footer>
    {:else}
      <form class="flex flex-col gap-6" novalidate onsubmit={submit}>
        <Field.Root invalid={!!shown.name} required>
          <Field.Label>{m.common_name()}</Field.Label>
          <Input
            bind:value={name}
            maxlength={100}
            placeholder={m.settings_keys_name_placeholder()}
            autocomplete="off"
          />
          <Field.Description>{m.settings_keys_name_hint()}</Field.Description>
          <Field.Error message={shown.name} />
        </Field.Root>

        <Field.Root>
          <Field.Label>{m.settings_keys_access()}</Field.Label>
          <SegmentedControl
            options={TEMPLATES}
            value={template}
            onValueChange={(v) => setTemplate(v as AccessTemplate)}
            block
          />
          <Field.Description>
            {template === 'read'
              ? m.settings_keys_access_read_hint()
              : template === 'write'
                ? m.settings_keys_access_write_hint()
                : m.settings_keys_access_custom_hint()}
          </Field.Description>
        </Field.Root>

        <fieldset
          class="flex min-w-0 flex-col gap-3"
          aria-describedby={shown.areas || shown.permissions
            ? 'key-areas-help key-areas-error'
            : 'key-areas-help'}
        >
          <legend class="sr-only">{m.settings_keys_areas()}</legend>
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm font-medium text-foreground" aria-hidden="true"
              >{m.settings_keys_areas()}</span
            >
            <Button
              variant="ghost"
              size="sm"
              onclick={() => (areas = allSelected ? [] : usable.map((a) => a.id))}
            >
              {allSelected ? m.common_clear() : m.settings_keys_select_all()}
            </Button>
          </div>
          <p id="key-areas-help" class="-mt-2 text-sm text-muted-foreground">
            {m.settings_keys_areas_hint()}
          </p>
          <div
            class={template === 'custom'
              ? 'flex flex-col divide-y border-y'
              : 'grid border-y py-1 sm:grid-cols-2 sm:gap-x-6'}
          >
            {#each areaRows as area (area.id)}
              {@const disabled = !usable.some((u) => u.id === area.id)}
              <div class="flex flex-col">
                <Field.Root
                  orientation="horizontal"
                  class="min-h-11 flex-nowrap items-center gap-3"
                  {disabled}
                >
                  <Checkbox
                    checked={areas.includes(area.id)}
                    {disabled}
                    onCheckedChange={(v) => toggleArea(area.id, v === true)}
                  />
                  <Field.Label class="flex-1 text-sm font-normal">{area.label}</Field.Label>
                  {#if disabled}
                    <span class="text-xs text-muted-foreground"
                      >{m.settings_keys_needs_write()}</span
                    >
                  {/if}
                </Field.Root>
                {#if template === 'custom' && areas.includes(area.id)}
                  <div
                    class="mb-2 ml-8 flex flex-wrap gap-x-5"
                    role="group"
                    aria-label={m.settings_keys_area_permissions({ area: area.label })}
                  >
                    {#each area.perms as perm (perm)}
                      {@const info = permLabel(perm)}
                      <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2">
                        <Checkbox
                          checked={custom.includes(perm)}
                          onCheckedChange={(v) => (custom = toggle(custom, perm, v === true))}
                        />
                        <Field.Label class="text-sm font-normal">
                          {info?.label ?? perm}
                          {#if info?.access === 'write'}<span class="text-muted-foreground">
                              {m.settings_keys_perm_change()}</span
                            >{/if}
                        </Field.Label>
                      </Field.Root>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
          {#if shown.areas || shown.permissions}
            <p id="key-areas-error" class="text-sm font-medium text-destructive" role="alert">
              {shown.areas || shown.permissions}
            </p>
          {/if}
        </fieldset>

        {#if canDestructive}
          <div class="flex flex-col gap-1 border-t pt-4">
            <Field.Root
              orientation="horizontal"
              class="flex-nowrap items-start gap-3"
              disabled={template === 'read'}
            >
              <Checkbox
                checked={destructive}
                disabled={template === 'read'}
                onCheckedChange={(v) => (destructive = v === true)}
                class="mt-0.5"
              />
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <Field.Label class="text-sm font-medium text-destructive"
                  >{m.settings_keys_destructive()}</Field.Label
                >
                <Field.Description>
                  {template === 'read'
                    ? m.settings_keys_destructive_read()
                    : m.settings_keys_destructive_hint()}
                </Field.Description>
              </div>
            </Field.Root>
          </div>
        {/if}

        <ExpiryField
          bind:choice={expiry}
          bind:custom={customDate}
          timeZone={ws.timezone}
          maxDays={catalogue.maxExpiryDays}
          error={shown.expiry || (refusal?.at === 'expiry' ? refusal.message : '')}
        />

        {#if refusal && refusal.at === 'form'}
          <Alert
            tone="destructive"
            title={refusal.kind === 'limit'
              ? m.settings_keys_limit_title()
              : m.settings_keys_create_failed()}
          >
            {refusal.message}
          </Alert>
        {/if}
        {#if !online}
          <Alert tone="warning">{m.settings_keys_offline_create()}</Alert>
        {/if}

        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)} disabled={busy}
            >{m.common_cancel()}</Button
          >
          <Button type="submit" loading={busy} disabled={!online} data-testid="create-key-submit"
            >{m.settings_keys_create()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
