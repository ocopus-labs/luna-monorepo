<script lang="ts">
  import { ApiError, downloadAccountExport, toPresentedError } from '@ocopus/client-core';
  import { Alert, Button, Icon } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { saveFile } from '$lib/files/save';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * The emailed link to a data export (compliance PR-4). Signed in (the
   * protected layout sends a signed-out visitor to sign in and back), the
   * page fetches the ZIP with the link's token and saves it. The API answers
   * only the account that asked, with the right token, before the link
   * expires; this page says which of those went wrong.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const id = $derived(page.params.id ?? '');
  const token = $derived(page.url.searchParams.get('token') ?? '');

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
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 410) phase = 'expired';
      else if (failure instanceof ApiError && (failure.status === 404 || failure.status === 400))
        phase = 'not_found';
      else if (failure instanceof ApiError && failure.status === 409) phase = 'not_ready';
      else {
        phase = 'error';
        message = toPresentedError(failure).message;
      }
    }
  }

  onMount(() => {
    if (!token) phase = 'not_found';
    else void download();
  });
</script>

<svelte:head><title>Your data export · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex max-w-xl flex-col gap-6">
  <PageHeader title="Your data export" />

  {#if phase === 'working'}
    <p class="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
      <Icon name="download" size={16} /> Downloading your copy…
    </p>
  {:else if phase === 'done'}
    <Alert tone="success" title="Downloaded">
      A ZIP with one JSON file and a spreadsheet for each list. Keep it somewhere safe: it holds
      your personal data.
    </Alert>
    <div><Button variant="outline" onclick={download}>Download again</Button></div>
  {:else if phase === 'expired'}
    <Alert tone="warning" title="This link has expired">
      The file was deleted when the link ran out. Ask for a new copy.
    </Alert>
    <div><Button href="/dashboard/privacy#export">Ask for a new copy</Button></div>
  {:else if phase === 'not_found'}
    <Alert tone="destructive" title="This link doesn’t work here">
      It may be incomplete, or for a different account. Sign in with the account that asked for the
      copy and open the link from the email again.
    </Alert>
    <div><Button variant="outline" href="/dashboard/privacy#export">Privacy and data</Button></div>
  {:else if phase === 'not_ready'}
    <Alert tone="info" title="Still being prepared">
      We’ll email you again when it’s ready. You can also check on Privacy and data.
    </Alert>
  {:else}
    <Alert tone="destructive" title="That didn’t work">{message}</Alert>
    <div><Button variant="outline" onclick={download}>Try again</Button></div>
  {/if}
</div>
