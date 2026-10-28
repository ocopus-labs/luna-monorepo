<script lang="ts">
  import {
    createJoinCode,
    fetchJoinCodes,
    formatDate,
    formatDateTime,
    hqAdminKeys,
    revokeJoinCode,
    toSectionState,
    type JoinCodeRow,
    type JoinCodeCreated,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    CopyButton,
    DataTable,
    Dialog,
    Field,
    Icon,
    PageEmpty,
    RadioGroup,
    Section,
    TableSkeleton,
    actionsColumn,
    createDataTable,
    textColumn,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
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

  const columns = $derived<ColumnDef<JoinCodeRow>[]>([
    textColumn<JoinCodeRow>({
      id: 'code',
      header: m.hq_codes_col_code(),
      primary: true,
      value: (c) =>
        c.acceptedBusinessName
          ? m.hq_codes_used_by({ name: c.acceptedBusinessName })
          : m.hq_codes_asks({ access: hqAccessLabel(c.hqAccess) }),
      sub: (c) =>
        c.status === 'pending'
          ? m.hq_codes_expires({ date: formatDate(c.expiresAt) })
          : m.hq_codes_created({ date: formatDate(c.createdAt) }),
    }),
    textColumn<JoinCodeRow>({
      id: 'status',
      header: m.hq_codes_col_status(),
      value: (c) => inviteStatusLabel(c.status),
    }),
    actionsColumn<JoinCodeRow>({
      label: (c) => c.acceptedBusinessName ?? m.hq_codes_col_code(),
      actions: (c) =>
        owner && c.status === 'pending' && revoking === null
          ? [
              {
                label: m.hq_codes_revoke(),
                icon: 'close',
                variant: 'destructive',
                onSelect: () => void revoke(c.id),
              },
            ]
          : [],
    }),
  ]);
  const model = createDataTable<JoinCodeRow>({
    get data() {
      return codes.data ?? [];
    },
    get columns() {
      return columns;
    },
    getRowId: (c) => c.id,
  });

  function openDialog() {
    created = null;
    failure = null;
    hqAccess = 'console';
    open = true;
  }
</script>

<Section
  title={m.hq_codes_title()}
  description={m.hq_codes_lead()}
  count={codes.data?.length ?? null}
>
  {#snippet actions()}
    <Button variant="outline" onclick={openDialog} data-testid="hq-new-code"
      ><Icon name="invite" /> {m.hq_codes_new()}</Button
    >
  {/snippet}
  {#if failure && !open}
    <Alert
      tone={failure.plan ? 'info' : 'destructive'}
      title={failure.plan ? m.hq_plan_notice_title() : undefined}>{failure.message}</Alert
    >
  {/if}

  <SectionView
    state={section}
    noun={m.hq_noun_codes()}
    level={3}
    onRetry={() => codes.refetch()}
    retrying={codes.isFetching}
  >
    {#snippet loading()}<TableSkeleton
        columns={[{ label: m.hq_codes_col_code() }, { label: m.hq_codes_col_status() }, {}]}
        rows={2}
      />{/snippet}
    {#snippet empty()}
      <PageEmpty
        kind="first-run"
        level={3}
        icon="invite"
        title={m.hq_codes_empty()}
        description={m.hq_codes_first_run()}
      />
    {/snippet}
    {#snippet data()}
      <div data-testid="hq-join-codes">
        <DataTable {model} label={m.hq_codes_title()} stickyFirstColumn />
      </div>
    {/snippet}
  </SectionView>
</Section>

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
          <Alert
            tone={failure.plan ? 'info' : 'destructive'}
            title={failure.plan ? m.hq_plan_notice_title() : undefined}>{failure.message}</Alert
          >
        {/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
          <Button type="submit" loading={busy}>{m.hq_codes_create()}</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
