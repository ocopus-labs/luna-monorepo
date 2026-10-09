<script lang="ts">
  import {
    consentDisplay,
    contactText,
    customerKeys,
    fetchCustomers,
    fetchMergePreview,
    formatPoints,
    invalidateCustomers,
    mergeCustomers,
    searchKey,
    toPresentedError,
    type CustomerList,
    type MergeFieldChoices,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Icon,
    Input,
    RadioGroup,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import type { CustomersPage } from './access';
  import { phoneCell } from './format';

  /**
   * Merge two records of one person (customers-brief §5.2, D16): pick the
   * other record, compare them side by side and choose which value to keep
   * where they differ, then confirm. The open customer is kept; the other
   * one's orders, points and history move to it, the most restrictive
   * consent wins, and the duplicate's contact details stop finding anyone.
   */
  interface Props {
    p: CustomersPage;
    client: PolicyClient;
    survivor: { id: string; name: string };
    /** Pre-picked duplicate (from the duplicates queue). */
    duplicateId?: string | null;
    open: boolean;
    onMerged: (survivorId: string) => void;
  }
  let {
    p,
    client,
    survivor,
    duplicateId = null,
    open = $bindable(false),
    onMerged,
  }: Props = $props();

  const queryClient = useQueryClient();
  let step = $state<'pick' | 'compare' | 'confirm'>('pick');
  let input = $state('');
  let term = $state('');
  let other = $state<string | null>(null);
  let choices = $state<MergeFieldChoices>({});
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let key = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    if (open) {
      step = duplicateId ? 'compare' : 'pick';
      other = duplicateId;
      input = '';
      term = '';
      choices = {};
      failure = null;
      key = crypto.randomUUID();
    }
  });

  const results = createQuery(() => ({
    queryKey: customerKeys.list(p.businessId, { limit: 8 }, term ? searchKey(term) : null),
    queryFn: () => fetchCustomers(client, p.businessId, { limit: 8 }, term),
    enabled: open && step === 'pick' && term.length > 1,
  }));
  const candidates = $derived(
    (results.data as CustomerList | undefined)?.customers.filter(
      (c) => c.id !== survivor.id && c.status !== 'erased',
    ) ?? [],
  );

  const preview = createQuery(() => ({
    queryKey: customerKeys.mergePreview(p.businessId, survivor.id, other ?? ''),
    queryFn: () => fetchMergePreview(client, p.businessId, survivor.id, other!),
    enabled: open && !!other && step !== 'pick',
    staleTime: 0,
  }));
  const pv = $derived(preview.data ?? null);
  const blocked = $derived(!!pv && (pv.blockers.openOrders > 0 || pv.blockers.referralBetween));

  type MergeField = 'name' | 'phone' | 'email' | 'address' | 'taxId';
  const FIELDS: { key: MergeField; label: string }[] = [
    { key: 'name', label: 'Name' },
    { key: 'phone', label: 'Phone' },
    { key: 'email', label: 'Email' },
    { key: 'address', label: 'Address' },
    { key: 'taxId', label: 'GSTIN' },
  ];
  const show = (v: unknown): string => {
    if (v == null || v === '') return '—';
    if (typeof v === 'object') {
      const a = v as Record<string, string | undefined>;
      return [a.street, a.city, a.state, a.postalCode].filter(Boolean).join(', ') || '—';
    }
    return contactText(String(v)) ?? '—';
  };
  const differing = $derived(
    pv ? FIELDS.filter((f) => show(pv.survivor[f.key]) !== show(pv.duplicate[f.key])) : [],
  );
  const sideOf = (f: MergeField): 'survivor' | 'duplicate' => {
    if (choices[f]) return choices[f]!;
    if (!pv) return 'survivor';
    return show(pv.survivor[f]) === '—' && show(pv.duplicate[f]) !== '—' ? 'duplicate' : 'survivor';
  };

  function onSearch(v: string) {
    input = v;
    clearTimeout(timer);
    timer = setTimeout(() => (term = v.trim()), 300);
  }

  async function merge() {
    if (!other) return;
    busy = true;
    failure = null;
    try {
      const fieldChoices: MergeFieldChoices = {};
      for (const f of FIELDS) fieldChoices[f.key] = sideOf(f.key);
      await mergeCustomers(client, p.businessId, {
        survivorId: survivor.id,
        duplicateId: other,
        fieldChoices,
        idempotencyKey: key,
      });
      await invalidateCustomers(queryClient, p.businessId);
      toast.success(`Merged into ${survivor.name}`);
      open = false;
      onMerged(survivor.id);
    } catch (e) {
      failure = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-h-[min(52rem,calc(100dvh-2rem))] w-[min(40rem,calc(100%-2rem))] overflow-y-auto"
  >
    <Dialog.Header>
      <Dialog.Title>Merge with another customer</Dialog.Title>
      <Dialog.Description>
        {#if step === 'pick'}
          Find the other record of {survivor.name}. Search by name, or the full phone number or
          email.
        {:else if step === 'compare'}
          {survivor.name} is kept. Pick which details to keep where the two records differ.
        {:else}
          Check what happens, then merge.
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    <ol class="flex gap-4 text-xs text-muted-foreground" aria-label="Steps">
      {#each [['pick', 'Pick'], ['compare', 'Compare'], ['confirm', 'Confirm']] as [s, label], i (s)}
        <li class={step === s ? 'font-medium text-foreground' : ''} aria-current={step === s ? 'step' : undefined}>
          {i + 1}. {label}
        </li>
      {/each}
    </ol>

    {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}

    {#if step === 'pick'}
      <Field.Root>
        <Field.Label>Other customer</Field.Label>
        <Input
          type="search"
          value={input}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder="Name, or full phone number or email"
          autocomplete="off"
        />
      </Field.Root>
      {#if results.isFetching && !results.data}
        <div class="flex flex-col gap-2">
          <Skeleton class="h-11 w-full" /><Skeleton class="h-11 w-full" />
        </div>
      {:else if term.length > 1 && candidates.length === 0 && results.isSuccess}
        <p class="text-sm text-muted-foreground">
          {results.data?.searchKind === 'partial_contact'
            ? 'Phone and email need the full number or address.'
            : 'Nobody else matches.'}
        </p>
      {:else if candidates.length}
        <ul class="divide-y border-y" aria-label="Matches">
          {#each candidates as c (c.id)}
            <li>
              <Button
                variant="ghost"
                class="h-auto min-h-11 w-full justify-between gap-3 rounded-none px-1 py-2 text-left font-normal"
                onclick={() => ((other = c.id), (step = 'compare'))}
              >
                <span class="flex min-w-0 flex-col">
                  <span class="truncate font-medium text-foreground">{c.name}</span>
                  <span class="text-sm text-muted-foreground tabular-nums">{phoneCell(c)}</span>
                </span>
                <Icon name="chevron-right" size={16} class="text-muted-foreground" />
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
    {:else if preview.isPending}
      <div class="flex flex-col gap-3" aria-busy="true">
        {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10 w-full" />{/each}
      </div>
    {:else if preview.isError || !pv}
      <Alert tone="destructive">{preview.error ? toPresentedError(preview.error).message : ''}</Alert>
    {:else if step === 'compare'}
      {#if differing.length}
        <div class="flex flex-col gap-4">
          {#each differing as f (f.key)}
            <Field.Root>
              <Field.Label>{f.label}</Field.Label>
              <RadioGroup
                value={sideOf(f.key)}
                onValueChange={(v) => (choices = { ...choices, [f.key]: v as 'survivor' | 'duplicate' })}
                options={[
                  { value: 'survivor', label: show(pv.survivor[f.key]), description: `from ${pv.survivor.name}` },
                  { value: 'duplicate', label: show(pv.duplicate[f.key]), description: `from ${pv.duplicate.name}` },
                ]}
              />
            </Field.Root>
          {/each}
        </div>
      {:else}
        <p class="text-sm text-muted-foreground">Their contact details are the same.</p>
      {/if}
    {:else}
      <dl class="divide-y border-y text-[0.9375rem]">
        {#snippet line(label: string, value: string)}
          <div class="flex items-start justify-between gap-4 py-2.5">
            <dt class="text-muted-foreground">{label}</dt>
            <dd class="text-right text-foreground tabular-nums">{value}</dd>
          </div>
        {/snippet}
        {@render line('Orders', `${pv.survivor.orders} + ${pv.duplicate.orders} → ${pv.result.orders}`)}
        {#if pv.survivor.points || pv.duplicate.points}{@render line(
          'Points',
          `${formatPoints(pv.survivor.points)} + ${formatPoints(pv.duplicate.points)} → ${formatPoints(pv.result.points)}`,
        )}{/if}
        {#if pv.survivor.tierName || pv.duplicate.tierName}
          {@render line('Tier', 'The higher of the two')}
        {/if}
        {@render line(
          'Email consent',
          `${consentDisplay(pv.result.emailConsent).word}${pv.result.emailConsentFrom === 'duplicate' && pv.result.emailConsent !== pv.survivor.emailConsent ? ' (from the duplicate)' : ''}`,
        )}
        {@render line('Tags', pv.result.tags.length ? pv.result.tags.join(', ') : '—')}
        {@render line('Notes', 'Both kept, one after the other')}
      </dl>
      {#if pv.blockers.openOrders > 0}
        <Alert tone="warning"
          >{pv.duplicate.name} has {pv.blockers.openOrders} open order{pv.blockers.openOrders === 1
            ? ''
            : 's'}. Finish or cancel {pv.blockers.openOrders === 1 ? 'it' : 'them'} first.</Alert
        >
      {:else if pv.blockers.referralBetween}
        <Alert tone="warning">One of them referred the other, so they can’t be merged.</Alert>
      {:else}
        <p class="text-sm text-muted-foreground">
          This can’t be undone. {pv.duplicate.name}’s phone and email will no longer find a customer.
        </p>
      {/if}
    {/if}

    <Dialog.Footer>
      {#if step === 'pick'}
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
      {:else if step === 'compare'}
        {#if !duplicateId}<Button variant="outline" onclick={() => ((step = 'pick'), (other = null))}
            >Back</Button
          >{:else}<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>{/if}
        <Button disabled={!pv} onclick={() => (step = 'confirm')}>Continue</Button>
      {:else}
        <Button variant="outline" onclick={() => (step = 'compare')}>Back</Button>
        <Button loading={busy} disabled={!pv || blocked} onclick={merge}
          >Merge into {survivor.name}</Button
        >
      {/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
