<script lang="ts">
  import { scopeLabel } from './labels';
  import {
    ApiError,
    createApiKey,
    fetchGrantable,
    settingsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { RESOURCE_LABELS } from '@ocopus/domain';
  import { Button, Checkbox, Dialog, ErrorState, Field, Input, Select, Skeleton } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import KeyReveal from './KeyReveal.svelte';

  /**
   * Create an API key (SET-FR-61/62). Every option comes from
   * `GET …/api-keys/grantable`, so the picker offers exactly what the server
   * lets this caller grant (`destructive` only for owners, never in Select
   * all). A failed load shows the error, not a fallback catalogue.
   */
  interface Props {
    open: boolean;
    ws: SettingsWorkspace;
    onCreated: () => void;
  }

  let { open = $bindable(false), ws, onCreated }: Props = $props();

  const grantable = createQuery(() => ({
    queryKey: settingsKeys.grantable(ws.businessId),
    queryFn: () => fetchGrantable(ws.client, ws.businessId),
    staleTime: 0,
    enabled: open,
  }));

  let name = $state('');
  let expiry = $state('90');
  let scopes = $state<string[]>([]);
  let permissions = $state<string[]>([]);
  let tried = $state(false);
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let rawKey = $state('');

  const EXPIRY = [
    { value: 'never', label: 'Never' },
    { value: '7', label: '7 days' },
    { value: '30', label: '30 days' },
    { value: '90', label: '90 days' },
    { value: '365', label: '1 year' },
  ];

  const labels = $derived(RESOURCE_LABELS[ws.type] ?? RESOURCE_LABELS.restaurant ?? {});
  const groups = $derived.by(() => {
    const byResource: Record<string, string[]> = {};
    for (const p of grantable.data?.permissions ?? []) {
      const resource = p.split(':')[0] ?? p;
      (byResource[resource] ??= []).push(p);
    }
    return Object.entries(byResource).map(([resource, perms]) => ({
      resource,
      label:
        (labels as Record<string, string>)[resource] ??
        resource.charAt(0).toUpperCase() + resource.slice(1).replace(/-/g, ' '),
      perms,
    }));
  });
  const selectable = $derived((grantable.data?.scopes ?? []).filter((s) => s !== 'destructive'));
  // "Select all" never includes `destructive`; one test for label and action.
  const allScopes = $derived(selectable.length > 0 && selectable.every((s) => scopes.includes(s)));

  const errors = $derived({
    name: !name.trim()
      ? 'Give the key a name.'
      : name.length > 100
        ? 'Keep it to 100 characters.'
        : '',
    scopes: scopes.length === 0 ? 'Choose at least one scope.' : '',
    permissions: permissions.length === 0 ? 'Choose at least one permission.' : '',
  });
  const shown = $derived(tried ? errors : { name: '', scopes: '', permissions: '' });

  function toggle(list: string[], value: string, on: boolean): string[] {
    return on ? [...new Set([...list, value])] : list.filter((v) => v !== value);
  }

  function reset() {
    name = '';
    expiry = '90';
    scopes = [];
    permissions = [];
    tried = false;
    failure = null;
    rawKey = '';
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    if (errors.name || errors.scopes || errors.permissions) return;
    busy = true;
    failure = null;
    try {
      const expiresAt =
        expiry === 'never'
          ? undefined
          : new Date(Date.now() + Number(expiry) * 86_400_000).toISOString();
      const created = await createApiKey(ws.client, ws.businessId, {
        name: name.trim(),
        scopes,
        permissions,
        ...(expiresAt ? { expiresAt } : {}),
      });
      rawKey = created.key;
      onCreated();
    } catch (error) {
      failure =
        error instanceof ApiError ? toPresentedError(error).message : 'Something went wrong.';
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
  <Dialog.Content class="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
    <Dialog.Header>
      <Dialog.Title>{rawKey ? 'Key created' : 'New API key'}</Dialog.Title>
      <Dialog.Description>
        {rawKey
          ? 'Copy it into your integration now.'
          : 'For integrations and AI assistants that act on this business.'}
      </Dialog.Description>
    </Dialog.Header>

    {#if rawKey}
      <KeyReveal value={rawKey} />
      <Dialog.Footer>
        <Button onclick={() => (open = false)}>Done</Button>
      </Dialog.Footer>
    {:else if grantable.isError}
      <ErrorState
        level={3}
        title="Couldn't load what you can grant"
        message="{toPresentedError(grantable.error).message} Creating a key is off until it loads."
        onRetry={() => grantable.refetch()}
        retrying={grantable.isFetching}
        class="items-start text-left"
      />
    {:else if !grantable.data}
      <div class="flex flex-col gap-3" aria-busy="true">
        <Skeleton class="h-11 w-full" /><Skeleton class="h-24 w-full" /><Skeleton
          class="h-24 w-full"
        />
      </div>
    {:else}
      <form class="flex flex-col gap-5" novalidate onsubmit={submit}>
        <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
          <Field.Root invalid={!!shown.name} required>
            <Field.Label>Name</Field.Label>
            <Input bind:value={name} maxlength={100} placeholder="Tally sync" />
            <Field.Error message={shown.name} />
          </Field.Root>
          <Field.Root>
            <Field.Label>Expires</Field.Label>
            <Select options={EXPIRY} bind:value={expiry} />
          </Field.Root>
        </div>

        <fieldset
          class="flex flex-col gap-2"
          aria-describedby={shown.scopes ? 'key-scopes-error' : undefined}
        >
          <legend class="float-left text-sm font-medium text-foreground">Scopes</legend>
          <div class="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onclick={() =>
                (scopes = allScopes
                  ? scopes.filter((s) => s === 'destructive')
                  : [...new Set([...scopes, ...selectable])])}
            >
              {allScopes ? 'Clear' : 'Select all'}
            </Button>
          </div>
          <div class="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            {#each grantable.data.scopes as scope (scope)}
              <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2">
                <Checkbox
                  checked={scopes.includes(scope)}
                  onCheckedChange={(v) => (scopes = toggle(scopes, scope, v === true))}
                />
                <Field.Label class="text-sm font-normal">{scopeLabel(scope)}</Field.Label>
              </Field.Root>
            {/each}
          </div>
          {#if shown.scopes}<p id="key-scopes-error" class="text-sm font-medium text-destructive">
              {shown.scopes}
            </p>{/if}
        </fieldset>

        <fieldset
          class="flex flex-col gap-2"
          aria-describedby={shown.permissions ? 'key-perms-error' : undefined}
        >
          <legend class="float-left text-sm font-medium text-foreground">Permissions</legend>
          <div class="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onclick={() =>
                (permissions =
                  permissions.length === grantable.data!.permissions.length
                    ? []
                    : [...grantable.data!.permissions])}
            >
              {permissions.length === grantable.data.permissions.length ? 'Clear' : 'Select all'}
            </Button>
          </div>
          <div class="flex flex-col divide-y border-y">
            {#each groups as group (group.resource)}
              <div class="flex flex-col gap-1 py-2">
                <p class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {group.label}
                </p>
                <div class="flex flex-wrap gap-x-4">
                  {#each group.perms as perm (perm)}
                    <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2">
                      <Checkbox
                        checked={permissions.includes(perm)}
                        onCheckedChange={(v) =>
                          (permissions = toggle(permissions, perm, v === true))}
                      />
                      <Field.Label class="text-sm font-normal"
                        >{perm.split(':')[1] ?? perm}</Field.Label
                      >
                    </Field.Root>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
          {#if shown.permissions}<p
              id="key-perms-error"
              class="text-sm font-medium text-destructive"
            >
              {shown.permissions}
            </p>{/if}
        </fieldset>

        {#if failure}<p class="text-sm font-medium text-destructive" role="alert">{failure}</p>{/if}

        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)} disabled={busy}>Cancel</Button>
          <Button type="submit" loading={busy}>Create key</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
