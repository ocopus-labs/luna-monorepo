<script lang="ts">
  import {
    ApiError,
    createStation,
    toPresentedError,
    updateStation,
    type StationRow,
  } from '@ocopus/client-core';
  import { Alert, Button, Checkbox, Field, Input, RadioGroup, Sheet } from '@ocopus/ui';
  import { useMedia } from '$lib/tables/media.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { STATION_COLOURS } from './colours';

  /**
   * Add or edit a kitchen station (SET-FR-46): name, a display colour (stored
   * as data) and the categories it prints. A category already on another
   * active station is shown with that station's name and can't be picked;
   * the server's 409 lands on the category field.
   */
  interface Props {
    open: boolean;
    station: StationRow | null;
    stations: readonly StationRow[];
    categories: readonly { id: string; name: string }[];
    nextSortOrder: number;
    onSaved: () => void | Promise<void>;
  }

  let {
    open = $bindable(false),
    station,
    stations,
    categories,
    nextSortOrder,
    onSaved,
  }: Props = $props();
  const ws = settingsWorkspace();
  const wide = useMedia('(min-width: 768px)');

  let name = $state('');
  let colour = $state<string>(STATION_COLOURS[0].value);
  let picked = $state<string[]>([]);
  let tried = $state(false);
  let saving = $state(false);
  let failure = $state<string | null>(null);
  let categoryError = $state<string | null>(null);

  $effect(() => {
    if (open) {
      name = station?.name ?? '';
      colour = station?.displayColor || STATION_COLOURS[0].value;
      picked = [...(station?.categoryIds ?? [])];
      tried = false;
      failure = null;
      categoryError = null;
    }
  });

  /** Category id → the other active station that already prints it. */
  const takenBy = $derived(
    new Map(
      stations
        .filter((s) => s.isActive && s.id !== station?.id)
        .flatMap((s) => s.categoryIds.map((c) => [c, s.name] as const)),
    ),
  );
  const nameError = $derived(
    !tried
      ? null
      : !name.trim()
        ? 'Give the station a name, like Tandoor or Bar.'
        : name.trim().length > 50
          ? 'Keep it to 50 characters.'
          : null,
  );
  const colourOptions = $derived(
    STATION_COLOURS.some((c) => c.value === colour)
      ? STATION_COLOURS
      : [{ value: colour, label: 'Current colour' }, ...STATION_COLOURS],
  );

  function toggle(id: string, on: boolean) {
    picked = on ? [...new Set([...picked, id])] : picked.filter((p) => p !== id);
    categoryError = null;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    if (!name.trim() || name.trim().length > 50) return;
    saving = true;
    failure = null;
    categoryError = null;
    try {
      const body = { name: name.trim(), displayColor: colour, categoryIds: picked };
      if (station) await updateStation(ws.client, ws.businessId, station.id, body);
      else await createStation(ws.client, ws.businessId, { ...body, sortOrder: nextSortOrder });
      open = false;
      await onSaved();
    } catch (error) {
      const message = toPresentedError(error).message;
      if (error instanceof ApiError && error.status === 409 && /assigned/i.test(message)) {
        categoryError = message;
      } else {
        failure = message;
      }
    } finally {
      saving = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side={wide.matches ? 'right' : 'bottom'} class="flex flex-col gap-0 p-0 md:w-[min(28rem,100%-3rem)]">
    <form class="flex min-h-0 flex-1 flex-col" novalidate onsubmit={save}>
      <Sheet.Header class="border-b px-6 pt-6 pb-4 pr-14">
        <Sheet.Title>{station ? `Edit ${station.name}` : 'Add a kitchen station'}</Sheet.Title>
        <Sheet.Description>
          Kitchen tickets for the categories you pick print at this station.
        </Sheet.Description>
      </Sheet.Header>

      <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        {#if failure}<Alert tone="destructive" role="alert">{failure}</Alert>{/if}
        <Field.Root invalid={!!nameError} required>
          <Field.Label>Name</Field.Label>
          <Input bind:value={name} maxlength={50} placeholder="Tandoor" />
          <Field.Error message={nameError} />
        </Field.Root>

        <div class="flex flex-col gap-2">
          <p id="station-colour" class="text-sm font-medium text-foreground">Colour</p>
          <RadioGroup
            options={colourOptions}
            bind:value={colour}
            variant="card"
            columns={2}
            aria-labelledby="station-colour"
          >
            {#snippet trailing(option)}
              <span
                class="size-4 shrink-0 rounded-full ring-1 ring-border"
                style="background-color: {option.value}"
                aria-hidden="true"
              ></span>
            {/snippet}
          </RadioGroup>
          <p class="text-sm text-muted-foreground">Marks this station's tickets on the kitchen display.</p>
        </div>

        <fieldset class="flex flex-col gap-2" aria-describedby={categoryError ? 'station-cat-error' : undefined}>
          <legend class="pb-2 text-sm font-medium text-foreground">Categories</legend>
          {#if categories.length === 0}
            <p class="text-sm text-muted-foreground">
              Your menu has no categories yet. Add them in Menu, then come back.
            </p>
          {:else}
            <ul class="flex flex-col divide-y border-y">
              {#each categories as category (category.id)}
                {@const other = takenBy.get(category.id)}
                <li class="py-3">
                  <Field.Root
                    orientation="horizontal"
                    disabled={!!other}
                    class="flex-nowrap items-center gap-3"
                  >
                    <Checkbox
                      checked={picked.includes(category.id)}
                      disabled={!!other}
                      onCheckedChange={(v) => toggle(category.id, v === true)}
                    />
                    <Field.Label class="flex-1 text-sm text-foreground">{category.name}</Field.Label>
                    {#if other}<span class="text-xs text-muted-foreground">On {other}</span>{/if}
                  </Field.Root>
                </li>
              {/each}
            </ul>
          {/if}
          {#if categoryError}
            <p id="station-cat-error" class="text-sm font-medium text-destructive" role="alert">
              {categoryError}
            </p>
          {/if}
        </fieldset>
      </div>

      <Sheet.Footer class="flex-row justify-end gap-2 border-t px-6 py-4">
        <Button variant="ghost" onclick={() => (open = false)} disabled={saving}>Cancel</Button>
        <Button type="submit" loading={saving}>{station ? 'Save station' : 'Add station'}</Button>
      </Sheet.Footer>
    </form>
  </Sheet.Content>
</Sheet.Root>
