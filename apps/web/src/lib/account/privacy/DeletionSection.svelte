<script lang="ts">
  import { accountDate } from '$lib/account/time.svelte';
  import {
    ApiError,
    DELETION_GRACE_DAYS,
    NO_DELETION_BLOCKERS,
    cancelAccountDeletion,
    deletionBlockersFrom,
    fetchBusinesses,
    fetchFranchiseOwnership,
    hasDeletionBlockers,
    parseDeletionBlockers,
    queryKeys,
    requestAccountDeletion,
    toPresentedError,
    type DeletionBlockers,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Dialog,
    ErrorState,
    Field,
    Icon,
    Input,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { rememberDeletion, type PendingDeletion } from '$lib/account/deletion.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * Account deletion (PRD 01 AUTH-FR-25..27). Blocked while the user owns a
   * business or founded an active franchise: those are listed with where to
   * transfer or delete them, from the client pre-check or the server's 409
   * `ACCOUNT_OWNS_BUSINESSES` (BE-12). Otherwise a typed `DELETE` confirm
   * requests deletion with a 30-day grace period, which can be cancelled
   * here. Never Better Auth `delete-user` (FE-11).
   */
  interface Props {
    userId: string;
    pending: PendingDeletion | null;
    onExport: () => void;
    exporting: boolean;
  }

  let { userId, pending, onExport, exporting }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const businesses = createQuery(() => ({
    queryKey: queryKeys.account.businesses(),
    queryFn: () => fetchBusinesses(client),
    staleTime: 0,
    // Read behind another query's state (`a || b`): notify on every change (UI-0).
    notifyOnChangeProps: 'all',
  }));
  const franchises = createQuery(() => ({
    queryKey: queryKeys.account.franchises(),
    queryFn: () => fetchFranchiseOwnership(client),
    // Read behind another query's state (`a || b`): notify on every change (UI-0).
    notifyOnChangeProps: 'all',
    staleTime: 0,
  }));

  /** Set when the server refused with the owned-business rule. */
  let serverBlockers = $state<DeletionBlockers | null>(null);
  const checkFailed = $derived(businesses.isError || franchises.isError);
  const checking = $derived(businesses.isPending || franchises.isPending);
  const blockers = $derived.by((): DeletionBlockers => {
    if (serverBlockers) return serverBlockers;
    if (!businesses.data || !franchises.data) return NO_DELETION_BLOCKERS;
    return deletionBlockersFrom(userId, businesses.data, franchises.data);
  });
  const blocked = $derived(hasDeletionBlockers(blockers));

  let open = $state(false);
  let typed = $state('');
  let typedError = $state<string | null>(null);
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let cancelling = $state(false);
  let keepRef = $state<HTMLElement | null>(null);

  function startDelete() {
    typed = '';
    typedError = null;
    failure = null;
    open = true;
  }

  async function confirmDelete(event: SubmitEvent) {
    event.preventDefault();
    if (typed.trim() !== 'DELETE') {
      typedError = m.account_delete_typed_error();
      return;
    }
    busy = true;
    failure = null;
    try {
      const status = await requestAccountDeletion(client);
      if (status.deletionRequestedAt && status.deletionScheduledFor) {
        rememberDeletion({
          requestedAt: status.deletionRequestedAt,
          scheduledFor: status.deletionScheduledFor,
        });
      }
      open = false;
      await invalidate('app:session');
    } catch (error) {
      const parsed =
        error instanceof ApiError && error.status === 409
          ? parseDeletionBlockers(error.details)
          : null;
      if (parsed && hasDeletionBlockers(parsed)) {
        serverBlockers = parsed;
        open = false;
      } else {
        failure = toPresentedError(error).message;
      }
    } finally {
      busy = false;
    }
  }

  async function cancelDeletion() {
    cancelling = true;
    try {
      await cancelAccountDeletion(client);
      rememberDeletion(null);
      toast.success(m.account_deletion_cancelled(), {
        description: m.account_deletion_cancelled_body(),
      });
      await invalidate('app:session');
    } catch (error) {
      toast.error(m.account_deletion_cancel_failed(), {
        description: toPresentedError(error).message,
      });
    } finally {
      cancelling = false;
    }
  }

  async function recheck() {
    serverBlockers = null;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.account.businesses() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.franchises() }),
    ]);
  }
</script>

