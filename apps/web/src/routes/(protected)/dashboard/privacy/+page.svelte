<script lang="ts">
  import {
    fetchAccountExport,
    formatDateTime,
    privacyRequestKeys,
    requestAccountExport,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { DATA_EXPORT_LINK_HOURS } from '@ocopus/domain/browser';
  import { Button, Icon, PageHeader, SettingsGroup, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { effectiveDeletion } from '$lib/account/deletion.svelte';
  import ConsentSection from '$lib/account/privacy/ConsentSection.svelte';
  import DeletionSection from '$lib/account/privacy/DeletionSection.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  // PRD 01 AUTH-FR-25..29: consent, a copy of your data, and deletion.
  // The copy (compliance PR-4) is built in the background and emailed as a
  // link that works for DATA_EXPORT_LINK_HOURS, only when signed in here.
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const pending = $derived(effectiveDeletion(data.deletion));

  const latest = createQuery(() => ({
    queryKey: privacyRequestKeys.accountExport,
    queryFn: () => fetchAccountExport(client),
    staleTime: 5_000,
    // While one is being built, look again every few seconds.
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === 'queued' || s === 'running' ? 4_000 : false;
    },
  }));
  const job = $derived(latest.data ?? null);
  const building = $derived(job?.status === 'queued' || job?.status === 'running');

  let exporting = $state(false);
  let exportNote = $state<string | null>(null);

  async function exportData() {
    exporting = true;
    exportNote = null;
    try {
      const r = await requestAccountExport(client);
      await latest.refetch();
      toast.success(
        r.reused ? m.account_privacy_export_reused() : m.account_privacy_export_requested(),
      );
    } catch (error) {
      const presented = toPresentedError(error);
      exportNote =
        presented.kind === 'rate-limited'
          ? m.account_privacy_export_rate_limited({
              minutes: String(Math.ceil((presented.retryAfterSeconds ?? 60) / 60)),
            })
          : presented.message;
    } finally {
      exporting = false;
    }
  }

  const statusLine = $derived.by(() => {
    if (latest.isError) return m.account_privacy_export_check_failed();
    if (!job) return null;
    switch (job.status) {
      case 'queued':
      case 'running':
        return m.account_privacy_export_preparing();
      case 'ready':
        return job.expiresAt
          ? job.downloadedAt
            ? m.account_privacy_export_ready_until_downloaded({
                time: formatDateTime(job.expiresAt),
              })
            : m.account_privacy_export_ready_until({ time: formatDateTime(job.expiresAt) })
          : m.account_privacy_export_ready();
      case 'expired':
        return m.account_privacy_export_expired({ time: formatDateTime(job.createdAt) });
      case 'failed':
        return m.account_privacy_export_failed();
      default:
        return null;
    }
  });
</script>

<svelte:head
  ><title>{m.account_privacy_page_title({ app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

<div class="flex flex-col gap-8">
  <PageHeader title={m.account_privacy_title()} description={m.account_privacy_lead()} />

  <SettingsGroup
    id="consent"
    title={m.account_privacy_consent_title()}
    description={m.account_privacy_consent_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <ConsentSection />
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="export"
    title={m.account_privacy_data_title()}
    description={m.account_privacy_data_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <div class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center gap-3">
          <Button variant="outline" loading={exporting} disabled={building} onclick={exportData}>
            <Icon name="data-export" size={16} />
            {building ? m.account_privacy_preparing() : m.account_privacy_email_copy()}
          </Button>
          {#if exportNote}<p class="text-sm text-destructive" role="alert">{exportNote}</p>{/if}
        </div>
        <p class="text-sm text-muted-foreground empty:hidden" aria-live="polite">
          {statusLine ?? ''}
        </p>
        <p class="text-xs text-muted-foreground">
          {m.account_privacy_link_hours({ hours: String(DATA_EXPORT_LINK_HOURS) })}
        </p>
      </div>
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="delete"
    title={m.account_privacy_delete_title()}
    description={m.account_privacy_delete_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <DeletionSection userId={data.user.id} {pending} onExport={exportData} {exporting} />
    </div>
  </SettingsGroup>
</div>
