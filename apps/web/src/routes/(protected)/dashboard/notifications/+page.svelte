<script lang="ts">
  import {
    fetchConsentState,
    fetchPreferences,
    grantConsent,
    queryKeys,
    revokeConsent,
    toPresentedError,
    updateNotificationPreferences,
    type NotificationPreferenceKey,
    type NotificationPreferences,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, ErrorState, Field, Skeleton, Switch, toast } from '@ocopus/ui';
  import { beforeNavigate } from '$app/navigation';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import DeviceAppSection from '$lib/pwa/DeviceAppSection.svelte';
  import DailySummarySubscriptions from '$lib/account/DailySummarySubscriptions.svelte';
  import { publicEnv } from '$lib/env';
  import { CONSENT_VERSION, browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  // PRD 01 §5.7. Loaded uncached into sections; a failed load shows the error
  // and blocks Save, so defaults are never saved over real choices
  // (AUTH-FR-32). Marketing email follows the `marketing` consent record
  // (AUTH-FR-35, Q68): consent first, then the preference mirror.
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const prefs = createQuery(() => ({
    queryKey: queryKeys.account.preferences(),
    queryFn: () => fetchPreferences(client),
    staleTime: 0,
  }));
  const consent = createQuery(() => ({
    queryKey: queryKeys.account.consent(),
    queryFn: () => fetchConsentState(client),
    staleTime: 0,
  }));
  const prefsSection = sectionState(
    () => prefs,
    () => ({ isEmpty: () => false }),
  );
  const consentSection = sectionState(
    () => consent,
    () => ({ isEmpty: () => false }),
  );

  type Alerts = Exclude<NotificationPreferenceKey, 'marketingEmails'>;
  const ALERTS: {
    key: Exclude<Alerts, 'emailNotifications'>;
    label: string;
    description: string;
  }[] = [
    {
      key: 'orderAlerts',
      label: 'Order alerts',
      description: 'Orders that need your attention, such as ones waiting for approval.',
    },
    {
      key: 'paymentAlerts',
      label: 'Payment alerts',
      description: 'Payments and refunds across your businesses.',
    },
    {
      key: 'securityAlerts',
      label: 'Security alerts',
      description: 'Sign-ins and changes to your password or two-step verification.',
    },
    {
      key: 'weeklyDigest',
      label: 'Weekly summary',
      description: 'A short summary of how your businesses did that week.',
    },
    {
      key: 'subprocessorNotices',
      label: 'Sub-processor changes',
      description:
        'For business owners: 30 days’ notice before we add or change a service that handles your business’s data.',
    },
  ];

  // The draft follows the server state: it resets whenever a load or a save
  // returns new values, and edits override it until then.
  const seed = $derived(prefs.data?.notifications ?? null);
  const seedMarketing = $derived(consent.data?.marketing ?? null);
  function alertsOf(n: NotificationPreferences): Record<Alerts, boolean> {
    const { marketingEmails: _ignored, ...alerts } = n;
    return { ...alerts };
  }
  let draft = $derived<Record<Alerts, boolean> | null>(seed ? alertsOf(seed) : null);
  let marketing = $derived<boolean | null>(seedMarketing);
  function setAlert(key: Alerts, value: boolean) {
    if (draft) draft = { ...draft, [key]: value };
  }

  const alertsDirty = $derived(
    !!draft && !!seed && (Object.keys(draft) as Alerts[]).some((k) => draft![k] !== seed![k]),
  );
  const marketingDirty = $derived(marketing !== null && marketing !== seedMarketing);
  const dirty = $derived(alertsDirty || marketingDirty);
  const canSave = $derived(
    prefsSection.current.status === 'data' && consentSection.current.status === 'data',
  );

  let saving = $state(false);
  let failure = $state<string | null>(null);

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!canSave || !draft || !dirty) return;
    saving = true;
    failure = null;
    try {
      if (marketingDirty && marketing !== null) {
        try {
          if (marketing) await grantConsent(client, 'marketing', CONSENT_VERSION);
          else await revokeConsent(client, 'marketing');
        } catch (error) {
          marketing = seedMarketing;
          throw error;
        }
      }
      const patch: Partial<Record<NotificationPreferenceKey, boolean>> = alertsDirty
        ? { ...draft }
        : {};
      if (marketingDirty && marketing !== null) patch.marketingEmails = marketing;
      const saved = await updateNotificationPreferences(client, patch);
      queryClient.setQueryData(queryKeys.account.preferences(), saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.account.consent() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.account.consentHistory() }),
      ]);
      toast.success('Notification settings saved');
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }

  function discard() {
    draft = seed ? alertsOf(seed) : null;
    marketing = seedMarketing;
    failure = null;
  }

  beforeNavigate((navigation) => {
    if (
      dirty &&
      !saving &&
      navigation.type !== 'leave' &&
      !confirm('Leave without saving your notification changes?')
    ) {
      navigation.cancel();
    }
  });
