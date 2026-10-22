<script lang="ts">
  import {
    ApiError,
    deliveryKeys,
    saveDeliveryBands,
    toPresentedError,
    type DeliveryBand,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    DELIVERY_BANDS_MAX,
    DELIVERY_BAND_MAX_KM,
    DELIVERY_LIMITS,
    bandsProblem,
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
    cn,
    toast,
  } from '@ocopus/ui';
  import ZoneMap from './ZoneMap.svelte';
  import { zoneSwatch } from './leaflet';
  import type { DeliveryWorkspace } from './workspace';
  import { bandsQuery, money, zonesQuery } from './workspace';

  /**
   * Distance bands (plan §4.7, §6.2): "up to N km from the outlet: fee,
   * minimum order, extra minutes", nearest first, at most six, measured in
   * a straight line from the outlet's map pin, drawn as rings around it
   * while you type. A polygon zone match wins over a band. MANAGER+ save
   * the whole list; STAFF read it. No pin, no bands (the server refuses).
   */
  interface Props {
    w: DeliveryWorkspace;
  }
  let { w }: Props = $props();
  const p = $derived(w.page);
  const a = $derived(p.access);

  const bands = createQuery(() => bandsQuery(w));
  const zones = createQuery(() => zonesQuery(w));

  interface Row {
    /** A stable key for the editable rows (removing one never shifts input state). */
    uid: string;
    id?: string;
    km: string;
    fee: string;
    min: string;
    extra: string;
  }
  const toRows = (list: readonly DeliveryBand[]): Row[] =>
    list.map((b) => ({
      uid: b.id,
      id: b.id,
      km: String(b.maxKm),
      fee: b.fee,
      min: b.minOrder,
      extra: String(b.extraMinutes),
    }));

  let rows = $state<Row[] | null>(null);
  let seededFrom = $state<readonly DeliveryBand[] | null>(null);
  $effect(() => {
    if (bands.data && bands.data !== seededFrom && !dirty) {
      rows = toRows(bands.data);
      seededFrom = bands.data;
    }
  });
  const dirty = $derived(
    !!rows &&
      !!seededFrom &&
      JSON.stringify(rows.map(({ uid: _u, ...r }) => r)) !==
        JSON.stringify(toRows(seededFrom).map(({ uid: _u, ...r }) => r)),
  );

  const editable = $derived(a.bands.save && !a.graceReadOnly);
  let saving = $state(false);
  let serverError = $state<string | null>(null);
  let showErrors = $state(false);

  const preview = $derived(
    (rows ?? [])
      .map((r) => ({ maxKm: Number(r.km) }))
      .filter((b) => Number.isFinite(b.maxKm) && b.maxKm > 0 && b.maxKm <= DELIVERY_BAND_MAX_KM),
  );
  const PROBLEM_WORDS: Record<string, () => string> = {
    too_many: () => m.dlv_band_err_too_many({ max: String(DELIVERY_BANDS_MAX) }),
    bad_distance: () => m.dlv_band_err_distance({ max: String(DELIVERY_BAND_MAX_KM) }),
    not_increasing: m.dlv_band_err_increasing,
  };
  const listProblem = $derived(rows ? bandsProblem(rows.map((r) => ({ maxKm: Number(r.km) }))) : null);
  const rowErrors = $derived(
    (rows ?? []).map((r) => {
      const e: { km?: string; fee?: string; min?: string; extra?: string } = {};
      const km = Number(r.km);
      if (!Number.isFinite(km) || km <= 0 || km > DELIVERY_BAND_MAX_KM)
        e.km = m.dlv_band_err_distance({ max: String(DELIVERY_BAND_MAX_KM) });
      if (!DELIVERY_LIMITS.moneyPattern.test(r.fee.trim() || '0')) e.fee = m.dlv_zone_err_money();
      if (!DELIVERY_LIMITS.moneyPattern.test(r.min.trim() || '0')) e.min = m.dlv_zone_err_money();
      const x = Number(r.extra || '0');
      if (!Number.isInteger(x) || x < 0 || x > DELIVERY_LIMITS.estimatedMinutesMax) e.extra = m.dlv_band_err_extra();
      return e;
    }),
  );

  const NO_ERRORS: { km?: string; fee?: string; min?: string; extra?: string } = {};
  let nextUid = 0;

  function addRow() {
    if (!rows || rows.length >= DELIVERY_BANDS_MAX) return;
    const last = rows[rows.length - 1];
    const km = last ? Math.min(DELIVERY_BAND_MAX_KM, Number(last.km || '0') + 2) : 3;
    nextUid += 1;
    rows = [...rows, { uid: `new-${nextUid}`, km: String(km), fee: last?.fee ?? '', min: last?.min ?? '', extra: last ? String(Number(last.extra || '0') + 5) : '0' }];
  }
  function removeRow(i: number) {
    if (!rows) return;
    rows = rows.filter((_, j) => j !== i);
  }
  function reset() {
    if (seededFrom) rows = toRows(seededFrom);
    serverError = null;
    showErrors = false;
  }

  async function save() {
    if (!rows) return;
    showErrors = true;
    if (listProblem || rowErrors.some((e) => Object.keys(e).length > 0)) return;
    saving = true;
    serverError = null;
    try {
      const saved = await saveDeliveryBands(
        w.client,
        p.businessId,
        rows.map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          maxKm: Number(r.km),
          fee: r.fee,
          minOrder: r.min,
          extraMinutes: Number(r.extra || '0'),
        })),
      );
      w.queryClient.setQueryData(deliveryKeys.bands(p.businessId), saved);
      rows = toRows(saved);
      seededFrom = saved;
      showErrors = false;
      toast.success(m.dlv_bands_saved());
    } catch (e) {
      serverError =
        e instanceof ApiError && e.code === 'DELIVERY_OUTLET_PIN_REQUIRED'
          ? m.dlv_bands_need_pin()
          : toPresentedError(e).message;
    } finally {
      saving = false;
    }
  }
