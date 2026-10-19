<script lang="ts">
  import {
    campaignKeys,
    createSegment,
    fetchLoyaltyTiers,
    formatCount,
    invalidateCampaigns,
    loyaltyKeys,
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
  import { SEGMENT_RULE_LIMITS } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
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
  const FIELDS: readonly { id: Field; label: () => string; loyalty?: boolean }[] = [
    { id: 'minOrders', label: m.campaigns_seg_rule_orders },
    { id: 'minSpend', label: m.campaigns_seg_rule_spend },
    { id: 'lastVisitDays', label: m.campaigns_seg_rule_last_visit },
    { id: 'tags', label: m.campaigns_seg_rule_tags },
    { id: 'status', label: m.campaigns_seg_rule_status },
    { id: 'tierId', label: m.campaigns_seg_rule_tier, loyalty: true },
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
    queryKey: loyaltyKeys.tiers(p.businessId),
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
    if (!name.trim()) e.name = m.campaigns_seg_err_name();
    if (
      fields.includes('minOrders') &&
      !(int(minOrders) >= 0 && int(minOrders) <= L.minOrdersMax)
    ) {
      e.minOrders = m.campaigns_seg_err_whole();
    }
    if (fields.includes('minSpend') && !(Number(minSpend) >= 0 && minSpend.trim() !== ''))
      e.minSpend = m.campaigns_seg_err_amount();
    if (
      fields.includes('lastVisitDays') &&
      !(int(lastVisitDays) >= L.lastVisitDaysMin && int(lastVisitDays) <= L.lastVisitDaysMax)
    ) {
      e.lastVisitDays = m.campaigns_seg_err_days({
        min: L.lastVisitDaysMin,
        max: formatCount(L.lastVisitDaysMax),
      });
    }
    if (fields.includes('tags') && tagList.length === 0) e.tags = m.campaigns_seg_err_tags();
    if (fields.includes('tierId') && !tierId) e.tierId = m.campaigns_seg_err_tier();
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
    if (fields.includes('minSpend') && !e.minSpend) r.minSpend = Number(minSpend);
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
      toast.success(m.campaigns_seg_saved({ name: s.name, count: formatCount(s.customerCount) }));
      onClose();
    } catch (err) {
      error = toPresentedError(err).message;
    } finally {
      busy = false;
    }
  }
  const shown = $derived(touched ? errors : {});
  const label = (f: Field) => FIELDS.find((x) => x.id === f)?.label() ?? f;
</script>

