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
  import {
    Button,
    ErrorState,
    Field,
    PageHeader,
    SettingsGroup,
    Skeleton,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { beforeNavigate } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import FormAlert from '$lib/auth/FormAlert.svelte';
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
  // Message functions, called at render time so the words follow the UI language.
  const ALERTS: {
    key: Exclude<Alerts, 'emailNotifications'>;
    label: () => string;
    description: () => string;
  }[] = [
    {
      key: 'orderAlerts',
      label: m.account_notif_order_alerts,
      description: m.account_notif_order_alerts_description,
    },
    {
      key: 'paymentAlerts',
      label: m.account_notif_payment_alerts,
      description: m.account_notif_payment_alerts_description,
    },
    {
      key: 'securityAlerts',
      label: m.account_notif_security_alerts,
      description: m.account_notif_security_alerts_description,
    },
    {
      key: 'weeklyDigest',
      label: m.account_notif_weekly,
      description: m.account_notif_weekly_description,
    },
    {
      key: 'subprocessorNotices',
      label: m.account_notif_subprocessors,
      description: m.account_notif_subprocessors_description,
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
      toast.success(m.account_notif_saved());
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
      !confirm(m.account_notif_leave_confirm())
    ) {
      navigation.cancel();
    }
  });
</script>

<svelte:head><title>{m.account_notif_page_title({ app: env.PUBLIC_APP_NAME })}</title></svelte:head>

{#snippet rowSkeleton(count: number)}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label={m.common_loading()}>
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

<form class="flex flex-col gap-8" novalidate onsubmit={save}>
  <PageHeader
    title={m.account_notif_title()}
    description={m.account_notif_lead({ email: data.user.email })}
  />

  <FormAlert message={failure} />

  <!-- This device (pwa-brief §5.1, §6.8): installing the app and order alerts. -->
  <DeviceAppSection userId={data.user.id} />

  <SettingsGroup
    id="email-alerts"
    title={m.account_notif_email_title()}
    description={m.account_notif_email_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      {#if prefsSection.current.status === 'loading' || !draft}
        {#if prefsSection.current.status === 'error'}
          <ErrorState
            level={3}
            title={m.account_notif_load_failed()}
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
            m.account_notif_email_label(),
            draft.emailNotifications ? m.account_notif_email_on() : m.account_notif_email_off(),
            draft.emailNotifications,
            (v) => setAlert('emailNotifications', v),
          )}
        </ul>
        <ul
          class="-mt-5 flex flex-col divide-y border-b pl-0 sm:pl-6"
          aria-label={m.account_notif_alerts_list()}
        >
          {#each ALERTS as alert (alert.key)}
            {@render toggleRow(
              alert.label(),
              alert.description(),
              draft[alert.key],
              (v) => setAlert(alert.key, v),
              !draft.emailNotifications,
            )}
          {/each}
        </ul>
      {/if}
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="marketing"
    title={m.account_notif_marketing_title()}
    description={m.account_notif_marketing_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      {#if consentSection.current.status === 'error'}
        <ErrorState
          level={3}
          title={m.account_notif_marketing_failed()}
          message={consentSection.current.error.message}
          onRetry={() => consent.refetch()}
          retrying={consent.isFetching}
        />
      {:else if marketing === null}
        {@render rowSkeleton(1)}
      {:else}
        <ul class="flex flex-col divide-y border-y">
          {@render toggleRow(
            m.account_notif_marketing_label(),
            m.account_notif_marketing_row(),
            marketing,
            (v) => (marketing = v),
          )}
        </ul>
      {/if}
    </div>
  </SettingsGroup>

  <div
    class="sticky bottom-24 z-10 mt-8 flex flex-wrap items-center justify-end gap-3 border-t bg-background/95 py-4 backdrop-blur md:bottom-0"
  >
    <p class="mr-auto text-sm text-muted-foreground" aria-live="polite">
      {#if !canSave && (prefsSection.current.status === 'error' || consentSection.current.status === 'error')}
        {m.account_notif_save_off()}
      {:else if dirty}
        {m.account_notif_unsaved()}
      {/if}
    </p>
    {#if dirty}<Button variant="ghost" onclick={discard} disabled={saving}
        >{m.common_discard()}</Button
      >{/if}
    <Button type="submit" loading={saving} disabled={!canSave}
      >{saving ? m.common_saving() : m.account_save_changes()}</Button
    >
  </div>
</form>

<!-- The owner's daily summary (restroiq-gaps-brief §1.8): Stop per business,
     acted on at once (outside the Save form). -->
<div class="flex flex-col pt-6">
  <DailySummarySubscriptions />
</div>
