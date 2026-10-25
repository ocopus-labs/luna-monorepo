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
  import { Alert, Button, ConfirmDialog, Field, Input, toast } from '@ocopus/ui';
  import { goto, invalidate } from '$app/navigation';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { publicEnv } from '$lib/env';
  import HqPlanNotice from '$lib/hq/HqPlanNotice.svelte';
  import { hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { roleLabel } from '$lib/hq/format';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Settings (franchise-plan §5 "Settings", RX-42): the brand's name
   * (owners; an HQ write, so it needs an outlet on Enterprise) and the
   * danger zone: deleting the brand (founding owner only, never gated by
   * plan). Deleting unlinks every outlet; each keeps working on its own and
   * keeps its brand items as local items. A draft brand is finished in its
   * create wizard (the HQ layout sends its owners there).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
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
  <PageHeader title={m.hq_settings_title()} lead={m.hq_settings_lead()} />

  <div class="flex flex-col">
    <SettingsSection
      id="hq-brand"
      title={m.hq_settings_brand_title()}
      description={owner ? m.hq_settings_brand_desc() : m.hq_settings_brand_desc_member()}
    >
      {#if owner}
        <form
          class="flex flex-col gap-4 sm:flex-row sm:items-end"
          onsubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field.Root class="sm:w-80" invalid={!nameOk && name.length > 0}>
            <Field.Label>{m.hq_wizard_name_label()}</Field.Label>
            <Input bind:value={name} maxlength={100} autocomplete="off" data-testid="hq-name" />
            {#if !nameOk && name.length > 0}<Field.Error message={m.hq_wizard_name_short()} />{/if}
          </Field.Root>
          <Button type="submit" loading={saving} disabled={!nameOk || name.trim() === brand.name}
            >{m.common_save()}</Button
          >
        </form>
        {#if failure}
          {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
              >{failure.message}</Alert
            >{/if}
        {/if}
      {:else}
        <dl class="grid gap-1 text-sm">
          <dt class="text-muted-foreground">{m.hq_wizard_name_label()}</dt>
          <dd class="text-foreground">{brand.name}</dd>
          <dt class="pt-3 text-muted-foreground">{m.hq_settings_your_role()}</dt>
          <dd class="text-foreground">{roleLabel(brand.role)}</dd>
        </dl>
      {/if}
    </SettingsSection>

    {#if founder}
      <SettingsSection
        id="hq-danger"
        title={m.hq_settings_danger_title()}
        description={m.hq_settings_delete_desc()}
      >
        <div>
          <Button variant="destructive" onclick={() => (deleteOpen = true)}
            >{m.hq_settings_delete()}</Button
          >
        </div>
        {#if deleteError}<Alert tone="destructive">{deleteError}</Alert>{/if}
      </SettingsSection>
    {/if}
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