<Sheet.Root {open} onOpenChange={(o) => !o && onClose()}>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-md:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={save} novalidate>
      <div class="flex flex-col gap-1 border-b px-6 pt-6 pr-14 pb-4">
        <Sheet.Title class="text-xl font-semibold tracking-tight text-foreground"
          >{m.campaigns_seg_new()}</Sheet.Title
        >
        <Sheet.Description class="text-sm text-muted-foreground"
          >{m.campaigns_seg_match_every()}</Sheet.Description
        >
      </div>
      <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        {#if error}<Alert tone="destructive" title={m.campaigns_seg_save_error()}>{error}</Alert
          >{/if}
        <Field.Root invalid={!!shown.name} required>
          <Field.Label>{m.common_name()}</Field.Label>
          <Input
            bind:value={name}
            maxlength={120}
            placeholder={m.campaigns_seg_name_placeholder()}
          />
          {#if shown.name}<Field.Error>{shown.name}</Field.Error>{/if}
        </Field.Root>

        <div class="flex flex-col divide-y border-y">
          {#each fields as f (f)}
            <div class="flex items-start gap-3 py-4">
              <div class="flex min-w-0 flex-1 flex-col gap-2">
                {#if f === 'minOrders'}
                  <Field.Root invalid={!!shown.minOrders}>
                    <Field.Label>{m.campaigns_seg_min_orders()}</Field.Label>
                    <Input bind:value={minOrders} inputmode="numeric" class="w-32" />
                    <Field.Description>{m.campaigns_seg_completed_orders()}</Field.Description>
                    {#if shown.minOrders}<Field.Error>{shown.minOrders}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'minSpend'}
                  <Field.Root invalid={!!shown.minSpend}>
                    <Field.Label>{m.campaigns_seg_spent_least()}</Field.Label>
                    <MoneyInput bind:value={minSpend} currency={p.currency} class="w-44" />
                    <Field.Description>{m.campaigns_seg_net_refunds()}</Field.Description>
                    {#if shown.minSpend}<Field.Error>{shown.minSpend}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'lastVisitDays'}
                  <Field.Root invalid={!!shown.lastVisitDays}>
                    <Field.Label>{m.campaigns_seg_visited_last()}</Field.Label>
                    <Input bind:value={lastVisitDays} inputmode="numeric" class="w-32" />
                    {#if shown.lastVisitDays}<Field.Error>{shown.lastVisitDays}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'tags'}
                  <Field.Root invalid={!!shown.tags}>
                    <Field.Label>{m.campaigns_seg_has_tags()}</Field.Label>
                    <Input bind:value={tags} placeholder={m.campaigns_seg_tags_placeholder()} />
                    <Field.Description>{m.campaigns_seg_tags_hint()}</Field.Description>
                    {#if shown.tags}<Field.Error>{shown.tags}</Field.Error>{/if}
                  </Field.Root>
                {:else if f === 'status'}
                  <Field.Root>
                    <Field.Label>{m.campaigns_seg_rule_status()}</Field.Label>
                    <Select
                      bind:value={status}
                      options={[
                        { value: 'active', label: m.campaigns_seg_active() },
                        { value: 'inactive', label: m.campaigns_seg_inactive_opt() },
                      ]}
                      class="w-64"
                    />
                  </Field.Root>
                {:else if f === 'tierId'}
                  <Field.Root invalid={!!shown.tierId}>
                    <Field.Label>{m.campaigns_seg_rule_tier()}</Field.Label>
                    <Select
                      bind:value={tierId}
                      placeholder={m.campaigns_seg_pick_tier()}
                      options={(tiersQ.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
                      class="w-56"
                    />
                    {#if shown.tierId}<Field.Error>{shown.tierId}</Field.Error>{/if}
                  </Field.Root>
                {/if}
              </div>
              <IconButton
                icon="close"
                label={m.campaigns_seg_remove_rule({ rule: label(f).toLowerCase() })}
                variant="ghost"
                onclick={() => remove(f)}
              />
            </div>
          {:else}
            <p class="py-4 text-sm text-muted-foreground">{m.campaigns_seg_no_rules()}</p>
          {/each}
        </div>
        {#if unused.length > 0}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button {...props} variant="outline" class="self-start"
                  ><Icon name="plus" size={16} />{m.campaigns_seg_add_rule()}</Button
                >
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start">
              {#each unused as f (f.id)}
                <DropdownMenu.Item onSelect={() => add(f.id)}>{f.label()}</DropdownMenu.Item>
              {/each}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}

        <section class="flex flex-col gap-3" aria-labelledby="pv-h" aria-live="polite">
          <div class="flex items-baseline justify-between gap-3">
            <h3 id="pv-h" class="text-sm font-medium text-foreground">
              {m.campaigns_seg_matches()}
            </h3>
            {#if previewQ.data}
              <span class="text-sm text-muted-foreground tabular-nums" data-testid="segment-count">
                <RichText
                  text={m.campaigns_seg_count({
                    count: slot('count'),
                    reachable: formatCount(previewQ.data.emailReachable),
                  })}
                  >{#snippet part()}<span class="font-semibold text-foreground"
                      >{formatCount(previewQ.data?.count ?? 0)}</span
                    >{/snippet}</RichText
                >
              </span>
            {:else}
              <Skeleton class="h-4 w-40" />
            {/if}
          </div>
          {#if previewQ.isError}
            <p class="text-sm text-destructive">{toPresentedError(previewQ.error).message}</p>
          {:else if previewQ.data}
            {#if previewQ.data.customers.length === 0}
              <p class="text-sm text-muted-foreground">{m.campaigns_seg_nobody()}</p>
            {:else}
              <ul class="divide-y border-y text-sm" aria-label={m.campaigns_seg_some_matching()}>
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
                  {m.campaigns_seg_showing({
                    shown: previewQ.data.customers.length,
                    total: formatCount(previewQ.data.count),
                  })}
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
        <Button variant="ghost" type="button" onclick={onClose}>{m.common_cancel()}</Button>
        <Button type="submit" disabled={busy || !access.createSegment}
          >{busy ? m.common_saving() : m.campaigns_seg_save()}</Button
        >
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
