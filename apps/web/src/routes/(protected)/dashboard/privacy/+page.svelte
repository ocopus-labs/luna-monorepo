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
  import { Button, Icon, toast } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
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
        r.reused ? 'Your copy is already being prepared' : 'We’ll email you a link shortly',
      );
    } catch (error) {
      const presented = toPresentedError(error);
      exportNote =
        presented.kind === 'rate-limited'
          ? `Too many requests. Try again in ${Math.ceil((presented.retryAfterSeconds ?? 60) / 60)} min.`
          : presented.message;
    } finally {
      exporting = false;
    }
  }

  const statusLine = $derived.by(() => {
    if (latest.isError) return 'Couldn’t check on your last copy. You can still ask for a new one.';
    if (!job) return null;
    switch (job.status) {
      case 'queued':
      case 'running':
        return 'Preparing your copy. We’ll email you a link when it’s ready.';
      case 'ready':
        return job.expiresAt
          ? `Ready. The link we emailed works until ${formatDateTime(job.expiresAt)}${job.downloadedAt ? ' (downloaded)' : ''}.`
          : 'Ready. Check your email for the link.';
      case 'expired':
        return `Your last copy (${formatDateTime(job.createdAt)}) has expired and was deleted.`;
      case 'failed':
        return 'We couldn’t prepare your last copy. Ask again; if it fails twice, tell us.';
      default:
        return null;
    }
  });
</script>

<svelte:head><title>Privacy and data · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Privacy and data"
    lead="What you’ve agreed to, a copy of everything we hold about you, and deleting your account."
  />

  <SettingsSection
    id="consent"
    title="Consent"
    description="Change any of these at any time. Withdrawing is as easy as agreeing."
  >
    <ConsentSection />
  </SettingsSection>

  <SettingsSection
    id="export"
    title="Your data"
    description="Everything we hold about your account: profile, team memberships, consents, sign-ins, devices, assistant chats, shifts and the orders you took. A ZIP with JSON and spreadsheets, emailed as a link."
  >
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-3">
        <Button variant="outline" loading={exporting} disabled={building} onclick={exportData}>
          <Icon name="data-export" size={16} />
          {building ? 'Preparing…' : 'Email me a copy'}
        </Button>
        {#if exportNote}<p class="text-sm text-destructive" role="alert">{exportNote}</p>{/if}
      </div>
      <p class="text-sm text-muted-foreground empty:hidden" aria-live="polite">
        {statusLine ?? ''}
      </p>
      <p class="text-xs text-muted-foreground">
        The link works for {DATA_EXPORT_LINK_HOURS} hours and only while you’re signed in to this account.
      </p>
    </div>
  </SettingsSection>

  <SettingsSection
    id="delete"
    title="Delete account"
    description="Your account, not your businesses: those need a new owner or to be deleted first."
  >
    <DeletionSection userId={data.user.id} {pending} onExport={exportData} {exporting} />
  </SettingsSection>
</div>
