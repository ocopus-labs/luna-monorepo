<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { Alert, Button, ConfirmDialog, Icon, Skeleton } from '@ocopus/ui';
  import {
    ApiError,
    browserStorage,
    clearGuestHistory,
    exportCustomerData,
    fetchCustomerProfile,
    fetchCustomerSessions,
    formatDate,
    requestCustomerDeletion,
    cancelCustomerDeletion,
    revokeCustomerSession,
    type CustomerProfile,
    type CustomerSession,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import { signOutCustomer, storeClient } from '$lib/store/customer.svelte';
  import { liveOrders } from '$lib/store/live-orders.svelte';

  /**
   * Privacy (CX3): the existing account controls in one place: signed-in
   * devices (sign one out), a copy of your data (GDPR Art. 20 / DPDP), delete
   * the account (30 days to change your mind), and this browser's own hub
   * history, which never leaves the device.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const c = storeClient();

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error' };
  let sessions = $state<Load<CustomerSession[]>>({ state: 'loading' });
  let profile = $state<Load<CustomerProfile>>({ state: 'loading' });
  let note = $state<{ tone: 'info' | 'destructive'; text: string } | null>(null);
  let exporting = $state(false);
  let deleteOpen = $state(false);
  let clearOpen = $state(false);

  async function loadSessions() {
    sessions = { state: 'loading' };
    try {
      sessions = { state: 'ready', value: await fetchCustomerSessions(c) };
    } catch {
      sessions = { state: 'error' };
    }
  }
  async function loadProfile() {
    try {
      profile = { state: 'ready', value: await fetchCustomerProfile(c) };
    } catch {
      profile = { state: 'error' };
    }
  }
  onMount(() => {
    void loadSessions();
    void loadProfile();
  });

  const deletionDate = $derived(
    profile.state === 'ready' && profile.value.deletionRequestedAt
      ? formatDate(Date.parse(profile.value.deletionRequestedAt) + 30 * 86_400_000)
      : null,
  );

  const device = (ua: string | null) => {
    if (!ua) return m.store_account_unknown_device();
    const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : m.store_account_device_generic();
    const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : m.store_account_browser_generic();
    return m.store_account_browser_on({ browser: br, os });
  };

  async function revoke(s: CustomerSession) {
    if (s.current) {
      await signOutCustomer();
      await goto(storePath('/hub'));
      return;
    }
    try {
      await revokeCustomerSession(c, s.id);
    } catch {
      note = { tone: 'destructive', text: m.store_account_action_failed() };
    }
    await loadSessions();
  }

  async function download() {
    note = null;
    exporting = true;
    try {
      const data = await exportCustomerData(c);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my-data.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      note = {
        tone: 'destructive',
        text:
          err instanceof ApiError && err.status === 429
            ? m.store_account_export_wait({ minutes: Math.ceil((err.retryAfterSeconds ?? 3600) / 60) })
            : m.store_account_export_failed(),
      };
    } finally {
      exporting = false;
    }
  }

  async function deleteAccount() {
    deleteOpen = false;
    try {
      await requestCustomerDeletion(c);
    } catch {
      note = { tone: 'destructive', text: m.store_account_action_failed() };
    }
    await loadProfile();
  }

  async function undoDeletion() {
    try {
      await cancelCustomerDeletion(c);
    } catch {
      note = { tone: 'destructive', text: m.store_account_action_failed() };
    }
    await loadProfile();
  }

  function clearDevice() {
    clearOpen = false;
    clearGuestHistory(browserStorage());
    void liveOrders.refresh(true);
    note = { tone: 'info', text: m.store_acct_device_cleared() };
  }
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_account_privacy(), name: appName })}</title></svelte:head>

<h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">{m.store_account_privacy()}</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">
  {m.store_acct_privacy_intro({ name: appName })}
  <a href="/privacy" class="font-medium text-foreground underline underline-offset-4 hover:text-primary">{m.store_account_notice_link()}</a>
</p>

{#if note}<Alert tone={note.tone} role={note.tone === 'destructive' ? 'alert' : 'status'} class="mt-4">{note.text}</Alert>{/if}
{#if deletionDate}
  <Alert tone="warning" class="mt-4" title={m.store_account_deletion_on({ date: deletionDate })}>
    {m.store_account_deletion_body()}
    {#snippet actions()}<Button size="sm" onclick={undoDeletion}>{m.store_account_cancel_deletion()}</Button>{/snippet}
  </Alert>
{/if}

<section class="mt-8" aria-labelledby="priv-devices">
  <h2 id="priv-devices" class="text-lg font-semibold">{m.store_account_devices()}</h2>
  {#if sessions.state === 'loading'}
    <ul class="mt-2 divide-y divide-border" aria-hidden="true">
      {#each [0, 1] as i (i)}<li class="flex justify-between py-3.5"><Skeleton class="h-4 w-44" /><Skeleton class="h-4 w-16" /></li>{/each}
    </ul>
  {:else if sessions.state === 'error'}
    <div class="mt-2 flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={loadSessions}>{m.common_retry()}</Button>
    </div>
  {:else}
    <ul class="mt-2 divide-y divide-border border-t border-border" data-testid="session-list">
      {#each sessions.value as s (s.id)}
        <li class="flex items-center justify-between gap-3 py-3.5 text-[0.9375rem]">
          <span class="min-w-0">
            <span class="block">
              {device(s.userAgent)}{#if s.current}<span class="ml-2 text-sm text-success">{m.store_account_this_device()}</span>{/if}
            </span>
            <span class="block text-sm text-muted-foreground">{m.store_account_active_on({ date: formatDate(s.updatedAt) })}</span>
          </span>
          <Button variant="ghost" size="sm" onclick={() => revoke(s)}>
            {s.current ? m.store_account_sign_out() : m.common_remove()}
          </Button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<section class="mt-10" aria-labelledby="priv-data">
  <h2 id="priv-data" class="text-lg font-semibold">{m.store_acct_your_data()}</h2>
  <ul class="mt-2 divide-y divide-border border-t border-border">
    <li class="flex flex-wrap items-center justify-between gap-3 py-4">
      <div class="min-w-0 flex-1">
        <p class="font-medium">{m.store_account_download()}</p>
        <p class="mt-0.5 text-sm leading-6 text-muted-foreground">{m.store_acct_download_body()}</p>
      </div>
      <Button variant="outline" class="rounded-full" disabled={exporting} onclick={download}>
        <Icon name="download" size={20} />
        {exporting ? m.common_loading() : m.store_acct_download_action()}
      </Button>
    </li>
    <li class="flex flex-wrap items-center justify-between gap-3 py-4">
      <div class="min-w-0 flex-1">
        <p class="font-medium">{m.store_acct_clear_device()}</p>
        <p class="mt-0.5 text-sm leading-6 text-muted-foreground">{m.store_acct_clear_device_body()}</p>
      </div>
      <Button variant="outline" class="rounded-full" onclick={() => (clearOpen = true)}>{m.store_acct_clear_action()}</Button>
    </li>
    {#if profile.state === 'error'}
      <li class="flex items-center justify-between gap-3 py-4 text-sm">
        <p class="text-muted-foreground">{m.store_account_failed()}</p>
        <Button variant="outline" size="sm" onclick={loadProfile}>{m.common_retry()}</Button>
      </li>
    {:else if profile.state === 'ready' && !deletionDate}
      <li class="flex flex-wrap items-center justify-between gap-3 py-4">
        <div class="min-w-0 flex-1">
          <p class="font-medium">{m.store_account_delete_mine()}</p>
          <p class="mt-0.5 text-sm leading-6 text-muted-foreground">{m.store_acct_delete_body()}</p>
        </div>
        <Button variant="outline" class="rounded-full text-destructive hover:text-destructive" onclick={() => (deleteOpen = true)}>
          {m.common_delete()}
        </Button>
      </li>
    {/if}
  </ul>
</section>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.store_account_delete_title()}
  description={m.store_account_delete_body()}
  confirmLabel={m.store_account_delete_mine()}
  cancelLabel={m.store_account_keep_account()}
  tone="destructive"
  onConfirm={deleteAccount}
/>

<ConfirmDialog
  bind:open={clearOpen}
  title={m.store_acct_clear_title()}
  description={m.store_acct_clear_device_body()}
  confirmLabel={m.store_acct_clear_action()}
  cancelLabel={m.common_cancel()}
  onConfirm={clearDevice}
/>
