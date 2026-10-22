<script lang="ts">
  import {
    ApiError,
    createDeliveryZone,
    testDeliveryPoint,
    toPresentedError,
    updateDeliveryZone,
    type DeliveryPointQuote,
    type DeliveryZone,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    DELIVERY_LIMITS,
    normalizeRing,
    ringProblem,
    ringsOverlap,
    type LatLng,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    Skeleton,
    Switch,
    cn,
    toast,
  } from '@ocopus/ui';
  import ZoneMap from './ZoneMap.svelte';
  import { zoneSwatch } from './leaflet';
  import type { DeliveryWorkspace } from './workspace';
  import { bandsQuery, money, zonesQuery } from './workspace';

  /**
   * Zones (delivery-brief §5): the map owns the canvas, a left panel lists
   * the zones as rows (swatch, name, fee, minimum, ETA) with "Test a point"
   * (the server prices the pin; no client fee maths) and, for MANAGER+, the
   * editor: name, fee, minimum, ETA and the coordinate list as the keyboard
   * alternative to the map. Outline checks (≥ 3 points, no crossing) block
   * Save; an overlap warns first and the server's refusal names the zone.
   */
  interface Props {
    w: DeliveryWorkspace;
  }
  let { w }: Props = $props();
  const p = $derived(w.page);
  const a = $derived(p.access);

  const zones = createQuery(() => zonesQuery(w));
  const bands = createQuery(() => bandsQuery(w));
  const list = $derived(zones.data ?? []);

  let selectedId = $state<string | null>(null);
  let fitKey = $state('init');

  // Test a point.
  let testing = $state(false);
  let testPin = $state<{ lat: number; lng: number } | null>(null);
  let testResult = $state<DeliveryPointQuote | null>(null);
  let testBusy = $state(false);
  let testError = $state<string | null>(null);
  async function test(at: { lat: number; lng: number }) {
    testPin = at;
    testBusy = true;
    testError = null;
    try {
      testResult = await testDeliveryPoint(w.client, p.businessId, at);
    } catch (e) {
      testError = toPresentedError(e).message;
      testResult = null;
    } finally {
      testBusy = false;
    }
  }

  // The editor.
  interface Draft {
    id: string | null;
    name: string;
    fee: string;
    min: string;
    eta: string;
    ring: LatLng[];
  }
  let draft = $state<Draft | null>(null);
  let history = $state<LatLng[][]>([]);
  let saving = $state(false);
  let serverError = $state<string | null>(null);
  let serverOverlapId = $state<string | null>(null);
  let errors = $state<Record<string, string>>({});
  let showErrors = $state(false);

  function startNew() {
    testing = false;
    selectedId = null;
    draft = { id: null, name: '', fee: '', min: '', eta: '30', ring: [] };
    history = [];
    resetErrors();
  }
  function startEdit(z: DeliveryZone) {
    testing = false;
    selectedId = z.id;
    draft = {
      id: z.id,
      name: z.name,
      fee: z.deliveryFee,
      min: z.minOrderAmount,
      eta: String(z.estimatedMinutes),
      ring: z.polygon.map((pt) => [pt[0], pt[1]] as LatLng),
    };
    history = [];
    resetErrors();
    fitKey = `edit-${z.id}`;
  }
  function resetErrors() {
    serverError = null;
    serverOverlapId = null;
    errors = {};
    showErrors = false;
  }
  function cancel() {
    draft = null;
    history = [];
    resetErrors();
    fitKey = `cancel-${Date.now()}`;
  }
  function setRing(ring: LatLng[]) {
    if (!draft) return;
    history = [...history.slice(-49), draft.ring];
    draft.ring = ring;
    serverError = null;
    serverOverlapId = null;
  }
  function undo() {
    if (!draft || history.length === 0) return;
    draft.ring = history[history.length - 1]!;
    history = history.slice(0, -1);
  }
  function setPoint(i: number, axis: 0 | 1, raw: string) {
    if (!draft) return;
    const n = Number(raw);
    const ring = draft.ring.map((pt) => [pt[0], pt[1]] as LatLng);
    const cur = ring[i]!;
    ring[i] = axis === 0 ? [Number.isFinite(n) ? n : cur[0], cur[1]] : [cur[0], Number.isFinite(n) ? n : cur[1]];
    setRing(ring);
  }
  function removePoint(i: number) {
    if (!draft) return;
    setRing(draft.ring.filter((_, j) => j !== i));
  }
  function addPoint() {
    if (!draft) return;
    const last = draft.ring[draft.ring.length - 1];
    const base = last ?? (p.outlet ? ([p.outlet.lat, p.outlet.lng] as LatLng) : ([12.97, 77.59] as LatLng));
    setRing([...draft.ring, [Math.round((base[0] + 0.002) * 1e6) / 1e6, Math.round((base[1] + 0.002) * 1e6) / 1e6]]);
  }

  const RING_WORDS: Record<string, () => string> = {
    too_few: m.dlv_zone_err_too_few,
    too_many: m.dlv_zone_err_too_many,
    self_intersects: m.dlv_zone_err_crosses,
    invalid: m.dlv_zone_err_invalid,
  };
  const normalized = $derived(draft ? normalizeRing(draft.ring) : []);
  const problem = $derived(draft ? ringProblem(normalized) : null);
  const overlapZone = $derived.by(() => {
    if (!draft || problem) return null;
    return list.find((z) => z.id !== draft!.id && z.polygon.length >= 3 && ringsOverlap(normalized, z.polygon)) ?? null;
  });
  const highlightId = $derived(serverOverlapId ?? overlapZone?.id ?? null);

  function validate(d: Draft): Record<string, string> {
    const e: Record<string, string> = {};
    if (!d.name.trim()) e.name = m.dlv_zone_err_name();
    if (!DELIVERY_LIMITS.moneyPattern.test(d.fee.trim() || '0')) e.fee = m.dlv_zone_err_money();
    if (!DELIVERY_LIMITS.moneyPattern.test(d.min.trim() || '0')) e.min = m.dlv_zone_err_money();
    const eta = Number(d.eta);
    if (!Number.isInteger(eta) || eta < 1 || eta > DELIVERY_LIMITS.estimatedMinutesMax) e.eta = m.dlv_zone_err_eta();
    return e;
  }

  async function save() {
    if (!draft) return;
    showErrors = true;
    errors = validate(draft);
    if (Object.keys(errors).length > 0 || problem) return;
    saving = true;
    serverError = null;
    serverOverlapId = null;
    const input = {
      name: draft.name,
      polygon: normalized,
      deliveryFee: draft.fee,
      minOrderAmount: draft.min,
      estimatedMinutes: Number(draft.eta),
    };
    try {
      const saved = draft.id
        ? await updateDeliveryZone(w.client, p.businessId, draft.id, input)
        : await createDeliveryZone(w.client, p.businessId, input);
      toast.success(m.dlv_zone_saved({ name: draft.name.trim() }));
      draft = null;
      history = [];
      await zones.refetch();
      if (saved) selectedId = saved.id;
      fitKey = `saved-${Date.now()}`;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DELIVERY_ZONE_OVERLAP') {
        const details = (e.details ?? {}) as { zoneId?: unknown; zoneName?: unknown };
        serverOverlapId = typeof details.zoneId === 'string' ? details.zoneId : null;
      }
      serverError = toPresentedError(e).message;
    } finally {
      saving = false;
    }
  }

  const testLine = $derived.by(() => {
    if (!testResult) return null;
    if (!testResult.available) return m.dlv_test_outside();
    const where = testResult.zoneName
      ? m.dlv_test_inside_zone({ name: testResult.zoneName })
      : testResult.bandMaxKm !== null
        ? m.dlv_test_inside_band({ km: String(testResult.bandMaxKm) })
        : m.dlv_test_inside();
    const parts = [
      where,
      Number(testResult.deliveryFee) === 0 ? m.dlv_fee_free() : money(testResult.deliveryFee, p.currency),
      m.dlv_test_min({ amount: money(testResult.minOrderAmount, p.currency) }),
      ...(testResult.estimatedMinutes ? [m.dlv_test_eta({ minutes: String(testResult.estimatedMinutes) })] : []),
    ];
    return parts.join(' · ');
  });
  const editable = $derived(!a.graceReadOnly);
  const fe = $derived(showErrors ? errors : {});
