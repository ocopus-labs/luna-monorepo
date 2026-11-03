<script lang="ts">
  import {
    adminConsoleKeys,
    createAdminPlan,
    createAdminPlanVersion,
    formatMoney,
    planLimitText,
    toggleAdminPlanArchive,
    toPresentedError,
    updateAdminPlan,
    type AdminPlanDetail,
    type UpdatePlanBody,
    type PolicyClient,
    UserInputError,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    FEATURE_REGISTRY,
    FREE_PICK_LIMIT,
    FREE_PICK_SLUGS,
    LAUNCH_CONFIG,
    TIER_LABELS,
    planSlugToTier,
    tierAtLeast,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Badge,
    Button,
    DropdownMenu,
    Field,
    FormFooter,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    PageHeader,
    SettingRow,
    SettingsGroup,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { withStepUp } from './step-up.svelte';

  /**
   * pa09 Plan editor (platform-admin §6, D22, BE-PA-26; UI-4g Settings
   * form): the page header (tier, subscribers, versions; New version and
   * Archive), grouped rows and the shared `FormFooter`. Name, description,
   * listing and order are always editable. Price (₹, INR), per-business
   * limits and the payment (Dodo) product are frozen once anyone is on the
   * plan, and then read as values:
   * "Create a new version" makes `<slug>-v<n>` with its own product, which
   * takes over the public listing while subscribers stay until moved. A
   * price or product change asks for a code (step-up), and the product is
   * checked at Dodo (recurring, same currency and price) before saving.
   * Limits: blank = Unlimited, 0 = Not included.
   */
  interface Props {
    client: PolicyClient;
    plan: AdminPlanDetail | null;
  }

  let { client, plan }: Props = $props();
  const queryClient = useQueryClient();
  const creating = $derived(!plan);
  const frozen = $derived(!!plan?.frozen);

  // The editor is keyed by plan id + updatedAt, so seeding once is right.
  const seed = untrack(() => plan);
  const limitIn = (n: number | undefined) => (n === undefined || n < 0 ? '' : String(n));
  let name = $state(seed?.name ?? '');
  let slug = $state(seed?.slug ?? '');
  let displayName = $state(seed?.displayName ?? '');
  let description = $state(seed?.description ?? '');
  let price = $state(seed ? String(Number(seed.priceMonthly)) : '');
  let team = $state(limitIn(seed?.maxTeamMembers));
  let orders = $state(limitIn(seed?.maxOrdersPerMonth));
  // Assistant allowance (BE-AI-05): planning numbers, not frozen with the
  // price, so they can be tuned on a plan that has subscribers.
  // A new plan starts with no assistant messages (the API default), not unlimited.
  let aiMonth = $state(limitIn(seed?.aiMessagesPerPeriod ?? 0));
  let aiTrial = $state(limitIn(seed?.aiTrialMessages ?? 0));
  let product = $state(seed?.dodoProductId ?? '');
  let isPublic = $state(seed?.isPublic ?? true);
  let sortOrder = $state(String(seed?.sortOrder ?? 0));

  const limitOut = (v: string) => (v.trim() === '' ? -1 : Math.max(0, Math.floor(Number(v))));
  const limitPreview = (v: string, unit: string) =>
    v.trim() !== '' && Number.isNaN(Number(v))
      ? 'Enter a number'
      : planLimitText(limitOut(v), unit);

  // The tier a plan grants follows its slug family (`pro-v3` is Pro).
  const tier = $derived(planSlugToTier(plan?.slug ?? slug));
  const hidden = new Set<string>(LAUNCH_CONFIG.deferredFeatures);
  const features = $derived(
    FEATURE_REGISTRY.filter((f) => !hidden.has(f.slug) && tierAtLeast(tier, f.minimumTier)),
  );
  const pickLabels = FEATURE_REGISTRY.filter((f) => FREE_PICK_SLUGS.includes(f.slug))
    .map((f) => f.labels.default.toLowerCase())
    .join(', ');
  /** A paid tier with no monthly price: sold by talking to us (Enterprise). */
  const contactSales = $derived(!!plan && tier !== 'FREE' && Number(plan.priceMonthly) === 0);
  /** A paid, priced plan with no payment product: listed, but nobody can buy it. */
  const noProduct = $derived(!!plan && tier !== 'FREE' && !contactSales && !plan.dodoProductId);

  let saving = $state(false);
  let error = $state<string | null>(null);

  /** Everything the form holds, to count what differs from what's saved. */
  const snapshot = (): string[] => [
    name,
    slug,
    displayName,
    description,
    price,
    team,
    orders,
    aiMonth,
    aiTrial,
    product,
    String(isPublic),
    sortOrder,
  ];
  let saved = $state<string[]>(untrack(snapshot));
  const changes = $derived(snapshot().filter((v, i) => v !== saved[i]).length);
  function discard() {
    const v = saved;
    name = v[0] ?? '';
    slug = v[1] ?? '';
    displayName = v[2] ?? '';
    description = v[3] ?? '';
    price = v[4] ?? '';
    team = v[5] ?? '';
    orders = v[6] ?? '';
    aiMonth = v[7] ?? '';
    aiTrial = v[8] ?? '';
    product = v[9] ?? '';
    isPublic = v[10] === 'true';
    sortOrder = v[11] ?? '0';
    error = null;
  }

  async function save() {
    saving = true;
    error = null;
    try {
      const priceNum = Number(price || '0');
      if (Number.isNaN(priceNum) || priceNum < 0)
        throw new UserInputError('Enter a price of 0 or more.');
      if (creating) {
        await withStepUp(() =>
          createAdminPlan(client, {
            name: name.trim().toUpperCase(),
            slug: slug.trim(),
            displayName: displayName.trim(),
            description: description.trim() || undefined,
            priceMonthly: priceNum,
            currency: 'INR',
            maxTeamMembers: limitOut(team),
            maxOrdersPerMonth: limitOut(orders),
            aiMessagesPerPeriod: limitOut(aiMonth),
            aiTrialMessages: limitOut(aiTrial),
            dodoProductId: product.trim() || undefined,
            isPublic,
            sortOrder: Number(sortOrder) || 0,
          }),
        );
        await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
        toast.success('Plan created');
        await goto('/admin/plans');
        return;
      }
      const body: Record<string, unknown> = {
        displayName: displayName.trim(),
        description: description.trim() || undefined,
        isPublic,
        sortOrder: Number(sortOrder) || 0,
        aiMessagesPerPeriod: limitOut(aiMonth),
        aiTrialMessages: limitOut(aiTrial),
      };
      if (!frozen) {
        body.priceMonthly = priceNum;
        body.maxTeamMembers = limitOut(team);
        body.maxOrdersPerMonth = limitOut(orders);
        if (product.trim() !== (plan!.dodoProductId ?? '')) body.dodoProductId = product.trim();
      }
      // A price or product change asks for a code; a name change doesn't.
      const run = () => updateAdminPlan(client, plan!.id, body as UpdatePlanBody);
      const sensitive =
        !frozen && (priceNum !== Number(plan!.priceMonthly) || body.dodoProductId !== undefined);
      await (sensitive ? withStepUp(run) : run());
      saved = snapshot();
      await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
      toast.success('Plan saved');
    } catch (failure) {
      error =
        failure instanceof Error && !('status' in failure)
          ? failure.message
          : toPresentedError(failure).message;
    } finally {
      saving = false;
    }
  }

  let versionOpen = $state(false);
  let vPrice = $state('');
  let vProduct = $state('');
  let vTeam = $state('');
  let vOrders = $state('');
  let vReason = $state('');
  function openVersion() {
    vPrice = price;
    vProduct = '';
    vTeam = team;
    vOrders = orders;
    vReason = '';
    versionOpen = true;
  }
  async function createVersion() {
    if (!plan) return;
    if (!vProduct.trim()) throw new UserInputError('Each version needs its own payment product.');
    if (vReason.trim().length < 3) throw new UserInputError('Give a reason.');
    const created = await withStepUp(() =>
      createAdminPlanVersion(client, plan.id, {
        ...(vPrice.trim() ? { priceMonthly: Number(vPrice) } : {}),
        dodoProductId: vProduct.trim(),
        maxTeamMembers: limitOut(vTeam),
        maxOrdersPerMonth: limitOut(vOrders),
        reason: vReason.trim(),
      }),
    );
    await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
    toast.success(`Version ${created.version} created`, {
      description: 'It now has the public listing. Move subscribers with Change plan.',
    });
    await goto(`/admin/plans/${created.id}`);
  }

  async function toggleArchive() {
    if (!plan) return;
    try {
      await toggleAdminPlanArchive(client, plan.id);
      await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
      toast.success(plan.status === 'archived' ? 'Plan restored' : 'Plan archived');
    } catch (failure) {
      toast.error('That didn’t work', { description: toPresentedError(failure).message });
    }
  }

  const lockNote = 'Locked: businesses are on this plan.';
  const limitText = (v: string, unit: string) => planLimitText(limitOut(v), unit);
  const subscribersLine = $derived(
    plan
      ? `${plan.liveSubscribers} ${plan.liveSubscribers === 1 ? 'business' : 'businesses'} on it${plan.trialingSubscribers ? ` (${plan.trialingSubscribers} on trial)` : ''}${plan.scheduledSubscribers ? ` · ${plan.scheduledSubscribers} scheduled` : ''}`
      : '',
  );
</script>

<PageHeader
  title={plan ? plan.displayName : 'New plan'}
  description={plan
    ? undefined
    : 'A plan is billed per business. It needs a payment product at the same price before owners can buy it.'}
  back={{ href: '/admin/plans', label: 'Plans' }}
>
  {#snippet status()}
    {#if plan?.status === 'archived'}<Badge tone="neutral">Archived</Badge>
    {:else if frozen}<Badge tone="info"><Icon name="lock" size={16} /> Locked</Badge>{/if}
  {/snippet}
  {#snippet meta()}
    {#if plan}
      {TIER_LABELS[tier]} tier · {plan.slug}{plan.version > 1 ? ` · version ${plan.version}` : ''} ·
      {subscribersLine}
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if plan && plan.slug !== 'free'}
      <Button variant="outline" onclick={openVersion}
        ><Icon name="layers" size={16} /> New version</Button
      >
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <IconButton {...props} icon="more" label="More plan actions" variant="outline" />
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Item onSelect={toggleArchive}
            ><Icon name={plan.status === 'archived' ? 'unarchive' : 'archive'} size={16} />
            {plan.status === 'archived' ? 'Restore plan' : 'Archive plan'}</DropdownMenu.Item
          >
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  {/snippet}
</PageHeader>

{#if plan && (plan.supersedes || plan.supersededBy)}
  <p class="-mt-4 text-sm text-muted-foreground">
    {#if plan.supersedes}Replaces <a
        href="/admin/plans/{plan.supersedes.id}"
        class="inline-flex min-h-11 items-center font-medium text-foreground hover:underline"
        >{plan.supersedes.displayName} version {plan.supersedes.version}</a
      >.{/if}
    {#if plan.supersededBy}Replaced by <a
        href="/admin/plans/{plan.supersededBy.id}"
        class="inline-flex min-h-11 items-center font-medium text-foreground hover:underline"
        >{plan.supersededBy.displayName} version {plan.supersededBy.version}</a
      >.{/if}
  </p>
{/if}

{#if noProduct}
  <Alert tone="warning" title="No payment product yet, so nobody can buy it">
    Owners see this plan with “Upgrades open soon” and can’t check out. It goes on sale once it has
    a product with the payment provider.
  </Alert>
{/if}

{#if frozen}
  <Alert tone="info" title="Price, payment product and limits are locked">
    {plan?.liveSubscribers ?? 0} business{plan?.liveSubscribers === 1 ? ' is' : 'es are'} on this plan.
    To change what it costs or includes, create a new version: it gets its own payment product and the
    public listing; current subscribers stay here until you move them with Change plan.
  </Alert>
{/if}

<form
  class="flex flex-col gap-8"
  onsubmit={(e) => {
    e.preventDefault();
    void save();
  }}
>
  {#if creating}
    <SettingsGroup title="Identity" description="The slug is what checkout and the API use.">
      <SettingRow label="Internal name" layout="stacked">
        {#snippet control()}<Input bind:value={name} placeholder="GROWTH" class="w-64" />{/snippet}
      </SettingRow>
      <SettingRow label="Slug" layout="stacked">
        {#snippet control()}<Input
            bind:value={slug}
            placeholder="growth"
            class="w-64 font-mono"
          />{/snippet}
      </SettingRow>
    </SettingsGroup>
  {/if}

  <SettingsGroup title="Name and description" description="What owners see on the plan cards.">
    <SettingRow label="Display name" layout="stacked">
      {#snippet control()}<Input bind:value={displayName} />{/snippet}
    </SettingRow>
    <SettingRow label="Description" layout="stacked">
      {#snippet control()}<Textarea bind:value={description} rows={2} maxlength={500} />{/snippet}
    </SettingRow>
  </SettingsGroup>

  <SettingsGroup
    title="Price"
    description="Per business, per month, before GST. INR only at launch."
  >
    {#if frozen && plan}
      <SettingRow label="Monthly price" description={lockNote}>
        {#snippet control()}<span class="block text-right text-sm text-foreground tabular-nums"
            >{formatMoney(plan.priceMonthly, plan.currency, { trimZeroFraction: true })}</span
          >{/snippet}
      </SettingRow>
    {:else}
      <SettingRow
        label="Monthly price"
        layout="stacked"
        description={contactSales
          ? '0 on a paid tier means custom pricing: the card says “Talk to us”. Enterprise also shows its published “from” price per outlet, which is fixed in the app.'
          : undefined}
      >
        {#snippet control()}<MoneyInput bind:value={price} currency="INR" class="w-40" />{/snippet}
      </SettingRow>
    {/if}
    {#if plan && tier !== 'FREE'}
      <SettingRow
        label="Yearly list price"
        description={contactSales
          ? 'None: custom pricing.'
          : plan.priceYearly && Number(plan.priceYearly) > 0
            ? 'Shown on the plan cards only; yearly checkout opens with the new payment provider.'
            : 'None set. The plan cards show the monthly price only.'}
      >
        {#snippet control()}<span
            class="block text-right text-sm text-foreground tabular-nums"
            data-testid="plan-yearly"
            >{plan.priceYearly && Number(plan.priceYearly) > 0 && !contactSales
              ? `${formatMoney(plan.priceYearly, plan.currency, { trimZeroFraction: true })} a year`
              : '—'}</span
          >{/snippet}
      </SettingRow>
    {/if}
    {#if frozen && plan}
      <SettingRow label="Payment product id" description={lockNote}>
        {#snippet control()}<span class="block text-right font-mono text-sm text-foreground"
            >{plan.dodoProductId ?? 'None'}</span
          >{/snippet}
      </SettingRow>
    {:else}
      <SettingRow
        label="Payment product id"
        layout="stacked"
        description="Checked with the payment provider (Dodo) on save: it must be a subscription product at this price, in INR."
      >
        {#snippet control()}<Input
            bind:value={product}
            class="w-72 font-mono"
            placeholder="pdt_…"
          />{/snippet}
      </SettingRow>
    {/if}
  </SettingsGroup>

  <SettingsGroup
    title="Limits"
    description="For each business on the plan. Blank is unlimited; 0 means not included."
  >
    {#if frozen}
      <SettingRow label="Team members" description={lockNote}>
        {#snippet control()}<span class="block text-right text-sm text-foreground"
            >{limitText(team, 'members')}</span
          >{/snippet}
      </SettingRow>
      <SettingRow label="Orders a month" description={lockNote}>
        {#snippet control()}<span class="block text-right text-sm text-foreground"
            >{limitText(orders, 'orders')}</span
          >{/snippet}
      </SettingRow>
    {:else}
      <SettingRow label="Team members" description={limitPreview(team, 'members')}>
        {#snippet control()}<Input
            bind:value={team}
            inputmode="numeric"
            placeholder="Unlimited"
            class="w-32 text-right"
          />{/snippet}
      </SettingRow>
      <SettingRow label="Orders a month" description={limitPreview(orders, 'orders')}>
        {#snippet control()}<Input
            bind:value={orders}
            inputmode="numeric"
            placeholder="Unlimited"
            class="w-32 text-right"
          />{/snippet}
      </SettingRow>
    {/if}
  </SettingsGroup>

  <SettingsGroup
    title="Assistant"
    description="Messages each business can send the assistant; one question is one message. Can be changed while the plan has subscribers."
  >
    <SettingRow label="Messages per month" description={limitPreview(aiMonth, 'messages a month')}>
      {#snippet control()}<Input
          bind:value={aiMonth}
          inputmode="numeric"
          placeholder="Unlimited"
          class="w-32 text-right"
        />{/snippet}
    </SettingRow>
    <SettingRow
      label="Messages in the trial"
      description={limitPreview(aiTrial, 'messages for the trial')}
    >
      {#snippet control()}<Input
          bind:value={aiTrial}
          inputmode="numeric"
          placeholder="Unlimited"
          class="w-32 text-right"
        />{/snippet}
    </SettingRow>
  </SettingsGroup>

  <SettingsGroup
    title="Features"
    description="What the {TIER_LABELS[
      tier
    ]} tier grants, from the feature registry. Not editable here."
  >
    <ul class="grid gap-x-6 gap-y-1.5 py-1 text-sm @[46rem]:grid-cols-2">
      {#each features as f (f.slug)}
        <li class="flex items-center gap-2">
          <Icon name="check" size={16} class="text-success" />
          <span>{f.labels.default}</span>
          {#if f.minimumTier !== 'FREE'}<span class="text-xs text-muted-foreground"
              >{TIER_LABELS[f.minimumTier]}</span
            >{/if}
        </li>
      {/each}
    </ul>
    {#snippet footnote()}
      {#if tier === 'FREE'}A Free business also picks {FREE_PICK_LIMIT} of {pickLabels}.{/if}
    {/snippet}
  </SettingsGroup>

  <SettingsGroup
    title="Listing"
    description="Private plans can’t be bought by owners; you can still move a subscription onto one."
  >
    <SettingRow label="Show on the plan cards">
      {#snippet control()}<Switch
          bind:checked={isPublic}
          aria-label="Show on the plan cards"
        />{/snippet}
    </SettingRow>
    <SettingRow label="Order" description="Lower numbers come first.">
      {#snippet control()}<Input
          bind:value={sortOrder}
          inputmode="numeric"
          class="w-20 text-right"
        />{/snippet}
    </SettingRow>
  </SettingsGroup>

  <FormFooter
    {changes}
    {saving}
    {error}
    onSave={() => void save()}
    onDiscard={discard}
    saveTestId="plan-save"
  />
</form>

{#if plan}
  <ConfirmDialog
    bind:open={versionOpen}
    title="New version of {plan.displayName}"
    description="Version {plan.version +
      1} gets its own payment product and the public listing. Businesses on version {plan.version} keep it until you move them with Change plan. Asks for a code."
    confirmLabel="Create version"
    onConfirm={createVersion}
  >
    <div class="flex flex-col gap-4">
      <div class="grid gap-4 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>Monthly price</Field.Label>
          <MoneyInput bind:value={vPrice} currency="INR" />
        </Field.Root>
        <Field.Root required>
          <Field.Label>Payment product id</Field.Label>
          <Input bind:value={vProduct} class="font-mono" placeholder="pdt_…" />
        </Field.Root>
        <Field.Root>
          <Field.Label>Team members</Field.Label>
          <Input bind:value={vTeam} inputmode="numeric" placeholder="Unlimited" />
          <Field.Description>{limitPreview(vTeam, 'members')}</Field.Description>
        </Field.Root>
        <Field.Root>
          <Field.Label>Orders a month</Field.Label>
          <Input bind:value={vOrders} inputmode="numeric" placeholder="Unlimited" />
          <Field.Description>{limitPreview(vOrders, 'orders')}</Field.Description>
        </Field.Root>
      </div>
      <Field.Root required>
        <Field.Label>Reason</Field.Label>
        <Textarea
          bind:value={vReason}
          rows={2}
          maxlength={500}
          placeholder="e.g. New price from 1 Nov"
        />
      </Field.Root>
    </div>
  </ConfirmDialog>
{/if}
