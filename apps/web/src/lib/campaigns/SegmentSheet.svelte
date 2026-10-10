<script lang="ts">
  import {
    campaignKeys,
    createSegment,
    fetchLoyaltyTiers,
    formatCount,
    invalidateCampaigns,
    previewSegment,
    toPresentedError,
    type PolicyClient,
    type SegmentPreview,
    type SegmentRules,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DropdownMenu,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    Select,
    Sheet,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { SEGMENT_RULE_LIMITS } from '@ocopus/domain';
  import type { CampaignsAccess, CampaignsPage } from './access';

  /**
   * The segment builder (customers-brief §5.6, Mailchimp): one block per
   * rule with its own typed control, "+ Add rule" offering only unused
   * fields, and a live server count with up to 20 customers as name and
   * masked email, never the address itself. Customers must match every rule.
   */
  interface Props {
    open: boolean;
    page: CampaignsPage;
    access: CampaignsAccess;
    client: PolicyClient;
    onClose: () => void;
  }
  let { open, page: p, access, client, onClose }: Props = $props();
  const queryClient = useQueryClient();

  type Field = 'minOrders' | 'minSpend' | 'lastVisitDays' | 'tags' | 'status' | 'tierId';
  const FIELDS: readonly { id: Field; label: string; loyalty?: boolean }[] = [
    { id: 'minOrders', label: 'Orders' },
    { id: 'minSpend', label: 'Spend' },
    { id: 'lastVisitDays', label: 'Last visit' },
    { id: 'tags', label: 'Tags' },
    { id: 'status', label: 'Status' },
    { id: 'tierId', label: 'Loyalty tier', loyalty: true },
  ];

  let name = $state('');
  let fields = $state<Field[]>([]);
  let minOrders = $state('5');
  let minSpend = $state('2000');
  let lastVisitDays = $state('30');
  let tags = $state('');
  let status = $state<'active' | 'inactive'>('active');
  let tierId = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect.pre(() => {
    if (open) {
      name = '';
      fields = [];
      touched = false;
      error = null;
    }
  });

  const tiersQ = createQuery(() => ({
    queryKey: ['biz', p.businessId, 'loyalty', 'tiers'] as const,
    queryFn: () => fetchLoyaltyTiers(client, p.businessId),
    enabled: open && access.loyalty && fields.includes('tierId'),
  }));

  const unused = $derived(
    FIELDS.filter((f) => !fields.includes(f.id) && (!f.loyalty || access.loyalty)),
  );
  const L = SEGMENT_RULE_LIMITS;
  const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : NaN);

  const errors = $derived.by(() => {
    const e: Partial<Record<Field | 'name', string>> = {};
    if (!name.trim()) e.name = 'Name the segment.';
    if (
      fields.includes('minOrders') &&
      !(int(minOrders) >= 0 && int(minOrders) <= L.minOrdersMax)
    ) {
      e.minOrders = 'A whole number, 0 or more.';
    }
    if (fields.includes('minSpend') && !(Number(minSpend) >= 0 && minSpend.trim() !== ''))
      e.minSpend = 'An amount, 0 or more.';
    if (
      fields.includes('lastVisitDays') &&
      !(int(lastVisitDays) >= L.lastVisitDaysMin && int(lastVisitDays) <= L.lastVisitDaysMax)
    ) {
      e.lastVisitDays = `Between ${L.lastVisitDaysMin} and ${formatCount(L.lastVisitDaysMax)} days.`;
    }
    if (fields.includes('tags') && tagList.length === 0) e.tags = 'Add at least one tag.';
    if (fields.includes('tierId') && !tierId) e.tierId = 'Pick a tier.';
    return e;
  });
  const tagList = $derived(
    [
      ...new Set(
        tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ].slice(0, L.tagsMax),
  );

  /** The rules the server will evaluate; invalid blocks are left out of the live count. */
  const rules = $derived.by<SegmentRules>(() => {
    const r: SegmentRules = {};
    const e = errors;
    if (fields.includes('minOrders') && !e.minOrders) r.minOrders = int(minOrders);
    if (fields.includes('minSpend') && !e.minSpend)
      r.minSpend = Math.round(Number(minSpend) * 100) / 100;
    if (fields.includes('lastVisitDays') && !e.lastVisitDays) r.lastVisitDays = int(lastVisitDays);
    if (fields.includes('tags') && !e.tags) r.tags = tagList;
    if (fields.includes('status')) r.status = status;
    if (fields.includes('tierId') && !e.tierId) r.tierId = tierId;
    return r;
  });

  // Debounced live count (400 ms), keyed by the rules.
  let debounced = $state('{}');
  $effect(() => {
    const key = JSON.stringify(rules);
    const t = setTimeout(() => (debounced = key), 400);
    return () => clearTimeout(t);
  });
  const previewQ = createQuery(() => ({
    queryKey: campaignKeys.segmentPreview(p.businessId, debounced),
    queryFn: () => previewSegment(client, p.businessId, JSON.parse(debounced) as SegmentRules),
    enabled: open,
    placeholderData: (prev: SegmentPreview | undefined) => prev,
  }));

  function add(f: Field) {
    fields = [...fields, f];
  }
  function remove(f: Field) {
    fields = fields.filter((x) => x !== f);
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    touched = true;
    if (busy || Object.keys(errors).length) return;
    busy = true;
    error = null;
    try {
      const s = await createSegment(client, p.businessId, { name: name.trim(), rules });
      await invalidateCampaigns(queryClient, p.businessId);
      toast.success(`${s.name} saved · ${formatCount(s.customerCount)} customers`);
      onClose();
    } catch (err) {
      error = toPresentedError(err).message;
    } finally {
      busy = false;
    }
  }
  const shown = $derived(touched ? errors : {});
  const label = (f: Field) => FIELDS.find((x) => x.id === f)?.label ?? f;
</script>

<Sheet.Root {open} onOpenChange={(o) => !o && onClose()}>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-md:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={save} novalidate>
      <div class="flex flex-col gap-1 border-b px-6 pt-6 pr-14 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight text-foreground"
          >New segment</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground"
          >Customers must match every rule.</Sheet.Description
        >
      </div>
      <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        {#if error}<Alert tone="destructive" title="Couldn’t save the segment">{error}</Alert>{/if}
        <Field.Root invalid={!!shown.name} required>
          <Field.Label>Name</Field.Label>
          <Input bind:value={name} maxlength={120} placeholder="Regulars" />
          {#if shown.name}<Field.Error>{shown.name}</Field.Error>{/if}
        </Field.Root>

        <div class="flex flex-col divide-y border-y">
          {#each fields as f (f)}
            <div class="flex items-start gap-3 py-4">
              <div class="flex min-w-0 flex-1 flex-col gap-2">
                {#if f === 'minOrders'}
                  <Field.Root invalid={!!shown.minOrders}>
                    <Field.Label>At least this many orders</Field.Label>
                    <Input bind:value={minOrders} inputmode="numeric" class="w-32" />
                    <Field.Description>Completed orders.</Field.Description>
                    {#if shown.minOrders}<Field.Error>{shown.minOrders}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'minSpend'}
                  <Field.Root invalid={!!shown.minSpend}>
                    <Field.Label>Spent at least</Field.Label>
                    <MoneyInput bind:value={minSpend} currency={p.currency} class="w-44" />
                    <Field.Description>Net of refunds.</Field.Description>
                    {#if shown.minSpend}<Field.Error>{shown.minSpend}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'lastVisitDays'}
                  <Field.Root invalid={!!shown.lastVisitDays}>
                    <Field.Label>Visited in the last (days)</Field.Label>
                    <Input bind:value={lastVisitDays} inputmode="numeric" class="w-32" />
                    {#if shown.lastVisitDays}<Field.Error>{shown.lastVisitDays}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'tags'}
                  <Field.Root invalid={!!shown.tags}>
                    <Field.Label>Has any of these tags</Field.Label>
                    <Input bind:value={tags} placeholder="Regular, VIP" />
                    <Field.Description>Separate tags with commas.</Field.Description>
                    {#if shown.tags}<Field.Error>{shown.tags}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'status'}
                  <Field.Root>
                    <Field.Label>Status</Field.Label>
                    <Select
                      bind:value={status}
                      options={[
                        { value: 'active', label: 'Active' },
                        { value: 'inactive', label: 'Inactive (counted, never emailed)' },
                      ]}
                      class="w-64"
                    />
                  </Field.Root>
                {:else if f === 'tierId'}
                  <Field.Root invalid={!!shown.tierId}>
                    <Field.Label>Loyalty tier</Field.Label>
                    <Select
                      bind:value={tierId}
                      placeholder="Pick a tier"
                      options={(tiersQ.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
                      class="w-56"
                    />
                    {#if shown.tierId}<Field.Error>{shown.tierId}</Field.Error>{/if}
                  </Field.Root>
                {/if}
              </div>
              <IconButton
                icon="close"
                label={`Remove the ${label(f).toLowerCase()} rule`}
                variant="ghost"
                onclick={() => remove(f)}
              />
            </div>
          {:else}
            <p class="py-4 text-sm text-muted-foreground">No rules: all active customers.</p>
          {/each}
        </div>
        {#if unused.length > 0}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button {...props} variant="outline" class="self-start"
                  ><Icon name="plus" size={16} />Add rule</Button
                >
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start">
              {#each unused as f (f.id)}
                <DropdownMenu.Item onSelect={() => add(f.id)}>{f.label}</DropdownMenu.Item>
              {/each}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}

        <section class="flex flex-col gap-3" aria-labelledby="pv-h" aria-live="polite">
          <div class="flex items-baseline justify-between gap-3">
            <h3 id="pv-h" class="text-sm font-medium text-foreground">Matches</h3>
            {#if previewQ.data}
              <span class="text-sm text-muted-foreground tabular-nums" data-testid="segment-count">
                <span class="font-semibold text-foreground">{formatCount(previewQ.data.count)}</span
                >
                customers ·
                {formatCount(previewQ.data.emailReachable)} can be emailed
              </span>
            {:else}
              <Skeleton class="h-4 w-40" />
            {/if}
          </div>
          {#if previewQ.isError}
            <p class="text-sm text-destructive">{toPresentedError(previewQ.error).message}</p>
          {:else if previewQ.data}
            {#if previewQ.data.customers.length === 0}
              <p class="text-sm text-muted-foreground">Nobody matches these rules yet.</p>
            {:else}
              <ul class="divide-y border-y text-sm" aria-label="Some matching customers">
                {#each previewQ.data.customers as c (c.id)}
                  <li class="flex items-center justify-between gap-3 py-2">
                    <span class="truncate text-foreground">{c.name}</span>
                    <span class="shrink-0 text-xs text-muted-foreground tabular-nums"
                      >{c.emailMasked || c.phoneMasked || '—'}</span
                    >
                  </li>
                {/each}
              </ul>
              {#if previewQ.data.count > previewQ.data.customers.length}
                <p class="text-xs text-muted-foreground">
                  Showing {previewQ.data.customers.length} of {formatCount(previewQ.data.count)}.
                </p>
              {/if}
            {/if}
          {:else}
            <div class="flex flex-col gap-2">
              <Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-5/6" />
            </div>
          {/if}
        </section>
      </div>
      <div class="flex justify-end gap-2 border-t px-6 py-4">
        <Button variant="ghost" type="button" onclick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || !access.createSegment}
          >{busy ? 'Saving…' : 'Save segment'}</Button
        >
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
