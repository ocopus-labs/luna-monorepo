<script lang="ts">
  import { dateKey, exportAccountData, toPresentedError } from '@ocopus/client-core';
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
  let { data }: PageProps = $props();
  const env = publicEnv();
  const pending = $derived(effectiveDeletion(data.deletion));

  let exporting = $state(false);
  let exportNote = $state<string | null>(null);

  /** AUTH-FR-28: save the export as `account-data-<YYYY-MM-DD>.json`. */
  async function exportData() {
    exporting = true;
    exportNote = null;
    try {
      const doc = await exportAccountData(browserStaffClient());
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `account-data-${dateKey(new Date())}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Your data is downloading');
    } catch (error) {
      const presented = toPresentedError(error);
      exportNote =
        presented.kind === 'rate-limited'
          ? `Too many exports. Try again in ${presented.retryAfterSeconds ?? 60}s.`
          : presented.message;
    } finally {
      exporting = false;
    }
  }
</script>

<svelte:head><title>Privacy and data · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="mx-auto w-full max-w-4xl">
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
    description="Your profile, preferences, team memberships and the orders you took, as one JSON file."
  >
    <div class="flex flex-wrap items-center gap-3">
      <Button variant="outline" loading={exporting} onclick={exportData}>
        <Icon name="data-export" size={16} />
        {exporting ? 'Preparing…' : 'Download my data'}
      </Button>
      {#if exportNote}<p class="text-sm text-destructive" role="alert">{exportNote}</p>{/if}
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