{#snippet consequences()}
  <ul class="flex flex-col gap-2.5 text-sm leading-6 text-foreground">
    <li class="flex gap-3">
      <Icon name="date" size={16} class="mt-1 shrink-0 text-muted-foreground" />
      <span>{m.account_delete_grace({ days: String(DELETION_GRACE_DAYS) })}</span>
    </li>
    <li class="flex gap-3">
      <Icon name="x-circle" size={16} class="mt-1 shrink-0 text-muted-foreground" />
      <span>{m.account_delete_erased()}</span>
    </li>
    <li class="flex gap-3">
      <Icon name="history" size={16} class="mt-1 shrink-0 text-muted-foreground" />
      <span>{m.account_delete_log()}</span>
    </li>
  </ul>
{/snippet}

{#if pending}
  <Alert
    tone="warning"
    title={m.account_delete_scheduled_title({ date: accountDate(pending.scheduledFor) })}
  >
    {m.account_delete_scheduled_body()}
    {#snippet actions()}
      <Button size="sm" variant="outline" loading={cancelling} onclick={cancelDeletion}>
        {m.account_deletion_banner_cancel()}
      </Button>
    {/snippet}
  </Alert>
{:else}
  {@render consequences()}

  {#if checking}
    <div class="flex flex-col gap-2" aria-busy="true" aria-label={m.account_delete_checking()}>
      <Skeleton class="h-4 w-56" /><Skeleton class="h-11 w-40" />
    </div>
  {:else if checkFailed}
    <ErrorState
      level={3}
      title={m.account_delete_check_failed()}
      message={m.account_delete_check_failed_body()}
      onRetry={recheck}
      retrying={businesses.isFetching || franchises.isFetching}
    />
  {:else if blocked}
    <div class="flex flex-col gap-3" role="region" aria-labelledby="deletion-blockers">
      <div class="flex flex-col gap-1">
        <h3 id="deletion-blockers" class="text-sm font-medium text-foreground">
          {m.account_delete_blockers_title()}
        </h3>
        <p class="text-sm text-muted-foreground">
          {m.account_delete_blockers_body()}
        </p>
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#each blockers.businesses as b (b.id)}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <span
              class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              aria-hidden="true"><Icon name="store" size={16} /></span
            >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-foreground">{b.name}</span>
              <span class="block text-xs text-muted-foreground"
                >{m.account_delete_blocker_business()}</span
              >
            </span>
            <span class="flex w-full gap-2 pl-12 sm:w-auto sm:pl-0">
              {#if b.type}
                <Button href="{tenantBase(b.type, b.slug)}/team" variant="outline" size="sm"
                  >{m.account_delete_transfer()}</Button
                >
                <Button href="{tenantBase(b.type, b.slug)}/settings" variant="ghost" size="sm"
                  >{m.account_delete_business()}</Button
                >
              {:else}
                <Button href="/dashboard" variant="ghost" size="sm"
                  >{m.account_delete_open_businesses()}</Button
                >
              {/if}
            </span>
          </li>
        {/each}
        {#each blockers.franchises as f (f.id)}
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <span
              class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              aria-hidden="true"><Icon name="businesses" size={16} /></span
            >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-foreground">{f.name}</span>
              <span class="block text-xs text-muted-foreground"
                >{m.account_delete_blocker_franchise()}</span
              >
            </span>
            <Button href="/franchise/{encodeURIComponent(f.slug)}" variant="outline" size="sm"
              >{m.account_delete_open_franchise()}</Button
            >
          </li>
        {/each}
      </ul>
      <div class="flex flex-wrap items-center gap-3">
        <Button variant="destructive" disabled aria-describedby="deletion-blockers"
          >{m.account_delete_account()}</Button
        >
        <Button variant="ghost" size="sm" onclick={recheck}
          ><Icon name="refresh" size={16} /> {m.account_delete_check_again()}</Button
        >
      </div>
    </div>
  {:else}
    <div class="flex flex-wrap items-center gap-3">
      <Button variant="destructive" onclick={startDelete}
        >{m.account_delete_account_ellipsis()}</Button
      >
      <Button variant="ghost" loading={exporting} onclick={onExport}>
        <Icon name="download" size={16} />
        {m.account_delete_export_first()}
      </Button>
    </div>
  {/if}
{/if}

<Dialog.Root bind:open>
  <Dialog.Content
    onOpenAutoFocus={(event: Event) => {
      event.preventDefault();
      keepRef?.focus();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>{m.account_delete_dialog_title()}</Dialog.Title>
      <Dialog.Description>
        {m.account_delete_dialog_lead({ days: String(DELETION_GRACE_DAYS) })}
      </Dialog.Description>
    </Dialog.Header>
    {@render consequences()}
    <div class="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
      {m.account_delete_copy_first()}
      <Button variant="link" size="sm" class="h-auto px-1" loading={exporting} onclick={onExport}
        >{m.account_delete_copy_link()}</Button
      >
    </div>
    <form class="flex flex-col gap-5" novalidate onsubmit={confirmDelete}>
      <FormAlert message={failure} />
      <Field.Root required>
        <Field.Label>{m.account_delete_type_label()}</Field.Label>
        <Input
          name="confirm-delete"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          bind:value={typed}
          oninput={() => (typedError = null)}
        />
        <Field.Error message={typedError} />
      </Field.Root>
      <Dialog.Footer>
        <Button bind:ref={keepRef} variant="outline" onclick={() => (open = false)}
          >{m.account_delete_keep()}</Button
        >
        <Button type="submit" variant="destructive" loading={busy}>
          {busy ? m.account_delete_requesting() : m.account_delete_account()}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
