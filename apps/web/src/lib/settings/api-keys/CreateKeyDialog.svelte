<script lang="ts">
  import {
    createApiKey,
    fetchGrantable,
    settingsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import type { ApiKeyCatalogue } from '@ocopus/domain';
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

  const TEMPLATES = [
    { value: 'read', label: 'Read only' },
    { value: 'write', label: 'Read and write' },
    { value: 'custom', label: 'Custom' },
  ];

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
      ? 'Give the key a name.'
      : name.trim().length > 100
        ? 'Keep it to 100 characters.'
        : '',
    areas: areas.length === 0 ? 'Choose at least one area.' : '',
    permissions:
      areas.length > 0 && permissions.length === 0
        ? template === 'custom'
          ? 'Choose at least one permission.'
          : 'These areas have nothing to read. Choose Read and write, or other areas.'
        : '',
    expiry: !expiresAt ? 'Choose a date between tomorrow and a year from today.' : '',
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
  <Dialog.Content
    class="max-w-[35rem] max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none"
    data-testid="create-key-dialog"
  >
    <Dialog.Header>
      <Dialog.Title>New API key</Dialog.Title>
      <Dialog.Description>
        Actions are recorded as you. Give the key only what the software needs.
      </Dialog.Description>
    </Dialog.Header>

    {#if grantable.isError}
      <ErrorState
        level={3}
        title="Couldn’t load what you can grant"
        message="{toPresentedError(grantable.error).message} Creating a key is off until it loads."
        onRetry={() => grantable.refetch()}
        retrying={grantable.isFetching}
        class="items-start text-left"
      />
    {:else if !grantable.data}
      <div class="flex flex-col gap-4" aria-busy="true">
        <span class="sr-only">Loading…</span>
        <Skeleton class="h-11 w-full" />
        <Skeleton class="h-10 w-72 max-w-full" />
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-2">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}<Skeleton class="h-6 w-28" />{/each}
        </div>
      </div>
    {:else if areaRows.length === 0}
      <p class="text-sm text-muted-foreground" data-testid="nothing-grantable">
        You have no permissions you can give a key. Ask an owner if you need one.
      </p>
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>Close</Button>
      </Dialog.Footer>
    {:else}
      <form class="flex flex-col gap-6" novalidate onsubmit={submit}>
        <Field.Root invalid={!!shown.name} required>
          <Field.Label>Name</Field.Label>
          <Input bind:value={name} maxlength={100} placeholder="Tally sync" autocomplete="off" />
          <Field.Description
            >So you can tell it apart later, e.g. the software using it.</Field.Description
          >
          <Field.Error message={shown.name} />
        </Field.Root>

        <Field.Root>
          <Field.Label>Access</Field.Label>
          <SegmentedControl
            options={TEMPLATES}
            value={template}
            onValueChange={(v) => setTemplate(v as AccessTemplate)}
            block
          />
          <Field.Description>
            {template === 'read'
              ? 'Can look things up. Can’t change anything.'
              : template === 'write'
                ? 'Can look things up and make everyday changes in the areas below.'
                : 'Choose each permission yourself.'}
          </Field.Description>
        </Field.Root>

        <fieldset
          class="flex min-w-0 flex-col gap-3"
          aria-describedby={shown.areas || shown.permissions
            ? 'key-areas-help key-areas-error'
            : 'key-areas-help'}
        >
          <legend class="sr-only">Areas</legend>
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm font-medium text-foreground" aria-hidden="true">Areas</span>
            <Button
              variant="ghost"
              size="sm"
              onclick={() => (areas = allSelected ? [] : usable.map((a) => a.id))}
            >
              {allSelected ? 'Clear' : 'Select all'}
            </Button>
          </div>
          <p id="key-areas-help" class="-mt-2 text-sm text-muted-foreground">
            What the key can reach. Areas whose feature is off are skipped.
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
                    <span class="text-xs text-muted-foreground">Needs read and write</span>
                  {/if}
                </Field.Root>
                {#if template === 'custom' && areas.includes(area.id)}
                  <div
                    class="mb-2 ml-8 flex flex-wrap gap-x-5"
                    role="group"
                    aria-label="{area.label} permissions"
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
                              · change</span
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
                  >Destructive actions</Field.Label
                >
                <Field.Description>
                  {template === 'read'
                    ? 'Only for keys that can make changes.'
                    : 'Allow this key to delete, refund and cancel, and to take payments or change prices. Use only for software you control.'}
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
            title={refusal.kind === 'limit' ? 'Key limit reached' : 'Couldn’t create the key'}
          >
            {refusal.message}
          </Alert>
        {/if}
        {#if !online}
          <Alert tone="warning">You’re offline. Creating a key needs a connection.</Alert>
        {/if}

        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)} disabled={busy}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!online} data-testid="create-key-submit"
            >Create key</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
