<script lang="ts">
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import {
    LABEL_MAKER_ROLES,
    LABEL_SETTINGS_LIMITS,
    type LabelMakerRole,
    type LabelSettings,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Field, Icon, IconButton, Input, Select, Switch, Textarea } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { tagBusiness } from '$lib/labels/tags';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';

  /**
   * Settings › Price tags (RX-14; MANAGER+, shops only): the lines a price
   * tag carries beyond the product and its MRP, for the Legal Metrology
   * (Packaged Commodities) Rules. A loose garment's tag (rule 26(f)) needs
   * the maker or marketer with address, customer care email and phone, the
   * size in cm and the MRP incl. of all taxes; pre-packed goods also the net
   * quantity and month/year of manufacture. Blank fields use the business's
   * own name, address and contact. Saved in `settings.labels`.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const business = businessQuery(ws);
  const L = LABEL_SETTINGS_LIMITS;

  interface SizeRow {
    id: number;
    size: string;
    measure: string;
  }
  interface Draft {
    makerRole: LabelMakerRole;
    makerName: string;
    makerAddress: string;
    careEmail: string;
    carePhone: string;
    countryOfOrigin: string;
    printMaker: boolean;
    showPrice: boolean;
    packaged: boolean;
    netQuantity: string;
    sizes: SizeRow[];
  }

  let nextId = 1;
  const toDraft = (s: LabelSettings): Draft => ({
    makerRole: s.makerRole,
    makerName: s.makerName ?? '',
    makerAddress: s.makerAddress ?? '',
    careEmail: s.careEmail ?? '',
    carePhone: s.carePhone ?? '',
    countryOfOrigin: s.countryOfOrigin ?? '',
    printMaker: s.printMaker,
    showPrice: s.showPrice,
    packaged: s.packaged,
    netQuantity: s.netQuantity,
    sizes: Object.entries(s.sizeChart).map(([size, measure]) => ({
      id: nextId++,
      size,
      measure,
    })),
  });

  const roleLabel = (r: LabelMakerRole): string => {
    switch (r) {
      case 'manufacturer':
        return m.settings_tags_role_manufacturer();
      case 'marketer':
        return m.settings_tags_role_marketer();
      case 'packer':
        return m.settings_tags_role_packer();
      case 'importer':
        return m.settings_tags_role_importer();
      default:
        return m.settings_tags_role_brand_owner();
    }
  };
  const roleOptions = $derived(LABEL_MAKER_ROLES.map((r) => ({ value: r, label: roleLabel(r) })));

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const PHONE = /^\+?[0-9][0-9 -]{5,18}[0-9]$/;

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_rail_price_tags,
      seed: () => (business.data ? toDraft(business.data.labels) : null),
      editable: () => ws.access.sections['price-tags'].write,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (d.careEmail.trim() && !EMAIL.test(d.careEmail.trim()))
          e.careEmail = m.settings_tags_err_email();
        if (d.carePhone.trim() && !PHONE.test(d.carePhone.trim()))
          e.carePhone = m.settings_tags_err_phone();
        const seen: string[] = [];
        d.sizes.forEach((r) => {
          const key = r.size.trim().toLowerCase();
          if (!key && !r.measure.trim()) return;
          if (!key || !r.measure.trim()) e[`size-${r.id}`] = m.settings_tags_err_size();
          else if (seen.includes(key)) e[`size-${r.id}`] = m.settings_tags_err_size_twice();
          seen.push(key);
        });
        return e;
      },
      save: async (d) => {
        const text = (v: string) => v.trim() || null;
        const sizeChart = Object.fromEntries(
          d.sizes
            .filter((r) => r.size.trim() && r.measure.trim())
            .map((r) => [r.size.trim(), r.measure.trim()]),
        );
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          labels: {
            makerRole: d.makerRole,
            makerName: text(d.makerName),
            makerAddress: text(d.makerAddress),
            careEmail: text(d.careEmail),
            carePhone: text(d.carePhone),
            countryOfOrigin: text(d.countryOfOrigin),
            printMaker: d.printMaker,
            showPrice: d.showPrice,
            packaged: d.packaged,
            netQuantity: d.netQuantity.trim() || '1 N',
            sizeChart,
          },
          expectedVersions: { labels: business.data?.versions.labels ?? 0 },
        });
        ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
        return toDraft(saved.labels);
      },
      refetch: () => business.refetch(),
    }),
  );

  const fallback = $derived(business.data ? tagBusiness(business.data) : null);

  function addSize() {
    if (!form.draft || form.draft.sizes.length >= L.sizeChartEntries) return;
    form.draft.sizes.push({ id: nextId++, size: '', measure: '' });
  }
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_price_tags(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_price_tags()} lead={m.settings_tags_lead()} />

{#if business.isError}
  <SectionError
    what={m.settings_tags_noun()}
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else if !form.loaded || !form.draft}
  <FormSkeleton rows={6} toggles />
{:else}
  {@const d = form.draft}
  {@const ro = !form.editable}
  {@const errors = form.visibleErrors}
  <ConflictAlert {form} />

  <SettingsBlock
    id="maker"
    title={m.settings_tags_maker()}
    description={m.settings_tags_maker_desc()}
  >
    <Field.Root
      orientation="horizontal"
      disabled={ro}
      class="flex-nowrap items-start justify-between gap-6"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label>{m.settings_tags_print_maker()}</Field.Label>
        <Field.Description>{m.settings_tags_print_maker_hint()}</Field.Description>
      </div>
      <Switch bind:checked={d.printMaker} disabled={ro} class="mt-0.5" />
    </Field.Root>
    <Field.Root disabled={ro} class="max-w-xs">
      <Field.Label>{m.settings_tags_role()}</Field.Label>
      <Select
        options={roleOptions}
        value={d.makerRole}
        onValueChange={(v) => (d.makerRole = v as LabelMakerRole)}
        disabled={ro}
      />
    </Field.Root>
    <Field.Root disabled={ro} class="max-w-xl">
      <Field.Label>{m.settings_tags_maker_name()}</Field.Label>
      <Input
        bind:value={d.makerName}
        maxlength={L.name}
        placeholder={fallback?.name ?? ''}
        disabled={ro}
      />
      <Field.Description>{m.settings_tags_blank_uses_business()}</Field.Description>
    </Field.Root>
    <Field.Root disabled={ro} class="max-w-xl">
      <Field.Label>{m.settings_tags_maker_address()}</Field.Label>
      <Textarea
        bind:value={d.makerAddress}
        maxlength={L.address}
        rows={2}
        placeholder={fallback?.address ?? ''}
        disabled={ro}
      />
    </Field.Root>
    <div class="grid max-w-xl gap-4 sm:grid-cols-2">
      <Field.Root disabled={ro} invalid={!!errors.careEmail}>
        <Field.Label>{m.settings_tags_care_email()}</Field.Label>
        <Input
          type="email"
          bind:value={d.careEmail}
          maxlength={L.email}
          placeholder={fallback?.email ?? ''}
          disabled={ro}
        />
        {#if errors.careEmail}<Field.Error>{errors.careEmail}</Field.Error>{/if}
      </Field.Root>
      <Field.Root disabled={ro} invalid={!!errors.carePhone}>
        <Field.Label>{m.settings_tags_care_phone()}</Field.Label>
        <Input
          type="tel"
          bind:value={d.carePhone}
          maxlength={L.phone}
          placeholder={fallback?.phone ?? ''}
          disabled={ro}
        />
        {#if errors.carePhone}<Field.Error>{errors.carePhone}</Field.Error>{/if}
      </Field.Root>
    </div>
    <Field.Root disabled={ro} class="max-w-xs">
      <Field.Label>{m.settings_tags_origin()}</Field.Label>
      <Input bind:value={d.countryOfOrigin} maxlength={L.country} disabled={ro} />
      <Field.Description>{m.settings_tags_origin_hint()}</Field.Description>
    </Field.Root>
  </SettingsBlock>

  <SettingsBlock
    id="sizes"
    title={m.settings_tags_sizes()}
    description={m.settings_tags_sizes_desc()}
  >
    {#if d.sizes.length > 0}
      <ul class="flex max-w-xl flex-col gap-3" aria-label={m.settings_tags_sizes()}>
        {#each d.sizes as row, i (row.id)}
          {@const error = errors[`size-${row.id}`]}
          {@const sizeWrong = !!error && !row.size.trim()}
          <li class="flex items-start gap-3">
            <Field.Root disabled={ro} invalid={sizeWrong} class="w-24 shrink-0">
              <Field.Label class={i > 0 ? 'sr-only' : ''}>{m.settings_tags_size()}</Field.Label>
              <Input bind:value={row.size} maxlength={L.sizeKey} disabled={ro} />
              {#if sizeWrong}<Field.Error>{error}</Field.Error>{/if}
            </Field.Root>
            <Field.Root disabled={ro} invalid={!!error && !sizeWrong} class="min-w-0 flex-1">
              <Field.Label class={i > 0 ? 'sr-only' : ''}>{m.settings_tags_measure()}</Field.Label>
              <Input
                bind:value={row.measure}
                maxlength={L.sizeValue}
                placeholder={m.settings_tags_measure_example()}
                disabled={ro}
              />
              {#if error && !sizeWrong}<Field.Error>{error}</Field.Error>{/if}
            </Field.Root>
            {#if !ro}
              <IconButton
                icon="trash"
                variant="ghost"
                class={i === 0 ? 'mt-7' : ''}
                label={m.settings_tags_size_remove({ size: row.size || String(i + 1) })}
                onclick={() => d.sizes.splice(i, 1)}
              />
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if !ro && d.sizes.length < L.sizeChartEntries}
      <Button variant="outline" size="sm" class="self-start" onclick={addSize}
        ><Icon name="plus" size={16} />{m.settings_tags_size_add()}</Button
      >
    {/if}
  </SettingsBlock>

  <SettingsBlock id="tag" title={m.settings_tags_tag()} description={m.settings_tags_tag_desc()}>
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          disabled={ro}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_tags_show_price()}</Field.Label>
            <Field.Description>{m.settings_tags_show_price_hint()}</Field.Description>
          </div>
          <Switch bind:checked={d.showPrice} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
      <li class="flex flex-col gap-4 py-4">
        <Field.Root
          orientation="horizontal"
          disabled={ro}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_tags_packaged()}</Field.Label>
            <Field.Description>{m.settings_tags_packaged_hint()}</Field.Description>
          </div>
          <Switch bind:checked={d.packaged} disabled={ro} class="mt-0.5" />
        </Field.Root>
        {#if d.packaged}
          <Field.Root disabled={ro} class="max-w-xs">
            <Field.Label>{m.settings_tags_net_qty()}</Field.Label>
            <Input bind:value={d.netQuantity} maxlength={L.netQuantity} disabled={ro} />
            <Field.Description>{m.settings_tags_net_qty_hint()}</Field.Description>
          </Field.Root>
        {/if}
      </li>
    </ul>
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
