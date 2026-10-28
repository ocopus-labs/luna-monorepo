<script lang="ts">
  import {
    brandCatalogKeys,
    isBrandOwner,
    updateBrandPolicy,
    type BrandPricePolicy,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    FormFooter,
    Input,
    PageEmpty,
    RadioGroup,
    SettingRow,
    SettingsGroup,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { hqLocked, hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalog › Price policy (RX-40, CAT-8a; Settings form, UI-4a): how far outlets may move a
   * brand price (free, within ±N %, or locked) and whether they may hide
   * brand items or reorder them. Name, photo, tax, SKU and barcode are always
   * the brand's. Saving clears every outlet override the new policy no longer
   * allows (the server does it in the same transaction and says how many
   * outlets changed).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const writable = $derived(owner && (coverage?.writable ?? false));
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const query = brandCatalogQuery(() => brand?.id ?? null);
  const policy = $derived(query.data?.catalog ?? null);

  let mode = $state<BrandPricePolicy>('free');
  let band = $state('');
  let lockHidden = $state(false);
  let lockSort = $state(false);
  let seeded = $state<string | null>(null);
  let busy = $state(false);
  let bandError = $state<string | null>(null);
  let failure = $state<HqWriteFailure | null>(null);

  $effect(() => {
    if (!policy) return;
    const key = JSON.stringify(policy);
    if (seeded === key) return;
    seeded = key;
    mode = policy.lockedFields.includes('price') ? 'locked' : policy.pricePolicy;
    band = policy.priceBandPct ? String(Number(policy.priceBandPct)) : '';
    lockHidden = policy.lockedFields.includes('hidden');
    lockSort = policy.lockedFields.includes('sortOrder');
  });

  /** What differs from the saved policy, for the footer's "N unsaved changes". */
  const changes = $derived.by(() => {
    if (!policy) return 0;
    const savedMode = policy.lockedFields.includes('price') ? 'locked' : policy.pricePolicy;
    const savedBand = policy.priceBandPct ? String(Number(policy.priceBandPct)) : '';
    return (
      (mode !== savedMode ? 1 : 0) +
      (mode === 'band' && band.trim() !== savedBand ? 1 : 0) +
      (lockHidden !== policy.lockedFields.includes('hidden') ? 1 : 0) +
      (lockSort !== policy.lockedFields.includes('sortOrder') ? 1 : 0)
    );
  });

  function discard() {
    seeded = null;
    bandError = null;
    failure = null;
  }

  async function save() {
    if (!brand || !policy) return;
    bandError = null;
    failure = null;
    let pct: number | null = null;
    if (mode === 'band') {
      const t = band.trim();
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(t) || Number(t) > 100) {
        bandError = m.hq_cat_policy_band_invalid();
        return;
      }
      pct = Number(t);
    }
    const keep = policy.lockedFields.filter(
      (f) => f !== 'hidden' && f !== 'sortOrder' && f !== 'price',
    );
    busy = true;
    try {
      const out = await updateBrandPolicy(client, brand.id, {
        pricePolicy: mode,
        priceBandPct: mode === 'band' ? pct : null,
        lockedFields: [
          ...keep,
          ...(lockHidden ? ['hidden'] : []),
          ...(lockSort ? ['sortOrder'] : []),
        ],
      });
      toast.success(
        out.outletsUpdated > 0
          ? m.hq_cat_policy_saved_cleared({ count: String(out.outletsUpdated) })
          : m.hq_cat_policy_saved(),
      );
      await queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(brand.id) });
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_tab_policy(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_tab_policy()}</title
  ></svelte:head
>

{#if policy}
  {#if failure?.plan}
    <PageEmpty kind="locked" {...hqLocked(owner, 'write')} />
  {/if}
  <form
    class="flex flex-col gap-8"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <SettingsGroup
      id="policy-price"
      title={m.hq_cat_policy_price()}
      description={m.hq_cat_policy_price_desc()}
    >
      <SettingRow layout="stacked" label={m.hq_cat_policy_price()} disabled={!writable || busy}>
        {#snippet control()}
          <RadioGroup
            aria-label={m.hq_cat_policy_price()}
            value={mode}
            disabled={!writable || busy}
            onValueChange={(v) => (mode = v === 'band' || v === 'locked' ? v : 'free')}
            options={[
              {
                value: 'free',
                label: m.hq_cat_policy_free(),
                description: m.hq_cat_policy_free_desc(),
              },
              {
                value: 'band',
                label: m.hq_cat_policy_band(),
                description: m.hq_cat_policy_band_desc(),
              },
              {
                value: 'locked',
                label: m.hq_cat_policy_locked(),
                description: m.hq_cat_policy_locked_desc(),
              },
            ]}
          />
        {/snippet}
      </SettingRow>
      {#if mode === 'band'}
        <SettingRow
          indent
          label={m.hq_cat_policy_band_pct()}
          description={m.hq_cat_policy_band_hint()}
          error={bandError}
          disabled={!writable || busy}
        >
          {#snippet control()}
            <Input
              bind:value={band}
              inputmode="decimal"
              disabled={!writable || busy}
              class="w-24 text-right tabular-nums"
              data-testid="hq-policy-band"
            />
          {/snippet}
        </SettingRow>
      {/if}
    </SettingsGroup>
    <SettingsGroup
      id="policy-outlets"
      title={m.hq_cat_policy_outlets()}
      description={m.hq_cat_policy_outlets_desc()}
    >
      <SettingRow label={m.hq_cat_policy_lock_hidden()} disabled={!writable || busy}>
        {#snippet control()}<Switch
            bind:checked={lockHidden}
            disabled={!writable || busy}
          />{/snippet}
      </SettingRow>
      <SettingRow label={m.hq_cat_policy_lock_sort()} disabled={!writable || busy}>
        {#snippet control()}<Switch
            bind:checked={lockSort}
            disabled={!writable || busy}
          />{/snippet}
      </SettingRow>
      {#snippet footnote()}{m.hq_cat_policy_always_brand()}{/snippet}
    </SettingsGroup>
    {#if writable}
      <FormFooter
        class="mt-0"
        {changes}
        saving={busy}
        error={failure && !failure.plan ? failure.message : null}
        onSave={() => void save()}
        onDiscard={discard}
      />
    {/if}
  </form>
{/if}
