<script lang="ts">
  import { onMount } from 'svelte';
  import { Alert, Button, Skeleton, cn } from '@ocopus/ui';
  import {
    cancelCustomerDeletion,
    fetchCustomerProfile,
    formatDate,
    type CustomerProfile,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { customer, storeClient } from '../customer.svelte';
  import { initialOf } from '../order-words';

  /**
   * Who is signed in (CX3): initial, name, email, the phone's last four
   * digits (never the number, ONL-FR-52), and the 30-day deletion notice with
   * its undo. Loads and fails on its own.
   */
  let { class: className, compact = false }: { class?: string; compact?: boolean } = $props();

  type Load = { state: 'loading' } | { state: 'ready'; value: CustomerProfile } | { state: 'error' };
  let profile = $state<Load>({ state: 'loading' });
  let note = $state<string | null>(null);

  async function load() {
    profile = { state: 'loading' };
    try {
      profile = { state: 'ready', value: await fetchCustomerProfile(storeClient()) };
    } catch {
      profile = { state: 'error' };
    }
  }

  onMount(() => void load());

  const deletionDate = $derived(
    profile.state === 'ready' && profile.value.deletionRequestedAt
      ? formatDate(Date.parse(profile.value.deletionRequestedAt) + 30 * 86_400_000)
      : null,
  );

  async function undoDeletion() {
    note = null;
    try {
      await cancelCustomerDeletion(storeClient());
      await load();
    } catch {
      note = m.store_account_action_failed();
    }
  }

  const fallbackName = $derived(customer.user?.name || customer.user?.email || '');
</script>

<section class={cn('flex flex-col gap-5', className)} aria-label={m.store_account_profile()}>
  {#if deletionDate}
    <Alert tone="warning" title={m.store_account_deletion_on({ date: deletionDate })}>
      {m.store_account_deletion_body()}
      {#snippet actions()}<Button size="sm" onclick={undoDeletion}>{m.store_account_cancel_deletion()}</Button>{/snippet}
    </Alert>
  {/if}
  {#if note}<Alert tone="destructive" role="alert">{note}</Alert>{/if}

  <div class="flex items-center gap-4">
    <span
      class={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-foreground',
        compact ? 'size-12 text-lg' : 'size-16 text-2xl',
      )}
      aria-hidden="true">{initialOf(profile.state === 'ready' ? profile.value.name || fallbackName : fallbackName)}</span
    >
    <div class="min-w-0 flex-1">
      {#if profile.state === 'loading'}
        <div class="flex flex-col gap-2" aria-busy="true"><Skeleton class="h-5 w-40" /><Skeleton class="h-4 w-56" /></div>
      {:else if profile.state === 'error'}
        <p class="font-medium">{fallbackName}</p>
        <p class="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {m.store_account_failed()}
          <Button variant="link" size="sm" class="h-auto px-0" onclick={load}>{m.common_retry()}</Button>
        </p>
      {:else}
        <p class="truncate text-lg font-semibold" data-testid="account-name">{profile.value.name || '—'}</p>
        <p class="truncate text-sm text-muted-foreground">
          {profile.value.email ?? ''}{#if profile.value.email && profile.value.phoneLast4}<span aria-hidden="true"> · </span>{/if}{#if profile.value.phoneLast4}<span class="tabular-nums">{m.store_acct_phone_masked({ last4: profile.value.phoneLast4 })}</span>{/if}
        </p>
      {/if}
    </div>
  </div>
</section>
