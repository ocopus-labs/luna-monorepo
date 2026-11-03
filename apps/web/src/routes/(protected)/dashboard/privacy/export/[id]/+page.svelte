<script lang="ts">
  import { ApiError, downloadAccountExport, toPresentedError } from '@ocopus/client-core';
  import { Alert, Button, Icon, PageHeader } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { saveFile } from '$lib/files/save';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import {
    forgetExportToken,
    readExportToken,
    stashExportToken,
    tokenFromHash,
  } from '$lib/account/privacy/export-link';

  /**
   * The emailed link to a data export (compliance PR-4). Signed in (the
   * protected layout sends a signed-out visitor to sign in and back), the
   * page fetches the ZIP with the link's token and saves it. The token never
   * appears in a request URL: `/export-link/<id>#token=…` keeps it in this
   * tab's sessionStorage, and the download is a POST with it in the body. The API answers
   * only the account that asked, with the right token, before the link
   * expires; this page says which of those went wrong.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const id = $derived(page.params.id ?? '');
  let token = $state('');

  type State = 'working' | 'done' | 'expired' | 'not_found' | 'not_ready' | 'error';
  let phase = $state<State>('working');
  let message = $state('');

  async function download() {
    phase = 'working';
    try {
      const blob = await downloadAccountExport(client, id, token);
      const day = new Date().toISOString().slice(0, 10);
      await saveFile(blob, `luna-account-data-${day}.zip`);
      phase = 'done';
      // Used: nothing on this page needs it again.
      forgetExportToken(sessionStorage, id);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 410) {
        phase = 'expired';
        forgetExportToken(sessionStorage, id);
      } else if (
        failure instanceof ApiError &&
        (failure.status === 404 || failure.status === 400)
      ) {
        phase = 'not_found';
        forgetExportToken(sessionStorage, id);
      } else if (failure instanceof ApiError && failure.status === 409) phase = 'not_ready';
      else {
        phase = 'error';
        message = toPresentedError(failure).message;
      }
    }
  }

  onMount(() => {
    // A link opened straight on this page (already signed in) still works.
    const fromHash = tokenFromHash(window.location.hash);
    if (fromHash) {
      stashExportToken(sessionStorage, id, fromHash);
      replaceState(window.location.pathname, page.state);
    }
    token = fromHash ?? readExportToken(sessionStorage, id) ?? '';
    if (!token) phase = 'not_found';
    else void download();
  });
</script>

<svelte:head
  ><title>{m.account_privacy_export_page_title({ app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

<div class="flex max-w-xl flex-col gap-6">
  <PageHeader
    back={{ href: '/dashboard/privacy', label: m.account_privacy_title() }}
    title={m.account_privacy_export_title()}
  />

  {#if phase === 'working'}
    <p class="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
      <Icon name="download" size={16} />
      {m.account_privacy_export_downloading()}
    </p>
  {:else if phase === 'done'}
    <Alert tone="success" title={m.account_privacy_export_downloaded()}>
      {m.account_privacy_export_downloaded_body()}
    </Alert>
    <div>
      <Button variant="outline" onclick={download}>{m.account_privacy_export_again()}</Button>
    </div>
  {:else if phase === 'expired'}
    <Alert tone="warning" title={m.account_privacy_export_link_expired()}>
      {m.account_privacy_export_link_expired_body()}
    </Alert>
    <div>
      <Button href="/dashboard/privacy#export">{m.account_privacy_export_ask_new()}</Button>
    </div>
  {:else if phase === 'not_found'}
    <Alert tone="destructive" title={m.account_privacy_export_not_found()}>
      {m.account_privacy_export_not_found_body()}
    </Alert>
    <div>
      <Button variant="outline" href="/dashboard/privacy#export">{m.account_privacy_title()}</Button
      >
    </div>
  {:else if phase === 'not_ready'}
    <Alert tone="info" title={m.account_privacy_export_not_ready()}>
      {m.account_privacy_export_not_ready_body()}
    </Alert>
  {:else}
    <Alert tone="destructive" title={m.account_privacy_export_error()}>{message}</Alert>
    <div><Button variant="outline" onclick={download}>{m.common_try_again()}</Button></div>
  {/if}
</div>
