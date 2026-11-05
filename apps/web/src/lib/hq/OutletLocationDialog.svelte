<script lang="ts">
  import {
    fetchSettingsBusiness,
    saveIdentity,
    settingsKeys,
    toPresentedError,
    toSectionState,
    type SettingsBusiness,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, FormSkeleton, toast } from '@ocopus/ui';
  import BusinessLocationField from '$lib/maps/BusinessLocationField.svelte';
  import {
    addressBody,
    businessLocationOf,
    locationAddress,
    type BusinessLocation,
  } from '$lib/maps/business-location';
  import { indianLocationErrors } from '$lib/maps/location-errors';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * HQ › Outlets › Set location (MAP-3): a company outlet's address and map
   * pin, on the same location field as the outlet's own Settings › General.
   * It writes the outlet's own identity (`PATCH /business/:id`, owners;
   * a franchise owner is one at a company outlet), so the API checks the
   * caller's role at that outlet. A franchisee's outlet keeps its address
   * to itself: HQ doesn't offer this there.
   */
  interface Props {
    open: boolean;
    outlet: { id: string; name: string } | null;
    onSaved?: () => void | Promise<void>;
  }
  let { open = $bindable(false), outlet, onSaved }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const business = createQuery(() => ({
    queryKey: settingsKeys.business(outlet?.id ?? ''),
    queryFn: () => fetchSettingsBusiness(client, outlet!.id),
    enabled: open && !!outlet,
    gcTime: 0,
  }));
  const section = $derived(toSectionState(business));

  let draft = $state<BusinessLocation | null>(null);
  let failure = $state<string | null>(null);
  let saving = $state(false);
  let tried = $state(false);

  // Seed once per opening (a refetch after a conflict reseeds).
  $effect(() => {
    if (!open) {
      draft = null;
      failure = null;
      tried = false;
      return;
    }
    if (business.data && !draft) draft = businessLocationOf(business.data.address);
  });

  const errors = $derived(
    draft && tried ? indianLocationErrors(locationAddress(draft), { required: false }) : {},
  );

  async function save(saved: SettingsBusiness) {
    if (!outlet || !draft) return;
    tried = true;
    if (Object.keys(errors).length) return;
    saving = true;
    failure = null;
    try {
      const next = await saveIdentity(client, outlet.id, {
        address: addressBody(draft, saved.address.country || 'IN'),
        expectedVersion: saved.versions.identity ?? 0,
      });
      queryClient.setQueryData(settingsKeys.business(outlet.id), next);
      toast.success(m.hq_outlet_location_saved({ name: outlet.name }));
      open = false;
      await onSaved?.();
    } catch (e) {
      const presented = toPresentedError(e);
      failure = presented.message;
      if (presented.code === 'SETTINGS_CONFLICT') {
        draft = null;
        await business.refetch();
      }
    } finally {
      saving = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{m.hq_outlet_location_title({ name: outlet?.name ?? '' })}</Dialog.Title>
      <Dialog.Description>{m.hq_outlet_location_lead()}</Dialog.Description>
    </Dialog.Header>

    {#if failure}
      <Alert tone="destructive">{failure}</Alert>
    {/if}

    <SectionView
      state={section}
      noun={m.hq_outlet_location_noun()}
      level={3}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    >
      {#snippet loading()}<FormSkeleton rows={4} />{/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data()}
        {#if draft}
          <div data-testid="hq-outlet-location">
            <BusinessLocationField
              value={draft}
              onChange={(next) => (draft = next)}
              label={m.hq_outlet_location_map({ name: outlet?.name ?? '' })}
              {errors}
              disabled={saving}
              businessId={outlet?.id ?? null}
            />
          </div>
        {/if}
      {/snippet}
    </SectionView>

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)} disabled={saving}
        >{m.common_cancel()}</Button
      >
      <Button
        loading={saving}
        disabled={!business.data || !draft}
        onclick={() => business.data && save(business.data)}>{m.common_save()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
