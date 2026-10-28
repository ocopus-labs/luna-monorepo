<script lang="ts">
  import {
    deleteBrand,
    isBrandFounder,
    isBrandOwner,
    queryKeys,
    renameBrand,
    toPresentedError,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    ConfirmDialog,
    DropdownMenu,
    FormFooter,
    Icon,
    IconButton,
    Input,
    PageEmpty,
    PageHeader,
    SettingRow,
    SettingsGroup,
    toast,
  } from '@ocopus/ui';
  import { goto, invalidate } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import { hqLocked, hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { roleLabel } from '$lib/hq/format';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Settings (franchise-plan §5 "Settings", RX-42): the brand's name
   * (owners; an HQ write, so it needs an outlet on Enterprise) and the
   * danger zone: deleting the brand (founding owner only, never gated by
   * plan; it sits in the header's overflow menu, never as a red button on
   * the page: archetypes.md §1). Deleting unlinks every outlet; each keeps working on its own and
   * keeps its brand items as local items. A draft brand is finished in its
   * create wizard (the HQ layout sends its owners there).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const writable = $derived(coverage?.writable ?? false);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const founder = $derived(!!brand && isBrandFounder(brand, data.user.id));
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const env = publicEnv();

  let name = $state('');
  let seeded = $state(false);
  $effect(() => {
    if (brand && !seeded) {
      name = brand.name;
      seeded = true;
    }
  });
  let saving = $state(false);
  let failure = $state<HqWriteFailure | null>(null);
  const nameOk = $derived(name.trim().length >= 2 && name.trim().length <= 100);
  const changes = $derived(brand && name.trim() !== brand.name ? 1 : 0);
  const nameError = $derived(!nameOk && name.length > 0 ? m.hq_wizard_name_short() : null);

  function discard() {
    if (brand) name = brand.name;
    failure = null;
  }

  let deleteOpen = $state(false);
  let deleting = $state(false);
  let deleteError = $state<string | null>(null);

  async function save() {
    if (!brand || !nameOk) return;
    saving = true;
    failure = null;
    try {
      await renameBrand(client, brand.id, name.trim());
      toast.success(m.hq_settings_saved());
      void queryClient.invalidateQueries({ queryKey: queryKeys.account.brands() });
      await invalidate(`app:brand:${brand.slug}`);
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      saving = false;
    }
  }

  async function remove() {
    if (!brand) return;
    deleting = true;
    deleteError = null;
    try {
      await deleteBrand(client, brand.id);
      deleteOpen = false;
      toast.success(m.hq_settings_deleted({ name: brand.name }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.account.brands() });
      await goto('/franchise', { invalidateAll: true });
    } catch (e) {
      deleteError = toPresentedError(e).message;
      deleteOpen = false;
    } finally {
      deleting = false;
    }
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_settings(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_settings()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_settings_title()} description={m.hq_settings_lead()}>
      {#snippet actions()}
        {#if founder}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <IconButton {...props} icon="more" variant="outline" label={m.hq_settings_more()} />
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item variant="destructive" onSelect={() => (deleteOpen = true)}
                ><Icon name="trash" size={16} />{m.hq_settings_delete()}</DropdownMenu.Item
              >
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      {/snippet}
    </PageHeader>

    {#if failure?.plan}
      <PageEmpty kind="locked" {...hqLocked(owner, 'write')} />
    {:else if owner && coverage && !writable}
      <PageEmpty kind="locked" {...hqLocked(owner, 'readonly')} />
    {/if}
    {#if deleteError}<Alert tone="destructive">{deleteError}</Alert>{/if}

    <form
      class="flex flex-col"
      novalidate
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <SettingsGroup
        id="hq-brand"
        title={m.hq_settings_brand_title()}
        description={owner ? m.hq_settings_brand_desc() : m.hq_settings_brand_desc_member()}
      >
        {#if owner}
          <SettingRow
            label={m.hq_wizard_name_label()}
            description={m.hq_wizard_name_hint()}
            error={nameError}
            disabled={!writable}
          >
            {#snippet control()}
              <Input
                bind:value={name}
                maxlength={100}
                autocomplete="off"
                disabled={!writable}
                class="w-full sm:w-72"
                data-testid="hq-name"
              />
            {/snippet}
          </SettingRow>
        {:else}
          <SettingRow label={m.hq_wizard_name_label()}>
            {#snippet control()}<span class="text-sm text-foreground">{brand.name}</span>{/snippet}
          </SettingRow>
        {/if}
        <SettingRow label={m.hq_settings_your_role()}>
          {#snippet control()}<span class="text-sm text-foreground">{roleLabel(brand.role)}</span
            >{/snippet}
        </SettingRow>
      </SettingsGroup>

      {#if owner && writable}
        <FormFooter
          changes={nameOk ? changes : 0}
          {saving}
          error={failure && !failure.plan ? failure.message : null}
          onSave={() => void save()}
          onDiscard={discard}
        />
      {/if}
    </form>
  </div>

  <ConfirmDialog
    bind:open={deleteOpen}
    tone="destructive"
    title={m.hq_settings_delete_title({ name: brand.name })}
    description={m.hq_settings_delete_body()}
    confirmLabel={m.hq_settings_delete()}
    busy={deleting}
    onConfirm={remove}
  />
{/if}
