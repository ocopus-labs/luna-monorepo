<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    FLOOR_API,
    LayoutHistory,
    addItems,
    duplicateItems,
    layoutDirty,
    newLayoutId,
    removeItems,
    saveFloorLayout,
    createFloorArea,
    uploadFloorImage,
    updateItems,
    type FloorLayout,
    type LayoutItem,
    type LayoutTable,
  } from '@ocopus/client-core';
  import {
    FLOOR_FIXTURE_KINDS,
    TABLE_LIMITS,
    TABLE_SHAPE_LABELS,
    align,
    clampInside,
    DEFAULT_FIXTURE_SIZES,
    defaultTableSize,
    distribute,
    gridPlacement,
    nextTableNumber,
    type AlignMode,
    type FloorFixtureKind,
    type Placed,
  } from '@ocopus/domain/browser';
  import {
    Button,
    ConfirmDialog,
    Dialog,
    DropdownMenu,
    Field,
    FileButton,
    FloorCanvas,
    FixtureShape,
    TableShape,
    Icon,
    IconButton,
    Input,
    QuantityStepper,
    SegmentedControl,
    Select,
    Switch,
    cn,
    toast,
    type CanvasFixture,
    type CanvasPatch,
    type CanvasTable,
  } from '@ocopus/ui';
  import { floorImageHref } from '$lib/media/image';
  import { ApiError } from '@ocopus/client-core';
  import { untrack } from 'svelte';
  import { canvasAreaOf, fixtureLabel, presetLabel, shapeLabel } from './format';
  import { writeMessage } from './errors';
  import { inField } from './media.svelte';
  import type { TablesWorkspace } from './workspace';

  /**
   * The floor-plan editor (tables-brief §4.5; T13, T14, T15). MANAGER+, from
   * 768 px. A palette of tables by shape and seats and of room fixtures; the
   * canvas with multi-select, drag with guides, resize and rotate; a
   * properties panel (table number, name, seats, shape, size, rotation;
   * fixture label; the room's size and photo with opacity, scale, offset and
   * lock); undo / redo, duplicate, delete, align and distribute; quick start
   * "add N tables in a grid". Save is explicit and atomic with the floor API
   * (409 → reload latest, the draft kept); before it, tables save one by one
   * and the room stays a draft on this screen.
   */
  interface Props {
    w: TablesWorkspace;
    layout: FloorLayout;
    section: string;
    /** Every table number in the business, for new numbers. */
    numbers: readonly string[];
    onSaved: () => void;
    onDone: () => void;
  }
  let { w, layout, section, numbers, onSaved, onDone }: Props = $props();

  // A draft: seeded from the server layout, re-seeded when it changes while nothing is unsaved (FND-FR-33).
  let saved = $state<FloorLayout>(untrack(() => layout));
  let draft = $state<FloorLayout>(untrack(() => layout));
  $effect(() => {
    const next = layout;
    untrack(() => {
      if (!layoutDirty(saved, draft) && status !== 'saving') {
        saved = next;
        draft = next;
      }
    });
  });
  const history = new LayoutHistory();
  let canUndo = $state(false);
  let canRedo = $state(false);
  let selection = $state<string[]>([]);
  let inspector = $state(true);
  let status = $state<'idle' | 'saving' | 'saved' | 'failed' | 'conflict'>('idle');
  let failure = $state<string | null>(null);
  let pendingRoom = $state(false);
  const dirty = $derived(layoutDirty(saved, draft));

  function change(next: FloorLayout) {
    history.push(draft);
    draft = next;
    canUndo = history.canUndo;
    canRedo = history.canRedo;
    if (status === 'saved') status = 'idle';
  }
  function undo() {
    const prev = history.undo(draft);
    if (prev) draft = prev;
    canUndo = history.canUndo;
    canRedo = history.canRedo;
  }
  function redo() {
    const next = history.redo(draft);
    if (next) draft = next;
    canUndo = history.canUndo;
    canRedo = history.canRedo;
  }

  const size = $derived({ width: draft.area.width, height: draft.area.height });
  const keepInside = (i: LayoutItem): LayoutItem => ({ ...i, ...clampInside(i as Placed, size) });

  function onTransform(patches: CanvasPatch[]) {
    const byId = new Map(patches.map((p) => [p.id, p]));
    change({
      ...draft,
      items: draft.items.map((i) => {
        const p = byId.get(i.id);
        if (!p) return i;
        const { id: _id, ...geo } = p;
        void _id;
        return keepInside({ ...i, ...geo } as LayoutItem);
      }),
    });
  }

  // ── Palette ─────────────────────────────────────────────────────────
  type Preset = { label: string; shape: string; seats: number; needsApi?: boolean };
  const PRESETS: Preset[] = [
    { label: '2-top round', shape: 'round', seats: 2 },
    { label: '4-top round', shape: 'round', seats: 4 },
    { label: '2-top square', shape: 'square', seats: 2 },
    { label: '4-top square', shape: 'square', seats: 4 },
    { label: '6-top rectangle', shape: 'rectangle', seats: 6 },
    { label: '8-top rectangle', shape: 'rectangle', seats: 8 },
    { label: '8-top oval', shape: 'oval', seats: 8 },
    { label: 'Booth for 4', shape: 'booth', seats: 4, needsApi: true },
    { label: 'High-top for 2', shape: 'high_top', seats: 2, needsApi: true },
    { label: 'High-top for 4', shape: 'high_top', seats: 4, needsApi: true },
  ];
  const presets = $derived(PRESETS.filter((p) => FLOOR_API.layout || !p.needsApi));
  const takenNumbers = () => [
    ...numbers,
    ...draft.items.filter((i): i is LayoutTable => i.kind === 'table').map((t) => t.number),
  ];
  const centre = $derived({ x: draft.area.width / 2, y: draft.area.height / 2 });

  function addTable(p: Preset) {
    const s = defaultTableSize(p.shape, p.seats);
    const number = nextTableNumber(takenNumbers());
    const item: LayoutTable = {
      kind: 'table',
      id: newLayoutId('new'),
      tableId: null,
      number,
      name: number,
      shape: p.shape,
      capacity: p.seats,
      x: centre.x,
      y: centre.y,
      width: s.width,
      height: s.height,
      rotation: 0,
      seatLayout: null,
    };
    change(addItems(draft, [item]));
    selection = [item.id];
  }
  function addFixture(kind: FloorFixtureKind) {
    const s = DEFAULT_FIXTURE_SIZES[kind];
    const id = newLayoutId('fx');
    change(
      addItems(draft, [
        {
          kind: 'fixture',
          id,
          fixture: kind,
          x: centre.x,
          y: centre.y,
          width: s.width,
          height: s.height,
          rotation: 0,
          label: kind === 'label' || kind === 'zone' ? fixtureLabel(kind) : null,
          color: null,
        },
      ]),
    );
    selection = [id];
  }

  // Quick start: N tables in a grid
  let gridOpen = $state(false);
  let gridCount = $state(8);
  let gridCols = $state(4);
  let gridPreset = $state('4-top square');
  function addGrid() {
    const p = PRESETS.find((x) => x.label === gridPreset) ?? PRESETS[3]!;
    const s = defaultTableSize(p.shape, p.seats);
    const totalW = gridCols * s.width + (gridCols - 1) * 120;
    const origin = { x: Math.max(40, (draft.area.width - totalW) / 2), y: 80 };
    const taken = takenNumbers();
    const items: LayoutTable[] = gridPlacement(gridCount, gridCols, s, origin).map((pt) => {
      const number = nextTableNumber(taken);
      taken.push(number);
      return {
        kind: 'table',
        id: newLayoutId('new'),
        tableId: null,
        number,
        name: number,
        shape: p.shape,
        capacity: p.seats,
        ...pt,
        width: s.width,
        height: s.height,
        rotation: 0,
        seatLayout: null,
      };
    });
    change(
      addItems(
        draft,
        items.map((i) => keepInside(i) as LayoutTable),
      ),
    );
    selection = items.map((i) => i.id);
    gridOpen = false;
  }

  // ── Selection actions ───────────────────────────────────────────────
  const selectedItems = $derived(draft.items.filter((i) => selection.includes(i.id)));
  const one = $derived(selectedItems.length === 1 ? selectedItems[0]! : null);

  function remove() {
    if (!selection.length) return;
    change(removeItems(draft, new Set(selection)));
    selection = [];
  }
  function duplicate() {
    if (!selection.length) return;
    const r = duplicateItems(draft, new Set(selection), (taken) =>
      nextTableNumber([...numbers, ...taken]),
    );
    change(r.layout);
    selection = r.ids;
  }
  function doAlign(mode: AlignMode | 'h' | 'v') {
    const items = selectedItems as unknown as Placed[];
    const moves =
      mode === 'h'
        ? distribute(items, 'x')
        : mode === 'v'
          ? distribute(items, 'y')
          : align(items, mode);
    change(updateItems(draft, new Set(moves.keys()), (i) => moves.get(i.id) ?? {}));
  }
  function setOne(patch: Partial<LayoutTable> & { label?: string | null }) {
    if (!one) return;
    change(
      updateItems(draft, new Set([one.id]), (i) => {
        const next = { ...i, ...patch } as LayoutItem;
        if (i.kind === 'table' && (patch.shape || patch.capacity) && !('width' in patch)) {
          const s = defaultTableSize(
            next.kind === 'table' ? next.shape : '',
            next.kind === 'table' ? next.capacity : 1,
          );
          return { ...patch, width: s.width, height: s.height };
        }
        return patch;
      }),
    );
  }

  // ── Room ────────────────────────────────────────────────────────────
  function setArea(patch: Partial<FloorLayout['area']>) {
    change({ ...draft, area: { ...draft.area, ...patch } });
  }
  function setBackground(patch: Partial<NonNullable<FloorLayout['area']['background']>>) {
    const bg = draft.area.background;
    if (!bg) return;
    setArea({ background: { ...bg, ...patch } });
  }
  let uploading = $state(false);
  async function pickPhoto(files: File[]) {
    const file = files[0];
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) {
      toast.error(m.tables_floor_photo_type());
      return;
    }
    uploading = true;
    try {
      const url = await uploadFloorImage(w.client, file);
      setArea({
        background: { url, opacity: 0.5, scale: 1, offsetX: 0, offsetY: 0, locked: false },
      });
    } catch (e) {
      toast.error(m.tables_floor_photo_failed(), { description: writeMessage(e) });
    } finally {
      uploading = false;
    }
  }
  const bg = $derived(draft.area.background);
  const canvasArea = $derived(canvasAreaOf(draft.area));

  // ── Areas ───────────────────────────────────────────────────────────
  let areaName = $state('');
  let areaBusy = $state(false);
  async function addArea() {
    if (!areaName.trim()) return;
    areaBusy = true;
    try {
      await createFloorArea(w.client, w.page.businessId, areaName);
      toast.success(m.tables_floor_area_added({ name: areaName.trim() }), {
        description: m.tables_floor_area_added_hint(),
      });
      areaName = '';
      onSaved();
    } catch (e) {
      toast.error(m.tables_floor_area_failed(), { description: writeMessage(e) });
    } finally {
      areaBusy = false;
    }
  }

  // ── Canvas data ─────────────────────────────────────────────────────
  const canvasTables = $derived<CanvasTable[]>(
    draft.items
      .filter((i): i is LayoutTable => i.kind === 'table')
      .map((t) => ({
        id: t.id,
        label: t.name.length <= 4 ? t.name : t.number,
        description: `${t.name}, ${shapeLabel(t.shape)}, ${m.tables_desc_seats({ capacity: String(t.capacity) })}`,
        shape: t.shape,
        capacity: t.capacity,
        x: t.x,
        y: t.y,
        width: t.width,
        height: t.height,
        rotation: t.rotation,
        seatLayout: t.seatLayout,
        tone: 'free',
      })),
  );
  const canvasFixtures = $derived<CanvasFixture[]>(
    draft.items
      .filter((i) => i.kind === 'fixture')
      .map((f) =>
        f.kind === 'fixture'
          ? {
              id: f.id,
              kind: f.fixture,
              x: f.x,
              y: f.y,
              width: f.width,
              height: f.height,
              rotation: f.rotation,
              label: f.label,
            }
          : (null as never),
      ),
  );

  // ── Save ────────────────────────────────────────────────────────────
  async function save() {
    if (status === 'saving') return;
    status = 'saving';
    failure = null;
    try {
      const r = await saveFloorLayout(w.client, w.page.businessId, saved, draft, section);
      pendingRoom = r.pendingRoom;
      const next = { ...draft, area: { ...draft.area, version: r.version ?? draft.area.version } };
      saved = next;
      draft = next;
      status = 'saved';
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FLOOR_LAYOUT_CONFLICT') status = 'conflict';
      else status = 'failed';
      failure = writeMessage(e);
    }
  }
  function reloadLatest() {
    history.clear();
    canUndo = canRedo = false;
    saved = layout;
    draft = layout;
    status = 'idle';
    selection = [];
  }

  let leaveOpen = $state(false);
  function done() {
    if (dirty) leaveOpen = true;
    else onDone();
  }

  $effect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  function onKey(event: KeyboardEvent) {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && (event.key === 'z' || event.key === 'Z')) {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (mod && (event.key === 'y' || event.key === 'Y')) {
      event.preventDefault();
      redo();
    } else if (mod && (event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      void save();
    } else if (inField(event.target)) {
      return;
    } else if (mod && (event.key === 'd' || event.key === 'D')) {
      event.preventDefault();
      duplicate();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (selection.length) {
        event.preventDefault();
        remove();
      }
    } else if (event.key === 'Escape' && selection.length) {
      selection = [];
    } else if (mod && (event.key === 'a' || event.key === 'A')) {
      event.preventDefault();
      selection = draft.items.map((i) => i.id);
    }
  }

  const statusText = $derived(
    status === 'saving'
      ? m.common_saving()
      : status === 'failed'
        ? m.tables_floor_not_saved()
        : status === 'conflict'
          ? m.tables_floor_changed_elsewhere()
          : dirty
            ? m.tables_floor_unsaved()
            : status === 'saved'
              ? m.tables_floor_saved()
              : m.tables_floor_no_changes(),
  );
  const SHAPES = $derived(
    Object.keys(TABLE_SHAPE_LABELS)
      .filter((k) => FLOOR_API.layout || ['round', 'square', 'rectangle', 'oval'].includes(k))
      .map((value) => ({ value, label: shapeLabel(value) })),
  );
  const num = (v: unknown, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
</script>

<svelte:window onkeydown={onKey} />

<div class="flex min-h-0 flex-1 flex-col" role="region" aria-label={m.tables_floor_editor()}>
  <!-- Slim bar -->
  <div class="flex h-14 shrink-0 items-center gap-1.5 border-b px-3">
    <span class="flex items-center gap-2 pr-2 pl-1">
      <Icon name="layout-edit" size={20} class="text-muted-foreground" />
      <span class="text-[0.9375rem] font-semibold text-foreground"
        >{m.tables_floor_edit_layout()}</span
      >
      <span class="text-[0.875rem] text-muted-foreground max-lg:hidden">· {draft.area.name}</span>
    </span>
    <span class="mx-1 h-6 w-px bg-border" aria-hidden="true"></span>
    <IconButton label={m.tables_floor_undo()} icon="undo" onclick={undo} disabled={!canUndo} />
    <IconButton label={m.tables_floor_redo()} icon="refresh" onclick={redo} disabled={!canRedo} />
    <Button variant="ghost" size="sm" onclick={duplicate} disabled={!selection.length}
      ><Icon name="copy" size={16} /><span class="max-lg:sr-only">{m.tables_floor_duplicate()}</span
      ></Button
    >
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button {...props} variant="ghost" size="sm" disabled={selection.length < 2}
            ><Icon name="columns" size={16} /><span class="max-lg:sr-only"
              >{m.tables_floor_align()}</span
            ></Button
          >
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content>
        <DropdownMenu.Item onSelect={() => doAlign('left')}
          >{m.tables_floor_align_left()}</DropdownMenu.Item
        >
        <DropdownMenu.Item onSelect={() => doAlign('center')}
          >{m.tables_floor_align_centres()}</DropdownMenu.Item
        >
        <DropdownMenu.Item onSelect={() => doAlign('right')}
          >{m.tables_floor_align_right()}</DropdownMenu.Item
        >
        <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={() => doAlign('top')}
          >{m.tables_floor_align_tops()}</DropdownMenu.Item
        >
        <DropdownMenu.Item onSelect={() => doAlign('middle')}
          >{m.tables_floor_align_middles()}</DropdownMenu.Item
        >
        <DropdownMenu.Item onSelect={() => doAlign('bottom')}
          >{m.tables_floor_align_bottoms()}</DropdownMenu.Item
        >
        <DropdownMenu.Separator />
        <DropdownMenu.Item disabled={selection.length < 3} onSelect={() => doAlign('h')}
          >{m.tables_floor_space_across()}</DropdownMenu.Item
        >
        <DropdownMenu.Item disabled={selection.length < 3} onSelect={() => doAlign('v')}
          >{m.tables_floor_space_down()}</DropdownMenu.Item
        >
      </DropdownMenu.Content>
    </DropdownMenu.Root>
    <Button
      variant="ghost"
      size="sm"
      class="text-destructive"
      onclick={remove}
      disabled={!selection.length}
      ><Icon name="trash" size={16} /><span class="max-lg:sr-only">{m.common_delete()}</span
      ></Button
    >
    <span class="flex-1"></span>
    <span
      role="status"
      class={cn(
        'flex items-center gap-1.5 text-[0.8125rem] tabular-nums',
        status === 'failed' || status === 'conflict'
          ? 'font-medium text-destructive'
          : dirty
            ? 'text-warning-soft-foreground'
            : 'text-muted-foreground',
      )}
    >
      {#if status === 'saved' && !dirty}<Icon name="check" size={16} />{/if}{statusText}
    </span>
    {#if status === 'failed'}
      <Button variant="outline" size="sm" onclick={save}>{m.common_retry()}</Button>
    {:else if status === 'conflict'}
      <Button variant="outline" size="sm" onclick={reloadLatest}
        >{m.tables_floor_reload_latest()}</Button
      >
    {/if}
    <Button variant="outline" onclick={save} disabled={!dirty || status === 'saving'}
      >{m.common_save()}</Button
    >
    <Button onclick={done}>{m.common_done()}</Button>
    <IconButton
      label={inspector ? m.tables_floor_hide_properties() : m.tables_floor_show_properties()}
      icon="rail-fold"
      aria-pressed={inspector}
      onclick={() => (inspector = !inspector)}
    />
  </div>
  {#if failure}<p
      role="alert"
      class="border-b bg-destructive-soft px-4 py-2 text-[0.8125rem] text-destructive-soft-foreground"
    >
      {failure}
    </p>{/if}
  {#if pendingRoom && !FLOOR_API.layout}
    <p class="border-b bg-warning-soft px-4 py-2 text-[0.8125rem] text-warning-soft-foreground">
      {m.tables_floor_pending_room()}
    </p>
  {/if}

  <div class="flex min-h-0 flex-1">
    <!-- Palette: visual thumbnails, Tables then Room -->
    <aside
      class="flex w-56 shrink-0 flex-col gap-5 overflow-y-auto border-r p-3"
      aria-label={m.tables_floor_add_to_plan()}
    >
      <div class="flex flex-col gap-2">
        <h3 class="px-1 text-[0.75rem] font-semibold tracking-wide text-muted-foreground uppercase">
          {m.tables_floor_tables()}
        </h3>
        <div class="grid grid-cols-2 gap-2">
          {#each presets as p (p.label)}
            {@const s = defaultTableSize(p.shape, p.seats)}
            {@const span = Math.max(s.width, s.height) + 90}
            <Button
              variant="ghost"
              class="h-auto flex-col gap-1 rounded-xl border border-transparent px-1 py-2 font-normal hover:border-border hover:bg-muted/60"
              onclick={() => addTable(p)}
              aria-label={m.tables_floor_add_a({ thing: presetLabel(p.label) })}
            >
              <svg
                viewBox="{-span / 2} {-span / 2} {span} {span}"
                class="size-14"
                aria-hidden="true"
              >
                <TableShape
                  table={{
                    id: `pal-${p.label}`,
                    label: '',
                    description: '',
                    shape: p.shape,
                    capacity: p.seats,
                    x: 0,
                    y: 0,
                    width: s.width,
                    height: s.height,
                    rotation: 0,
                    tone: 'free',
                  }}
                  px={span / 56}
                  neutral
                />
              </svg>
              <span class="text-center text-[0.75rem] leading-4 text-foreground"
                >{presetLabel(p.label)}</span
              >
            </Button>
          {/each}
        </div>
        <Button
          variant="ghost"
          class="h-11 justify-start gap-2 px-2 text-primary"
          onclick={() => (gridOpen = true)}
          ><Icon name="columns" size={20} /> {m.tables_floor_add_grid()}</Button
        >
      </div>
      <div class="flex flex-col gap-2">
        <h3 class="px-1 text-[0.75rem] font-semibold tracking-wide text-muted-foreground uppercase">
          {m.tables_floor_room()}
        </h3>
        <div class="grid grid-cols-2 gap-2">
          {#each FLOOR_FIXTURE_KINDS as k (k)}
            {@const s = DEFAULT_FIXTURE_SIZES[k]}
            {@const span = Math.max(s.width, s.height) * 1.15 + 20}
            <Button
              variant="ghost"
              class="h-auto flex-col gap-1 rounded-xl border border-transparent px-1 py-2 font-normal hover:border-border hover:bg-muted/60"
              onclick={() => addFixture(k)}
              aria-label={m.tables_floor_add_a({ thing: fixtureLabel(k).toLowerCase() })}
            >
              <svg
                viewBox="{-span / 2} {-span / 2} {span} {span}"
                class="size-10"
                aria-hidden="true"
              >
                <FixtureShape
                  fixture={{
                    id: `pal-${k}`,
                    kind: k,
                    x: 0,
                    y: 0,
                    width: s.width,
                    height: Math.max(s.height, k === 'wall' || k === 'window' ? s.height : 0),
                    rotation: 0,
                    label: '',
                  }}
                  px={span / 40}
                />
              </svg>
              <span class="text-center text-[0.75rem] leading-4 text-foreground"
                >{fixtureLabel(k)}</span
              >
            </Button>
          {/each}
        </div>
      </div>
    </aside>

    <!-- Canvas -->
    <div class="relative min-h-0 min-w-0 flex-1 bg-muted/30">
      <FloorCanvas
        imageHref={floorImageHref}
        area={canvasArea}
        tables={canvasTables}
        fixtures={canvasFixtures}
        mode="edit"
        selected={selection}
        label={m.tables_floor_edit_area({ area: draft.area.name })}
        onselect={(ids) => (selection = ids)}
        ontransform={onTransform}
      />
    </div>

    <!-- Properties -->
    {#if inspector}
      <aside
        class="flex w-[19rem] shrink-0 flex-col gap-5 overflow-y-auto border-l p-4"
        aria-label={m.tables_floor_properties()}
      >
        {#if one && one.kind === 'table'}
          <h3 class="text-[0.9375rem] font-semibold text-foreground">
            {m.tables_floor_table_n({ table: one.name })}
          </h3>
          <div class="grid grid-cols-2 gap-3">
            <Field.Root>
              <Field.Label>{m.tables_editor_number()}</Field.Label>
              <Input
                value={one.number}
                maxlength={20}
                onchange={(e) =>
                  setOne({
                    number: (e.currentTarget as HTMLInputElement).value.trim() || one.number,
                  })}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.common_name()}</Field.Label>
              <Input
                value={one.name}
                maxlength={120}
                onchange={(e) =>
                  setOne({ name: (e.currentTarget as HTMLInputElement).value.trim() || one.name })}
              />
            </Field.Root>
          </div>
          <Field.Root>
            <Field.Label>{m.tables_editor_seats()}</Field.Label>
            <QuantityStepper
              label={m.tables_editor_seats()}
              value={one.capacity}
              min={TABLE_LIMITS.capacityMin}
              max={TABLE_LIMITS.capacityMax}
              onValueChange={(v) => setOne({ capacity: v, seatLayout: null })}
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.tables_editor_shape()}</Field.Label>
            <Select
              value={one.shape}
              options={SHAPES}
              onValueChange={(v) => setOne({ shape: v, seatLayout: null })}
            />
          </Field.Root>
          <div class="grid grid-cols-3 gap-2">
            <Field.Root>
              <Field.Label>{m.tables_floor_width()}</Field.Label>
              <Input
                type="number"
                inputmode="numeric"
                min={20}
                value={Math.round(one.width)}
                onchange={(e) =>
                  setOne({
                    width: Math.max(
                      20,
                      num((e.currentTarget as HTMLInputElement).value, one.width),
                    ),
                  })}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.tables_floor_depth()}</Field.Label>
              <Input
                type="number"
                inputmode="numeric"
                min={20}
                value={Math.round(one.height)}
                onchange={(e) =>
                  setOne({
                    height: Math.max(
                      20,
                      num((e.currentTarget as HTMLInputElement).value, one.height),
                    ),
                  })}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.tables_floor_turn()}</Field.Label>
              <Input
                type="number"
                inputmode="numeric"
                step={15}
                value={Math.round(one.rotation)}
                onchange={(e) =>
                  setOne({
                    rotation:
                      ((num((e.currentTarget as HTMLInputElement).value, 0) % 360) + 360) % 360,
                  })}
              />
            </Field.Root>
          </div>
          <Button
            variant="ghost"
            class="-ml-3 self-start"
            onclick={() => setOne({ capacity: one.capacity })}
            >{m.tables_floor_reset_size({ count: String(one.capacity) })}</Button
          >
          {#if !one.tableId}<p class="text-[0.8125rem] text-muted-foreground">
              {m.tables_floor_new_hint()}
            </p>{/if}
        {:else if one && one.kind === 'fixture'}
          <h3 class="text-[0.9375rem] font-semibold text-foreground">
            {fixtureLabel(one.fixture)}
          </h3>
          <Field.Root>
            <Field.Label>{m.tables_fixture_label()}</Field.Label>
            <Input
              value={one.label ?? ''}
              maxlength={40}
              placeholder={m.common_none()}
              onchange={(e) =>
                setOne({ label: (e.currentTarget as HTMLInputElement).value.trim() || null })}
            />
          </Field.Root>
          <div class="grid grid-cols-3 gap-2">
            <Field.Root>
              <Field.Label>{m.tables_floor_length()}</Field.Label>
              <Input
                type="number"
                min={5}
                value={Math.round(one.width)}
                onchange={(e) =>
                  setOne({
                    width: Math.max(5, num((e.currentTarget as HTMLInputElement).value, one.width)),
                  })}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.tables_floor_depth()}</Field.Label>
              <Input
                type="number"
                min={5}
                value={Math.round(one.height)}
                onchange={(e) =>
                  setOne({
                    height: Math.max(
                      5,
                      num((e.currentTarget as HTMLInputElement).value, one.height),
                    ),
                  })}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.tables_floor_turn()}</Field.Label>
              <Input
                type="number"
                step={15}
                value={Math.round(one.rotation)}
                onchange={(e) =>
                  setOne({
                    rotation:
                      ((num((e.currentTarget as HTMLInputElement).value, 0) % 360) + 360) % 360,
                  })}
              />
            </Field.Root>
          </div>
        {:else if selectedItems.length > 1}
          <h3 class="text-[0.9375rem] font-semibold text-foreground">
            {m.tables_floor_selected({ count: String(selectedItems.length) })}
          </h3>
          <p class="text-[0.8125rem] text-muted-foreground">
            {m.tables_floor_multi_hint()}
          </p>
        {:else}
          <h3 class="text-[0.9375rem] font-semibold text-foreground">{draft.area.name}</h3>
          <div class="grid grid-cols-2 gap-3">
            <Field.Root>
              <Field.Label>{m.tables_floor_room_width()}</Field.Label>
              <Input
                type="number"
                min={400}
                max={6000}
                value={draft.area.width}
                onchange={(e) =>
                  setArea({
                    width: Math.min(
                      6000,
                      Math.max(
                        400,
                        num((e.currentTarget as HTMLInputElement).value, draft.area.width),
                      ),
                    ),
                  })}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.tables_floor_room_depth()}</Field.Label>
              <Input
                type="number"
                min={300}
                max={6000}
                value={draft.area.height}
                onchange={(e) =>
                  setArea({
                    height: Math.min(
                      6000,
                      Math.max(
                        300,
                        num((e.currentTarget as HTMLInputElement).value, draft.area.height),
                      ),
                    ),
                  })}
              />
            </Field.Root>
          </div>
          <p class="-mt-3 text-[0.75rem] text-muted-foreground">
            {m.tables_floor_cm_hint()}
          </p>
          <div class="flex flex-col gap-3 border-t pt-4">
            <p class="text-sm font-medium text-foreground">{m.tables_floor_room_photo()}</p>
            {#if bg}
              <Field.Root>
                <Field.Label>{m.tables_floor_opacity()}</Field.Label>
                <SegmentedControl
                  aria-label={m.tables_floor_photo_opacity()}
                  block
                  value={String(
                    [20, 35, 50, 75, 100].reduce((a, b) =>
                      Math.abs(b - bg.opacity * 100) < Math.abs(a - bg.opacity * 100) ? b : a,
                    ),
                  )}
                  onValueChange={(v) => setBackground({ opacity: Number(v) / 100 })}
                  options={['20', '35', '50', '75', '100'].map((v) => ({
                    value: v,
                    label: `${v}%`,
                  }))}
                />
              </Field.Root>
              <Field.Root orientation="horizontal" class="items-center justify-between">
                <Field.Label>{m.tables_floor_lock_photo()}</Field.Label>
                <Switch
                  checked={bg.locked}
                  onCheckedChange={(v: boolean) => setBackground({ locked: v })}
                />
              </Field.Root>
              {#if !bg.locked}
                <div class="grid grid-cols-3 gap-2">
                  <Field.Root>
                    <Field.Label>{m.tables_floor_scale()}</Field.Label>
                    <Input
                      type="number"
                      min={5}
                      max={1000}
                      value={Math.round(bg.scale * 100)}
                      onchange={(e) =>
                        setBackground({
                          scale: Math.max(
                            0.05,
                            num((e.currentTarget as HTMLInputElement).value, bg.scale * 100) / 100,
                          ),
                        })}
                    />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>{m.tables_floor_left()}</Field.Label>
                    <Input
                      type="number"
                      value={Math.round(bg.offsetX)}
                      onchange={(e) =>
                        setBackground({
                          offsetX: num((e.currentTarget as HTMLInputElement).value, bg.offsetX),
                        })}
                    />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>{m.tables_floor_top()}</Field.Label>
                    <Input
                      type="number"
                      value={Math.round(bg.offsetY)}
                      onchange={(e) =>
                        setBackground({
                          offsetY: num((e.currentTarget as HTMLInputElement).value, bg.offsetY),
                        })}
                    />
                  </Field.Root>
                </div>
              {/if}
              <Button
                variant="ghost"
                class="-ml-3 self-start text-destructive"
                onclick={() => setArea({ background: null })}
                >{m.tables_floor_remove_photo()}</Button
              >
            {:else}
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.tables_floor_photo_hint()}
              </p>
              <FileButton
                accept="image/png,image/jpeg,image/webp"
                variant="outline"
                disabled={uploading}
                onSelect={pickPhoto}
                ><Icon name="image" size={16} />
                {uploading ? m.tables_floor_uploading() : m.tables_floor_add_photo()}</FileButton
              >
            {/if}
          </div>
          {#if FLOOR_API.layout}
            <form
              class="flex flex-col gap-2 border-t pt-4"
              onsubmit={(e) => {
                e.preventDefault();
                void addArea();
              }}
            >
              <Field.Root>
                <Field.Label>{m.tables_floor_another_area()}</Field.Label>
                <Input
                  bind:value={areaName}
                  maxlength={60}
                  placeholder={m.tables_floor_area_placeholder()}
                />
              </Field.Root>
              <Button
                type="submit"
                variant="outline"
                disabled={!areaName.trim() || areaBusy}
                aria-busy={areaBusy}>{m.tables_floor_add_area()}</Button
              >
            </form>
          {/if}
          <div class="flex flex-col gap-1.5 border-t pt-4 text-[0.8125rem] text-muted-foreground">
            <p class="font-medium text-foreground">{m.tables_floor_keys()}</p>
            <p>
              {m.tables_floor_keys_hint()}
            </p>
          </div>
        {/if}
      </aside>
    {/if}
  </div>
</div>

<Dialog.Root bind:open={gridOpen}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>{m.tables_floor_add_grid()}</Dialog.Title>
      <Dialog.Description>{m.tables_floor_grid_lead()}</Dialog.Description>
    </Dialog.Header>
    <Field.Root>
      <Field.Label>{m.tables_res_table()}</Field.Label>
      <Select
        bind:value={gridPreset}
        options={presets.map((p) => ({ value: p.label, label: presetLabel(p.label) }))}
      />
    </Field.Root>
    <div class="grid grid-cols-2 gap-3">
      <Field.Root>
        <Field.Label>{m.tables_floor_how_many()}</Field.Label>
        <QuantityStepper
          label={m.tables_floor_tables()}
          value={gridCount}
          min={1}
          max={50}
          onValueChange={(v) => (gridCount = v)}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.tables_floor_per_row()}</Field.Label>
        <QuantityStepper
          label={m.tables_floor_per_row()}
          value={gridCols}
          min={1}
          max={10}
          onValueChange={(v) => (gridCols = v)}
        />
      </Field.Root>
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (gridOpen = false)}>{m.common_cancel()}</Button>
      <Button onclick={addGrid}>{m.tables_floor_add_n({ count: String(gridCount) })}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={leaveOpen}
  title={m.tables_floor_leave_title()}
  description={m.tables_floor_leave_body({ area: draft.area.name })}
  confirmLabel={m.tables_floor_discard()}
  cancelLabel={m.tables_floor_keep_editing()}
  secondaryLabel={m.tables_floor_save_leave()}
  onSecondary={async () => {
    leaveOpen = false;
    await save();
    if (status === 'saved') onDone();
  }}
  onConfirm={() => {
    leaveOpen = false;
    onDone();
  }}
/>
