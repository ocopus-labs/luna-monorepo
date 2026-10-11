<script lang="ts">
  import {
    ApiError,
    fetchLoyaltyTiers,
    formatCount,
    formatPoints,
    invalidateLoyalty,
    loyaltyKeys,
    saveLoyaltyTiers,
    toPresentedError,
    toSectionState,
    type LoyaltyTier,
    type LoyaltyTierInput,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Field, Icon, IconButton, Input, Skeleton, toast } from '@ocopus/ui';
  import { beforeNavigate } from '$app/navigation';
  import { loyaltyPage } from '$lib/loyalty/access';
  import { multiplierLabel } from '$lib/loyalty/format';
  import LoyaltyHeader from '$lib/loyalty/LoyaltyHeader.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Loyalty tiers (customers-brief §5.4, D7, cu12): one table, edited in
   * place and saved as a whole (the server replaces the table). Tiers go up
   * with lifetime points and never go down; the multiplier scales what each
   * order earns. Members per tier are the server's count. STAFF and the
   * accountant read it.
   */
  let { data }: PageProps = $props();
  const p = $derived(loyaltyPage(data));
  const access = $derived(data.loyalty);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const tiers = createQuery(() => ({
    queryKey: loyaltyKeys.tiers(p?.businessId ?? ''),
    queryFn: () => fetchLoyaltyTiers(client, p!.businessId),
    enabled: !!p && !!access?.tiers,
  }));
  const section = $derived(toSectionState(tiers, { isEmpty: () => false }));
  const editable = $derived(!!access?.editTiers);

  interface Row {
    key: string;
    id?: string;
    name: string;
    minPoints: string;
    multiplier: string;
    perks: string;
  }
  const ORDER_MSG = 'The first tier starts at 0 points and each next tier needs more.';

  const toRows = (list: readonly LoyaltyTier[]): Row[] =>
    list.map((t) => ({
      key: t.id,
      id: t.id,
      name: t.name,
      minPoints: String(t.minPoints),
      multiplier: t.multiplier.toFixed(2),
      perks: t.perks.join(', '),
    }));

  let rows = $state<Row[]>([]);
  let seededAt = 0;
  let touched = $state(false);
  let saving = $state(false);
  let orderError = $state<string | null>(null);
  let error = $state<string | null>(null);

  // What the draft was seeded from; the draft is dirty once it differs.
  let baseline = $state('[]');
  const dirty = $derived(editable && JSON.stringify(rows) !== baseline);
  const members = $derived(new Map((tiers.data ?? []).map((t) => [t.id, t.members])));

  // Seed the draft from the server, and again after a save or a refetch
  // when nothing is being edited.
  $effect(() => {
    const at = tiers.dataUpdatedAt;
    if (tiers.data && at !== seededAt && !dirty) {
      seededAt = at;
      seed(tiers.data);
    }
  });

  function seed(list: readonly LoyaltyTier[]) {
    rows = toRows(list);
    baseline = JSON.stringify(rows);
  }

  const INT = /^\d+$/;
  const DEC2 = /^\d+(\.\d{1,2})?$/;
  function rowErrors(r: Row): Record<string, string> {
    const e: Record<string, string> = {};
    if (!r.name.trim()) e.name = 'Name the tier.';
    else if (r.name.trim().length > 40) e.name = 'Up to 40 characters.';
    if (!INT.test(r.minPoints.trim())) e.minPoints = 'A whole number of points.';
    const m = r.multiplier.trim();
    if (!DEC2.test(m) || Number(m) < 1 || Number(m) > 10) e.multiplier = 'From 1.00 to 10.00.';
    const perks = splitPerks(r.perks);
    if (perks.length > 10) e.perks = 'Up to 10 perks.';
    else if (perks.some((x) => x.length > 120)) e.perks = 'Each perk up to 120 characters.';
    return e;
  }
  const errors = $derived(rows.map((r) => (touched ? rowErrors(r) : {})));
  const duplicateName = $derived.by(() => {
    const names = rows.map((r) => r.name.trim().toLowerCase()).filter(Boolean);
    return names.some((n, i) => names.indexOf(n) !== i);
  });

  function splitPerks(text: string): string[] {
    return text
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function ordered(list: Row[]): boolean {
    const mins = list.map((r) => Number(r.minPoints.trim()));
    const sorted = [...mins].sort((a, b) => a - b);
    return sorted[0] === 0 && sorted.every((v, i) => i === 0 || v > sorted[i - 1]!);
  }

  let newKey = 0;
  function addRow() {
    rows = [
      ...rows,
      { key: `new-${++newKey}`, name: '', minPoints: '', multiplier: '1.00', perks: '' },
    ];
  }
  function removeRow(key: string) {
    rows = rows.filter((r) => r.key !== key);
  }
  function useStarter() {
    rows = [
      { key: `new-${++newKey}`, name: 'Silver', minPoints: '0', multiplier: '1.00', perks: '' },
      { key: `new-${++newKey}`, name: 'Gold', minPoints: '2000', multiplier: '1.25', perks: '' },
      {
        key: `new-${++newKey}`,
        name: 'Platinum',
        minPoints: '5000',
        multiplier: '1.50',
        perks: '',
      },
    ];
  }
  function discard() {
    touched = false;
    orderError = null;
    error = null;
    seed(tiers.data ?? []);
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    orderError = null;
    error = null;
    if (saving || rows.some((r) => Object.keys(rowErrors(r)).length) || duplicateName) return;
    if (rows.length && !ordered(rows)) {
      orderError = ORDER_MSG;
      return;
    }
    saving = true;
    try {
      const body: LoyaltyTierInput[] = rows.map((r) => ({
        ...(r.id ? { id: r.id } : {}),
        name: r.name.trim(),
        minPoints: Number(r.minPoints.trim()),
        multiplier: Number(r.multiplier.trim()),
        perks: splitPerks(r.perks),
      }));
      const saved = await saveLoyaltyTiers(client, p!.businessId, body);
      queryClient.setQueryData(loyaltyKeys.tiers(p!.businessId), saved);
      seed(saved);
      touched = false;
      await invalidateLoyalty(queryClient, p!.businessId);
      toast.success('Tiers saved');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LOYALTY_TIER_ORDER') orderError = ORDER_MSG;
      else error = toPresentedError(e).message;
    } finally {
      saving = false;
    }
  }

  beforeNavigate((nav) => {
    if (dirty && !saving && nav.type !== 'leave' && !confirm('Leave without saving the tiers?'))
      nav.cancel();
  });
</script>

<svelte:head><title>Tiers · Loyalty{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if access.planLocked}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader page={p} {access} current="tiers" lead="Points, tiers and promotions." />
    <PlanLockedNotice
      feature="loyalty"
      tenant={p.tenant}
      owner={access.canEnableFeature}
      body="Reward repeat customers with points, tiers and promotions."
    />
  </div>
{:else if !access.featureOn || !access.tiers}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader
      page={p}
      {access}
      current="tiers"
      lead="Tiers reward the members who come back most."
    />
    <StateNotice
      icon={!access.featureOn ? 'lock' : 'forbidden'}
      title={!access.featureOn ? 'Loyalty is turned off' : 'You can’t see the tiers'}
      body={!access.featureOn
        ? 'Turn on Loyalty in Settings → Features to reward repeat customers with points.'
        : 'Your role in this business doesn’t include loyalty. Ask an owner if you need access.'}
      href={!access.featureOn && access.canEnableFeature ? `${p.tenant}/settings/features` : null}
      action="Open Features"
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <LoyaltyHeader
      page={p}
      {access}
      current="tiers"
      lead="Tiers go up with lifetime points and never go down."
    />

    <SectionView
      state={section}
      noun="the tiers"
      featureLabel="Loyalty"
      onRetry={() => tiers.refetch()}
      retrying={tiers.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2] as i (i)}
            <div class="flex items-center gap-6 py-3.5">
              <Skeleton class="h-4 w-28" /><Skeleton class="h-4 w-20" /><Skeleton
                class="h-4 w-14"
              /><Skeleton class="h-4 flex-1" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(list)}
        {#if !editable}
          <!-- read-only: STAFF, the accountant, or the plan grace period -->
          {#if list.length}
            <table class="w-full border-collapse text-[0.875rem]">
              <caption class="sr-only">Loyalty tiers</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">Name</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">From (lifetime)</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Multiplier</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-sm:hidden">Perks</th>
                  <th scope="col" class="py-2 text-right font-medium">Members</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each list as t (t.id)}
                  <tr>
                    <td class="py-3 pr-3 font-medium text-foreground">
                      {t.name}
                      {#if t.perks.length}<span
                          class="block text-xs font-normal text-muted-foreground sm:hidden"
                          >{t.perks.join(' · ')}</span
                        >{/if}
                    </td>
                    <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                      >{formatPoints(t.minPoints)}</td
                    >
                    <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                      >{multiplierLabel(t.multiplier)}</td
                    >
                    <td class="py-3 pr-3 text-muted-foreground max-sm:hidden"
                      >{t.perks.join(' · ') || '—'}</td
                    >
                    <td class="py-3 text-right text-foreground tabular-nums"
                      >{formatCount(t.members)}</td
                    >
                  </tr>
                {/each}
              </tbody>
            </table>
          {:else}
            <p class="text-sm text-muted-foreground">No tiers yet. A manager can set them up.</p>
          {/if}
          {#if access.graceReadOnly}
            <p class="text-sm text-muted-foreground">
              Read-only during the plan grace period. Tiers keep working.
            </p>
          {/if}
        {:else}
          <form class="flex flex-col gap-4" onsubmit={save} novalidate>
            {#if orderError}<Alert tone="destructive">{orderError}</Alert>{/if}
            {#if touched && duplicateName}
              <Alert tone="destructive">Each tier needs its own name.</Alert>
            {/if}

            <div
              class="hidden gap-4 border-b pb-2 text-[0.75rem] font-medium text-muted-foreground md:grid md:grid-cols-[minmax(8rem,1fr)_9rem_7rem_minmax(10rem,1.5fr)_5rem_2.75rem]"
              aria-hidden="true"
            >
              <span>Name</span><span>From (lifetime points)</span><span>Multiplier</span><span
                >Perks</span
              ><span class="text-right">Members</span><span></span>
            </div>

            {#if rows.length}
              <ul class="divide-y border-b md:-mt-4" aria-label="Tiers">
                {#each rows as r, i (r.key)}
                  {@const e = errors[i] ?? {}}
                  <li
                    class="grid grid-cols-2 items-start gap-x-4 gap-y-3 py-4 md:grid-cols-[minmax(8rem,1fr)_9rem_7rem_minmax(10rem,1.5fr)_5rem_2.75rem] md:py-3"
                  >
                    <Field.Root invalid={!!e.name} required class="max-md:col-span-2">
                      <Field.Label class="md:sr-only">Name</Field.Label>
                      <Input bind:value={r.name} maxlength={40} placeholder="Gold" />
                      <Field.Error message={e.name} />
                    </Field.Root>
                    <Field.Root invalid={!!e.minPoints} required>
                      <Field.Label class="md:sr-only">From (lifetime points)</Field.Label>
                      <Input
                        bind:value={r.minPoints}
                        inputmode="numeric"
                        placeholder={i === 0 ? '0' : '2000'}
                        class="tabular-nums"
                      />
                      <Field.Error message={e.minPoints} />
                    </Field.Root>
                    <Field.Root invalid={!!e.multiplier} required>
                      <Field.Label class="md:sr-only">Multiplier (×)</Field.Label>
                      <Input
                        bind:value={r.multiplier}
                        inputmode="decimal"
                        placeholder="1.00"
                        class="tabular-nums"
                      />
                      <Field.Error message={e.multiplier} />
                    </Field.Root>
                    <Field.Root invalid={!!e.perks} class="max-md:col-span-2">
                      <Field.Label class="md:sr-only">Perks</Field.Label>
                      <Input bind:value={r.perks} placeholder={r.id ? 'Optional' : 'Free dessert, priority seating'} />
                      <Field.Error message={e.perks} />
                    </Field.Root>
                    <p
                      class="flex min-h-11 items-center text-sm text-muted-foreground tabular-nums md:justify-end"
                    >
                      <span class="md:sr-only">Members:&nbsp;</span>{r.id && members.has(r.id)
                        ? formatCount(members.get(r.id)!)
                        : '—'}
                    </p>
                    <div class="flex justify-end">
                      <IconButton
                        icon="trash"
                        variant="ghost"
                        label="Remove {r.name.trim() || 'this tier'}"
                        onclick={() => removeRow(r.key)}
                      />
                    </div>
                  </li>
                {/each}
              </ul>
            {:else}
              <div class="flex flex-col items-start gap-3 py-2">
                <p class="text-sm text-muted-foreground">
                  No tiers yet. Every member earns at the base rate until you add some.
                </p>
                <Button variant="outline" onclick={useStarter}
                  >Start with Silver, Gold and Platinum</Button
                >
              </div>
            {/if}

            <div class="flex flex-col gap-1">
              <Button variant="ghost" class="-ml-3 self-start px-3" onclick={addRow}
                ><Icon name="plus" size={16} />Add tier</Button
              >
              <p class="text-sm text-muted-foreground">
                The first tier starts at 0. A multiplier of ×1.00 earns the base rate; ×1.50 earns
                half as much again. Removing a tier moves its members to the highest tier they still
                qualify for.
              </p>
            </div>

            {#if error}<Alert tone="destructive">{error}</Alert>{/if}

            {#if dirty || saving}
              <div
                class="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t bg-background px-1 py-3 max-sm:bottom-16"
              >
                <span class="mr-auto text-sm text-muted-foreground">Unsaved changes</span>
                <Button variant="outline" onclick={discard} disabled={saving}>Discard</Button>
                <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save tiers'}</Button>
              </div>
            {/if}
          </form>
        {/if}
      {/snippet}
    </SectionView>
  </div>
{/if}