</script>

<svelte:head><title>Notifications · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#snippet rowSkeleton(count: number)}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading">
    {#each Array.from({ length: count }, (_, i) => i) as i (i)}
      <li class="flex items-center gap-6 py-4">
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-72 max-w-full" />
        </div>
        <Skeleton class="h-6 w-10 rounded-full" />
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet toggleRow(
  label: string,
  description: string,
  checked: boolean,
  onChange: (v: boolean) => void,
  disabled = false,
)}
  <li class="py-4">
    <Field.Root
      orientation="horizontal"
      {disabled}
      class="flex-nowrap items-start justify-between gap-6"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label class="text-sm font-medium text-foreground">{label}</Field.Label>
        <Field.Description>{description}</Field.Description>
      </div>
      <Switch bind:checked={() => checked, onChange} class="mt-0.5" />
    </Field.Root>
  </li>
{/snippet}

<form class="flex flex-col" novalidate onsubmit={save}>
  <PageHeader
    title="Notifications"
    lead="Alerts on this device, and the email we send to {data.user.email}."
  />

  <FormAlert message={failure} />

  <!-- This device (pwa-brief §5.1, §6.8): installing the app and order alerts. -->
  <DeviceAppSection userId={data.user.id} />

  <SettingsSection
    id="email-alerts"
    title="Email alerts"
    description="About your businesses and your account. Turning email off pauses every alert below."
  >
    {#if prefsSection.current.status === 'loading' || !draft}
      {#if prefsSection.current.status === 'error'}
        <ErrorState
          level={3}
          title="Couldn’t load your notification settings"
          message={prefsSection.current.error.message}
          onRetry={() => prefs.refetch()}
          retrying={prefs.isFetching}
        />
      {:else}
        {@render rowSkeleton(5)}
      {/if}
    {:else}
      <ul class="flex flex-col divide-y border-y">
        {@render toggleRow(
          'Email notifications',
          draft.emailNotifications
            ? 'On. Choose which alerts below.'
            : 'Off. Nothing below is sent; your choices are kept.',
          draft.emailNotifications,
          (v) => setAlert('emailNotifications', v),
        )}
      </ul>
      <ul class="-mt-5 flex flex-col divide-y border-b pl-0 sm:pl-6" aria-label="Alerts">
        {#each ALERTS as alert (alert.key)}
          {@render toggleRow(
            alert.label,
            alert.description,
            draft[alert.key],
            (v) => setAlert(alert.key, v),
            !draft.emailNotifications,
          )}
        {/each}
      </ul>
    {/if}
  </SettingsSection>

  <SettingsSection
    id="marketing"
    title="News and offers"
    description="Product updates and offers from us. Changing this also updates your marketing consent."
  >
    {#if consentSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load your marketing choice"
        message={consentSection.current.error.message}
        onRetry={() => consent.refetch()}
        retrying={consent.isFetching}
      />
    {:else if marketing === null}
      {@render rowSkeleton(1)}
    {:else}
      <ul class="flex flex-col divide-y border-y">
        {@render toggleRow(
          'Product news and offers',
          'Occasional product updates and offers.',
          marketing,
          (v) => (marketing = v),
        )}
      </ul>
    {/if}
  </SettingsSection>

  <div
    class="sticky bottom-24 z-10 mt-8 flex flex-wrap items-center justify-end gap-3 border-t bg-background/95 py-4 backdrop-blur md:bottom-0"
  >
    <p class="mr-auto text-sm text-muted-foreground" aria-live="polite">
      {#if !canSave && (prefsSection.current.status === 'error' || consentSection.current.status === 'error')}
        Saving is off until your settings load.
      {:else if dirty}
        You have unsaved changes.
      {/if}
    </p>
    {#if dirty}<Button variant="ghost" onclick={discard} disabled={saving}>Discard</Button>{/if}
    <Button type="submit" loading={saving} disabled={!canSave}
      >{saving ? 'Saving…' : 'Save changes'}</Button
    >
  </div>
</form>

<!-- The owner's daily summary (restroiq-gaps-brief §1.8): Stop per business,
     acted on at once (outside the Save form). -->
<div class="flex flex-col pt-6">
  <DailySummarySubscriptions />
</div>
