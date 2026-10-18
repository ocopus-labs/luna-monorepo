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
  }));
  const franchises = createQuery(() => ({
    queryKey: queryKeys.account.franchises(),
    queryFn: () => fetchFranchiseOwnership(client),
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
      typedError = 'Type DELETE in capital letters to confirm.';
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
      toast.success('Deletion cancelled', { description: 'Your account stays as it is.' });
      await invalidate('app:session');
    } catch (error) {
      toast.error('Couldn’t cancel the deletion', { description: toPresentedError(error).message });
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
      <span
        >For {DELETION_GRACE_DAYS}&nbsp;days nothing changes. You can still sign in, and cancel from
        this page.</span
      >
    </li>
    <li class="flex gap-3">
      <Icon name="x-circle" size={16} class="mt-1 shrink-0 text-muted-foreground" />
      <span
        >Then your name, email and photo are erased, every device is signed out, and you can’t sign
        in again.</span
      >
    </li>
    <li class="flex gap-3">
      <Icon name="history" size={16} class="mt-1 shrink-0 text-muted-foreground" />
      <span>What you did in a business stays in its activity log, without your name or email.</span>
    </li>
  </ul>
{/snippet}

{#if pending}
  <Alert tone="warning" title="Deletion scheduled for {accountDate(pending.scheduledFor)}">
    Your account will be erased on that date. Until then everything works as usual.
    {#snippet actions()}
      <Button size="sm" variant="outline" loading={cancelling} onclick={cancelDeletion}>
        Cancel deletion
      </Button>
    {/snippet}
  </Alert>
{:else}
  {@render consequences()}

  {#if checking}
    <div class="flex flex-col gap-2" aria-busy="true" aria-label="Checking your businesses">
      <Skeleton class="h-4 w-56" /><Skeleton class="h-11 w-40" />
    </div>
  {:else if checkFailed}
    <ErrorState
      level={3}
      title="Couldn’t check your businesses"
      message="We need to see what you own before you can delete your account. Try again."
      onRetry={recheck}
      retrying={businesses.isFetching || franchises.isFetching}
    />
  {:else if blocked}
    <div class="flex flex-col gap-3" role="region" aria-labelledby="deletion-blockers">
      <div class="flex flex-col gap-1">
        <h3 id="deletion-blockers" class="text-sm font-medium text-foreground">
          Transfer or delete these first
        </h3>
        <p class="text-sm text-muted-foreground">
          You own them. Make someone else the owner from the business’s Team page, or delete the
          business. Then come back here.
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
              <span class="block text-xs text-muted-foreground">Business · you’re the owner</span>
            </span>
            <span class="flex w-full gap-2 pl-12 sm:w-auto sm:pl-0">
              {#if b.type}
                <Button href="{tenantBase(b.type, b.slug)}/team" variant="outline" size="sm"
                  >Transfer ownership</Button
                >
                <Button href="{tenantBase(b.type, b.slug)}/settings" variant="ghost" size="sm"
                  >Delete business</Button
                >
              {:else}
                <Button href="/dashboard" variant="ghost" size="sm">Open businesses</Button>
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
              <span class="block text-xs text-muted-foreground">Franchise · you founded it</span>
            </span>
            <Button href="/franchise/{encodeURIComponent(f.slug)}" variant="outline" size="sm"
              >Open franchise console</Button
            >
          </li>
        {/each}
      </ul>
      <div class="flex flex-wrap items-center gap-3">
        <Button variant="destructive" disabled aria-describedby="deletion-blockers"
          >Delete account</Button
        >
        <Button variant="ghost" size="sm" onclick={recheck}
          ><Icon name="refresh" size={16} /> Check again</Button
        >
      </div>
    </div>
  {:else}
    <div class="flex flex-wrap items-center gap-3">
      <Button variant="destructive" onclick={startDelete}>Delete account…</Button>
      <Button variant="ghost" loading={exporting} onclick={onExport}>
        <Icon name="download" size={16} /> Email me my data first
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
      <Dialog.Title>Delete your account?</Dialog.Title>
      <Dialog.Description>
        You have {DELETION_GRACE_DAYS} days to change your mind.
      </Dialog.Description>
    </Dialog.Header>
    {@render consequences()}
    <div class="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
      Want a copy first?
      <Button variant="link" size="sm" class="h-auto px-1" loading={exporting} onclick={onExport}
        >Email me a copy of your data</Button
      >
    </div>
    <form class="flex flex-col gap-5" novalidate onsubmit={confirmDelete}>
      <FormAlert message={failure} />
      <Field.Root required>
        <Field.Label>Type DELETE to confirm</Field.Label>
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
          >Keep my account</Button
        >
        <Button type="submit" variant="destructive" loading={busy}>
          {busy ? 'Requesting…' : 'Delete account'}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
