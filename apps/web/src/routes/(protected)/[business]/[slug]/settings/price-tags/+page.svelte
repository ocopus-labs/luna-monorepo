<script lang="ts">
  import { saveBusinessSettings, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import {
    LABEL_MAKER_ROLES,
    LABEL_SETTINGS_LIMITS,
    type LabelMakerRole,
    type LabelSettings,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    ErrorState,
    Field,
    FormSkeleton,
    Icon,
    IconButton,
    Input,
    PageHeader,
    Select,
    SettingRow,
    SettingsGroup,
    Switch,
    Textarea,
  } from '@ocopus/ui';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { publicEnv } from '$lib/env';
  import { tagBusiness } from '$lib/labels/tags';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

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

  /** What a blank field prints (the business's own detail), said, not shown as a placeholder. */
  const blankUses = (v: string | null | undefined) =>
    v ? m.settings_u4_tags_blank_uses({ value: v }) : m.settings_tags_blank_uses_business();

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

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_price_tags()} description={m.settings_tags_lead()} />

  {#if business.isError && !business.data}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_tags_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(business.error).message })}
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

    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="maker"
        title={m.settings_tags_maker()}
        description={m.settings_tags_maker_desc()}
      >
        <SettingRow
          label={m.settings_tags_print_maker()}
          description={m.settings_tags_print_maker_hint()}
        >
          {#snippet control()}<Switch bind:checked={d.printMaker} disabled={ro} />{/snippet}
        </SettingRow>
        {#if d.printMaker}
          <SettingRow indent label={m.settings_tags_role()}>
            {#snippet control()}
              <Select
                options={roleOptions}
                value={d.makerRole}
                onValueChange={(v) => (d.makerRole = v as LabelMakerRole)}
                disabled={ro}
                class="w-56"
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            layout="stacked"
            label={m.settings_tags_maker_name()}
            description={blankUses(fallback?.name)}
          >
            {#snippet control()}
              <Input bind:value={d.makerName} maxlength={L.name} disabled={ro} />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            layout="stacked"
            label={m.settings_tags_maker_address()}
            description={blankUses(fallback?.address)}
          >
            {#snippet control()}
              <Textarea bind:value={d.makerAddress} maxlength={L.address} rows={2} disabled={ro} />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            label={m.settings_tags_care_email()}
            description={blankUses(fallback?.email)}
            error={errors.careEmail}
          >
            {#snippet control()}
              <Input
                type="email"
                bind:value={d.careEmail}
                maxlength={L.email}
                disabled={ro}
                class="w-64"
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            label={m.settings_tags_care_phone()}
            description={blankUses(fallback?.phone)}
            error={errors.carePhone}
          >
            {#snippet control()}
              <Input
                type="tel"
                bind:value={d.carePhone}
                maxlength={L.phone}
                disabled={ro}
                class="w-48"
              />
            {/snippet}
          </SettingRow>
        {/if}
        <SettingRow label={m.settings_tags_origin()} description={m.settings_tags_origin_hint()}>
          {#snippet control()}
            <Input
              bind:value={d.countryOfOrigin}
              maxlength={L.country}
              disabled={ro}
              class="w-48"
            />
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        id="sizes"
        title={m.settings_tags_sizes()}
        description={m.settings_tags_sizes_desc()}
      >
        {#if d.sizes.length > 0}
          <ul class="flex flex-col gap-3 py-1" aria-label={m.settings_tags_sizes()}>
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
                  <Field.Label class={i > 0 ? 'sr-only' : ''}
                    >{m.settings_tags_measure()}</Field.Label
                  >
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
        {#snippet footnote()}
          {#if !ro && d.sizes.length < L.sizeChartEntries}
            <Button variant="outline" onclick={addSize}
              ><Icon name="plus" size={16} />{m.settings_tags_size_add()}</Button
            >
          {/if}
        {/snippet}
      </SettingsGroup>

      <SettingsGroup
        id="tag"
        title={m.settings_tags_tag()}
        description={m.settings_tags_tag_desc()}
      >
        <SettingRow
          label={m.settings_tags_show_price()}
          description={m.settings_tags_show_price_hint()}
        >
          {#snippet control()}<Switch bind:checked={d.showPrice} disabled={ro} />{/snippet}
        </SettingRow>
        <SettingRow
          label={m.settings_tags_packaged()}
          description={m.settings_tags_packaged_hint()}
        >
          {#snippet control()}<Switch bind:checked={d.packaged} disabled={ro} />{/snippet}
        </SettingRow>
        {#if d.packaged}
          <SettingRow
            indent
            label={m.settings_tags_net_qty()}
            description={m.settings_tags_net_qty_hint()}
          >
            {#snippet control()}
              <Input
                bind:value={d.netQuantity}
                maxlength={L.netQuantity}
                disabled={ro}
                class="w-40"
              />
            {/snippet}
          </SettingRow>
        {/if}
        {#snippet footnote()}{#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}{/snippet}
      </SettingsGroup>
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
