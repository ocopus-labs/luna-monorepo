<script lang="ts">
  import {
    createJoinCode,
    fetchJoinCodes,
    formatDate,
    formatDateTime,
    hqAdminKeys,
    revokeJoinCode,
    toSectionState,
    type JoinCodeCreated,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Badge,
    Button,
    CopyButton,
    Dialog,
    EmptyState,
    Field,
    Icon,
    RadioGroup,
    toast,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import HqPlanNotice from './HqPlanNotice.svelte';
  import HqRowsSkeleton from './HqRowsSkeleton.svelte';
  import { hqAccessLabel, hqAccessOptions, hqWriteFailure, inviteStatusLabel } from './admin';
  import type { HqWriteFailure } from './admin';

  /**
   * Join codes (RX-35 API, RX-42 screen; franchise-plan §2.2 step 3): an
   * owner invites another business's owner to join as a franchisee. The code
   * is shown once (only its hash is kept); the outlet's owner enters it in
   * their own Settings › Brand, sees what HQ will see and picks HQ's access.
   * Codes are single use and last 7 days.
   */
  interface Props {
    brandId: string;
    owner: boolean;
    onChanged: () => void | Promise<void>;
  }
  let { brandId, owner, onChanged }: Props = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const uid = $props.id();

  const codes = createQuery(() => ({
    queryKey: hqAdminKeys.joinCodes(brandId),
    queryFn: () => fetchJoinCodes(client, brandId),
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(codes, { isEmpty: (d) => d.length === 0 }));

  let open = $state(false);
  let hqAccess = $state<'console' | 'manager'>('console');
  let created = $state<JoinCodeCreated | null>(null);
  let busy = $state(false);
  let revoking = $state<string | null>(null);
  let failure = $state<HqWriteFailure | null>(null);

  async function refetch() {
    await queryClient.invalidateQueries({ queryKey: hqAdminKeys.joinCodes(brandId) });
  }

  async function create() {
    busy = true;
    failure = null;
    try {
      created = await createJoinCode(client, brandId, hqAccess);
      await refetch();
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      busy = false;
    }
  }

  async function revoke(id: string) {
    revoking = id;
    failure = null;
    try {
      await revokeJoinCode(client, brandId, id);
      toast.success(m.hq_codes_revoked());
      await refetch();
      await onChanged();
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      revoking = null;
    }
  }

  function openDialog() {
    created = null;
    failure = null;
    hqAccess = 'console';
    open = true;
  }
</script>

<section class="flex flex-col gap-4 border-t pt-8" aria-labelledby="{uid}-title">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex max-w-prose flex-col gap-1">
      <h2 id="{uid}-title" class="text-base font-semibold text-foreground">
        {m.hq_codes_title()}
      </h2>
      <p class="text-sm leading-6 text-muted-foreground">{m.hq_codes_lead()}</p>
    </div>
    <Button variant="outline" onclick={openDialog} data-testid="hq-new-code"
      ><Icon name="invite" /> {m.hq_codes_new()}</Button
    >
  </div>

  {#if failure && !open}
    {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
        >{failure.message}</Alert
      >{/if}
  {/if}

  <SectionView
    state={section}
    noun={m.hq_noun_codes()}
    level={3}
    onRetry={() => codes.refetch()}
    retrying={codes.isFetching}
  >
    {#snippet loading()}<HqRowsSkeleton rows={2} plain />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" level={3} title={m.hq_codes_empty()} />
    {/snippet}
    {#snippet data(list)}
      <ul class="flex flex-col divide-y border-y" data-testid="hq-join-codes">
        {#each list as c (c.id)}
          <li class="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="text-sm text-foreground">
                {c.acceptedBusinessName
                  ? m.hq_codes_used_by({ name: c.acceptedBusinessName })
                  : m.hq_codes_row({ access: hqAccessLabel(c.hqAccess) })}
              </span>
              <span class="text-xs text-muted-foreground">
                {c.status === 'pending'
                  ? m.hq_codes_expires({ date: formatDate(c.expiresAt) })
                  : m.hq_codes_created({ date: formatDate(c.createdAt) })}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <Badge
                tone={c.status === 'pending'
                  ? 'primary'
                  : c.status === 'accepted'
                    ? 'success'
                    : 'neutral'}>{inviteStatusLabel(c.status)}</Badge
              >
              {#if c.status === 'pending'}
                <Button
                  size="sm"
                  variant="ghost"
                  loading={revoking === c.id}
                  disabled={revoking !== null}
                  onclick={() => revoke(c.id)}>{m.hq_codes_revoke()}</Button
                >
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/snippet}
  </SectionView>
</section>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{created ? m.hq_codes_shown_title() : m.hq_codes_new()}</Dialog.Title>
      <Dialog.Description>
        {created ? m.hq_codes_shown_body() : m.hq_codes_dialog_lead()}
      </Dialog.Description>
    </Dialog.Header>

    {#if created}
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-3">
          <span
            class="font-mono text-2xl font-semibold tracking-wider text-foreground"
            data-private
            data-testid="hq-join-code">{created.code}</span
          >
          <CopyButton value={created.code} aria-label={m.common_copy()} />
        </div>
        <p class="text-sm text-muted-foreground">
          {m.hq_codes_expires({ date: formatDateTime(created.expiresAt) })}
        </p>
      </div>
      <Dialog.Footer>
        <Button onclick={() => (open = false)}>{m.common_done()}</Button>
      </Dialog.Footer>
    {:else}
      <form
        class="flex flex-col gap-5"
        onsubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field.Root>
          <Field.Label>{m.hq_codes_access_label()}</Field.Label>
          <RadioGroup
            aria-label={m.hq_codes_access_label()}
            options={hqAccessOptions()}
            value={hqAccess}
            onValueChange={(v) => (hqAccess = v === 'manager' ? 'manager' : 'console')}
          />
          <Field.Description>{m.hq_codes_access_hint()}</Field.Description>
        </Field.Root>
        {#if failure}
          {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
              >{failure.message}</Alert
            >{/if}
        {/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
          <Button type="submit" loading={busy}>{m.hq_codes_create()}</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