</script>

<div class="flex flex-col gap-4 lg:flex-row lg:items-stretch">
  <div class="flex w-full shrink-0 flex-col gap-4 lg:order-none lg:w-80" data-testid="zone-panel">
    {#if draft}
      <section class="flex flex-col gap-4" aria-labelledby="zone-editor-title">
        <h2 id="zone-editor-title" class="text-[1.0625rem] font-semibold text-foreground">
          {draft.id ? m.dlv_zone_edit_title() : m.dlv_zone_add_title()}
        </h2>
        <p class="text-[0.8125rem] text-muted-foreground">{m.dlv_zone_editor_help()}</p>
        {#if serverError}<Alert tone="destructive" role="alert">{serverError}</Alert>{/if}
        <Field.Root invalid={!!fe.name}>
          <Field.Label>{m.dlv_zone_name()}</Field.Label>
          <Input bind:value={draft.name} maxlength={DELIVERY_LIMITS.nameMax} />
          <Field.Error message={fe.name} />
        </Field.Root>
        <div class="grid grid-cols-2 gap-3">
          <Field.Root invalid={!!fe.fee}>
            <Field.Label>{m.dlv_zone_fee()}</Field.Label>
            <MoneyInput bind:value={draft.fee} currency={p.currency} />
            <Field.Error message={fe.fee} />
          </Field.Root>
          <Field.Root invalid={!!fe.min}>
            <Field.Label>{m.dlv_zone_min()}</Field.Label>
            <MoneyInput bind:value={draft.min} currency={p.currency} />
            <Field.Error message={fe.min} />
          </Field.Root>
        </div>
        <Field.Root invalid={!!fe.eta}>
          <Field.Label>{m.dlv_zone_eta()}</Field.Label>
          <Input bind:value={draft.eta} inputmode="numeric" maxlength={3} />
          <Field.Description>{m.dlv_zone_eta_hint()}</Field.Description>
          <Field.Error message={fe.eta} />
        </Field.Root>

        <fieldset class="flex flex-col gap-2">
          <legend class="mb-1 text-[0.875rem] font-medium text-foreground">
            {m.dlv_zone_points({ count: String(draft.ring.length) })}
          </legend>
          {#if draft.ring.length === 0}
            <p class="text-[0.8125rem] text-muted-foreground">{m.dlv_zone_points_empty()}</p>
          {/if}
          <ol class="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1">
            {#each draft.ring as pt, i (i)}
              <li class="flex items-center gap-1.5">
                <span class="w-6 shrink-0 text-right text-[0.75rem] text-muted-foreground tabular-nums">{i + 1}</span>
                <Input
                  value={String(pt[0])}
                  inputmode="decimal"
                  aria-label={m.dlv_zone_lat({ n: String(i + 1) })}
                  class="min-w-0 flex-1 text-[0.8125rem] tabular-nums"
                  onchange={(e) => setPoint(i, 0, (e.currentTarget as HTMLInputElement).value)}
                />
                <Input
                  value={String(pt[1])}
                  inputmode="decimal"
                  aria-label={m.dlv_zone_lng({ n: String(i + 1) })}
                  class="min-w-0 flex-1 text-[0.8125rem] tabular-nums"
                  onchange={(e) => setPoint(i, 1, (e.currentTarget as HTMLInputElement).value)}
                />
                <IconButton icon="close" size="sm" label={m.dlv_zone_remove_point({ n: String(i + 1) })} onclick={() => removePoint(i)} />
              </li>
            {/each}
          </ol>
          <div class="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onclick={addPoint}><Icon name="plus" size={16} /> {m.dlv_zone_add_point()}</Button>
            <Button variant="ghost" size="sm" onclick={undo} disabled={history.length === 0}
              ><Icon name="undo" size={16} /> {m.common_undo()}</Button
            >
            <Button variant="ghost" size="sm" onclick={() => setRing([])} disabled={draft.ring.length === 0}
              >{m.common_clear()}</Button
            >
          </div>
        </fieldset>

        {#if problem && (showErrors || draft.ring.length >= 3)}
          <p class="text-[0.8125rem] font-medium text-destructive" role="alert">{RING_WORDS[problem]?.()}</p>
        {:else if overlapZone && !serverError}
          <p class="text-[0.8125rem] font-medium text-warning-soft-foreground" role="status">
            {m.dlv_zone_overlaps({ name: overlapZone.name })}
          </p>
        {/if}

        <div class="flex justify-end gap-2 border-t pt-4">
          <Button variant="outline" onclick={cancel} disabled={saving}>{m.common_cancel()}</Button>
          <Button onclick={save} loading={saving} disabled={saving}>{m.dlv_zone_save()}</Button>
        </div>
      </section>
    {:else}
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-[1.0625rem] font-semibold text-foreground">{m.dlv_zones_title()}</h2>
        {#if a.zones.create}
          <Button size="sm" onclick={startNew} disabled={!editable}><Icon name="plus" size={16} /> {m.dlv_zone_add()}</Button>
        {/if}
      </div>

      {#if zones.isPending}
        <div class="flex flex-col divide-y border-y" aria-busy="true">
          <span class="sr-only">{m.dlv_zones_loading()}</span>
          {#each [0, 1, 2] as i (i)}
            <div class="flex items-center gap-3 py-3"><Skeleton class="size-3 rounded-full" /><Skeleton class="h-5 w-32" /><Skeleton class="ml-auto h-4 w-14" /></div>
          {/each}
        </div>
      {:else if zones.isError && !zones.data}
        <ErrorState
          title={m.dlv_zones_load_failed()}
          message={toPresentedError(zones.error).message}
          onRetry={() => zones.refetch()}
          level={3}
          class="items-start text-left"
        />
      {:else if list.length === 0}
        <EmptyState icon="map-point" align="start" level={3} title={m.dlv_zones_empty_title()} description={m.dlv_zones_empty_body()} />
      {:else}
        <ul class="flex flex-col divide-y border-y" aria-label={m.dlv_zones_title()} data-testid="zone-rows">
          {#each list as z, i (z.id)}
            <li class={cn('flex items-center gap-2 py-1', selectedId === z.id && 'bg-muted/60')}>
              <Button
                variant="ghost"
                class="h-auto min-h-11 flex-1 justify-start gap-3 px-2 py-2 text-left whitespace-normal"
                aria-current={selectedId === z.id ? 'true' : undefined}
                onclick={() => {
                  selectedId = selectedId === z.id ? null : z.id;
                  fitKey = `sel-${selectedId}-${Date.now()}`;
                }}
              >
                <span class={cn('size-3 shrink-0 rounded-full', zoneSwatch(i))} aria-hidden="true"></span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate font-medium text-foreground">{z.name}</span>
                  <span class="text-[0.8125rem] font-normal text-muted-foreground tabular-nums">
                    {Number(z.deliveryFee) === 0 ? m.dlv_fee_free() : money(z.deliveryFee, p.currency)} · {m.dlv_test_min({
                      amount: money(z.minOrderAmount, p.currency),
                    })} · {m.dlv_test_eta({ minutes: String(z.estimatedMinutes) })}
                  </span>
                </span>
              </Button>
              {#if a.zones.edit}
                <Button variant="ghost" size="sm" onclick={() => startEdit(z)} disabled={!editable}
                  >{m.common_edit()}<span class="sr-only"> {z.name}</span></Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      {/if}

      <section class="flex flex-col gap-2 border-t pt-4" aria-label={m.dlv_test_point()}>
        <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-4">
          <div class="flex flex-col gap-0.5">
            <Field.Label>{m.dlv_test_point()}</Field.Label>
            <Field.Description>{m.dlv_test_point_desc()}</Field.Description>
          </div>
          <Switch
            checked={testing}
            onCheckedChange={(v) => {
              testing = v === true;
              if (!testing) {
                testPin = null;
                testResult = null;
              }
            }}
          />
        </Field.Root>
        {#if testBusy}
          <p class="text-[0.875rem] text-muted-foreground" role="status">{m.common_checking()}</p>
        {:else if testError}
          <p class="text-[0.875rem] text-destructive" role="alert">{testError}</p>
        {:else if testLine}
          <p
            class={cn('text-[0.9375rem] tabular-nums', testResult?.available ? 'text-foreground' : 'text-muted-foreground')}
            role="status"
            data-testid="test-point-result"
          >
            {testLine}
          </p>
        {/if}
      </section>
    {/if}
  </div>

  <div class="min-w-0 flex-1">
    <ZoneMap
      zones={list}
      {selectedId}
      {highlightId}
      draft={draft ? draft.ring : null}
      editingId={draft?.id ?? null}
      onDraftChange={setRing}
      outlet={p.outlet}
      bands={bands.data ?? []}
      testing={testing && !draft}
      testPin={testing ? testPin : null}
      onTest={test}
      onSelect={(id) => {
        selectedId = id;
      }}
      {fitKey}
      label={draft ? m.dlv_zone_map_editing() : m.dlv_zone_map_label()}
      class="h-80 sm:h-[28rem] lg:h-[calc(100dvh-13rem)] lg:min-h-[32rem]"
    />
  </div>
</div>
