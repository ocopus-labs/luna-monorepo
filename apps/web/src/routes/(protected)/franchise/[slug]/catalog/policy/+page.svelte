<script lang="ts">
  import {
    brandCatalogKeys,
    isBrandOwner,
    updateBrandPolicy,
    type BrandPricePolicy,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Checkbox, Field, Input, RadioGroup, toast } from '@ocopus/ui';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { publicEnv } from '$lib/env';
  import { hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import HqPlanNotice from '$lib/hq/HqPlanNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalog › Price policy (RX-40, CAT-8a): how far outlets may move a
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
  {#if failure}
    {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
        >{failure.message}</Alert
      >{/if}
  {/if}
  <form
    class="flex flex-col"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <fieldset disabled={!writable || busy} class="contents">
      <SettingsSection
        id="policy-price"
        title={m.hq_cat_policy_price()}
        description={m.hq_cat_policy_price_desc()}
      >
        <RadioGroup
          aria-label={m.hq_cat_policy_price()}
          value={mode}
          disabled={!writable}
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
        {#if mode === 'band'}
          <Field.Root required invalid={!!bandError} class="max-w-48">
            <Field.Label>{m.hq_cat_policy_band_pct()}</Field.Label>
            <Input
              bind:value={band}
              inputmode="decimal"
              class="tabular-nums"
              data-testid="hq-policy-band"
            />
            {#if bandError}<Field.Error>{bandError}</Field.Error>{:else}<Field.Description
                >{m.hq_cat_policy_band_hint()}</Field.Description
              >{/if}
          </Field.Root>
        {/if}
      </SettingsSection>
      <SettingsSection
        id="policy-outlets"
        title={m.hq_cat_policy_outlets()}
        description={m.hq_cat_policy_outlets_desc()}
      >
        <Field.Root orientation="horizontal">
          <Checkbox bind:checked={lockHidden} />
          <Field.Label>{m.hq_cat_policy_lock_hidden()}</Field.Label>
        </Field.Root>
        <Field.Root orientation="horizontal">
          <Checkbox bind:checked={lockSort} />
          <Field.Label>{m.hq_cat_policy_lock_sort()}</Field.Label>
        </Field.Root>
        <p class="text-sm text-muted-foreground">{m.hq_cat_policy_always_brand()}</p>
      </SettingsSection>
    </fieldset>
    {#if writable}
      <div class="flex justify-end border-t pt-4">
        <Button type="submit" loading={busy} data-testid="hq-policy-save"
          >{m.hq_cat_policy_save()}</Button
        >
      </div>
    {/if}
  </form>
{/if}