</script>

<div class="flex flex-col gap-4 lg:flex-row lg:items-stretch">
  <div class="flex w-full shrink-0 flex-col gap-4 lg:w-[26rem]" data-testid="bands-panel">
    <div class="flex flex-col gap-1">
      <h2 class="text-[1.0625rem] font-semibold text-foreground">{m.dlv_bands_title()}</h2>
      <p class="text-[0.8125rem] text-muted-foreground">{m.dlv_bands_desc()}</p>
    </div>

    {#if !p.outlet}
      <Alert tone="warning" title={m.dlv_bands_no_pin_title()}>
        {m.dlv_bands_no_pin_body()}
        {#snippet actions()}
          <Button variant="outline" size="sm" href="{p.tenant}/settings">{m.dlv_bands_set_pin()}</Button>
        {/snippet}
      </Alert>
    {/if}

    {#if bands.isPending || !rows}
      {#if bands.isError && !bands.data}
        <ErrorState
          title={m.dlv_bands_load_failed()}
          message={toPresentedError(bands.error).message}
          onRetry={() => bands.refetch()}
          level={3}
          class="items-start text-left"
        />
      {:else}
        <div class="flex flex-col divide-y border-y" aria-busy="true">
          <span class="sr-only">{m.dlv_bands_loading()}</span>
          {#each [0, 1, 2] as i (i)}
            <div class="flex gap-3 py-3"><Skeleton class="h-9 w-20" /><Skeleton class="h-9 flex-1" /><Skeleton class="h-9 flex-1" /></div>
          {/each}
        </div>
      {/if}
    {:else}
      {#if serverError}<Alert tone="destructive" role="alert">{serverError}</Alert>{/if}
      {#if rows.length === 0}
        <EmptyState
          icon="map-point"
          align="start"
          level={3}
          title={m.dlv_bands_empty_title()}
          description={m.dlv_bands_empty_body()}
        />
      {:else}
        <ol class="flex flex-col divide-y border-y" aria-label={m.dlv_bands_title()} data-testid="band-rows">
          {#each rows as r, i (r.uid)}
            {@const re = showErrors ? rowErrors[i]! : NO_ERRORS}
            <li class="flex flex-col gap-2 py-3">
              <div class="flex items-center gap-2">
                <span class={cn('size-3 shrink-0 rounded-full', zoneSwatch(i))} aria-hidden="true"></span>
                <span class="text-[0.875rem] font-medium text-foreground">{m.dlv_band_n({ n: String(i + 1) })}</span>
                {#if editable}
                  <IconButton
                    icon="close"
                    size="sm"
                    class="ml-auto"
                    label={m.dlv_band_remove({ n: String(i + 1) })}
                    onclick={() => removeRow(i)}
                  />
                {/if}
              </div>
              {#if editable}
                <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Field.Root invalid={!!re.km}>
                    <Field.Label class="text-[0.75rem]">{m.dlv_band_km()}</Field.Label>
                    <Input bind:value={r.km} inputmode="decimal" maxlength={5} class="tabular-nums" />
                    <Field.Error message={re.km} />
                  </Field.Root>
                  <Field.Root invalid={!!re.fee}>
                    <Field.Label class="text-[0.75rem]">{m.dlv_band_fee()}</Field.Label>
                    <MoneyInput bind:value={r.fee} currency={p.currency} />
                    <Field.Error message={re.fee} />
                  </Field.Root>
                  <Field.Root invalid={!!re.min}>
                    <Field.Label class="text-[0.75rem]">{m.dlv_band_min()}</Field.Label>
                    <MoneyInput bind:value={r.min} currency={p.currency} />
                    <Field.Error message={re.min} />
                  </Field.Root>
                  <Field.Root invalid={!!re.extra}>
                    <Field.Label class="text-[0.75rem]">{m.dlv_band_extra()}</Field.Label>
                    <Input bind:value={r.extra} inputmode="numeric" maxlength={3} class="tabular-nums" />
                    <Field.Error message={re.extra} />
                  </Field.Root>
                </div>
              {:else}
                <p class="text-[0.875rem] text-foreground tabular-nums">
                  {m.dlv_band_summary({
                    km: r.km,
                    fee: Number(r.fee) === 0 ? m.dlv_fee_free() : money(r.fee, p.currency),
                    min: money(r.min, p.currency),
                    extra: r.extra,
                  })}
                </p>
              {/if}
            </li>
          {/each}
        </ol>
      {/if}

      {#if showErrors && listProblem}
        <p class="text-[0.8125rem] font-medium text-destructive" role="alert">{PROBLEM_WORDS[listProblem]?.()}</p>
      {/if}

      {#if editable}
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onclick={addRow} disabled={rows.length >= DELIVERY_BANDS_MAX || !p.outlet}>
            <Icon name="plus" size={16} />
            {m.dlv_band_add()}
          </Button>
          <span class="text-[0.75rem] text-muted-foreground">{m.dlv_bands_limit({ max: String(DELIVERY_BANDS_MAX) })}</span>
        </div>
        <div class="flex justify-end gap-2 border-t pt-4">
          <Button variant="outline" onclick={reset} disabled={!dirty || saving}>{m.common_discard()}</Button>
          <Button onclick={save} loading={saving} disabled={!dirty || saving}>{m.dlv_bands_save()}</Button>
        </div>
      {/if}
      <p class="text-[0.75rem] text-muted-foreground">{m.dlv_bands_zone_wins()}</p>
    {/if}
  </div>

  <div class="min-w-0 flex-1">
    <ZoneMap
      zones={zones.data ?? []}
      outlet={p.outlet}
      bands={preview}
      fitKey={`bands-${preview.length ? preview[preview.length - 1]!.maxKm : 0}`}
      label={m.dlv_bands_map_label()}
      class="h-80 sm:h-[28rem] lg:h-[calc(100dvh-13rem)] lg:min-h-[32rem]"
    />
  </div>
</div>
