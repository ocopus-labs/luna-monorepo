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
    Field,
    Icon,
    Input,
    MoneyInput,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { withStepUp } from './step-up.svelte';

  /**
   * pa09 Plan editor (platform-admin §6, D22, BE-PA-26). Name, description,
   * listing and order are always editable. Price (₹, INR), per-business
   * limits and the Dodo product are frozen once anyone is on the plan:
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
    if (!vProduct.trim()) throw new UserInputError('Each version needs its own Dodo product.');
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

  const lockNote = 'Frozen: people are on this plan.';
</script>

<form
  class="flex flex-col"
  onsubmit={(e) => {
    e.preventDefault();
    void save();
  }}
>
  {#if plan}
    <div class="flex flex-wrap items-center gap-2 pb-6 text-sm text-muted-foreground">
      <Badge tone="primary">{TIER_LABELS[tier]}</Badge>
      <span class="font-mono">{plan.slug}</span>
      {#if plan.version > 1}<Badge tone="outline">v{plan.version}</Badge>{/if}
      <span>·</span>
      <span class="tabular-nums"
        >{plan.liveSubscribers} live{plan.trialingSubscribers
          ? ` (${plan.trialingSubscribers} on trial)`
          : ''}{plan.scheduledSubscribers ? ` · ${plan.scheduledSubscribers} scheduled` : ''}</span
      >
      {#if plan.supersedes}
        <span>·</span>
        <span
          >Replaces <a href="/admin/plans/{plan.supersedes.id}" class="font-medium hover:underline"
            >{plan.supersedes.displayName} v{plan.supersedes.version}</a
          ></span
        >
      {/if}
      {#if plan.supersededBy}
        <span>·</span>
        <span
          >Replaced by <a
            href="/admin/plans/{plan.supersededBy.id}"
            class="font-medium hover:underline"
            >{plan.supersededBy.displayName} v{plan.supersededBy.version}</a
          ></span
        >
      {/if}
    </div>
  {/if}

  {#if noProduct}
    <Alert tone="warning" title="No payment product yet: not sold until Razorpay" class="mb-6">
      Owners see this plan with “Upgrades open soon” and can’t check out. It goes on sale once it
      has a product with the new payment provider.
    </Alert>
  {/if}

  {#if frozen}
    <Alert tone="info" title="Price, product and limits are frozen" class="mb-6">
      {plan?.liveSubscribers ?? 0} business{plan?.liveSubscribers === 1 ? ' is' : 'es are'} on this plan.
      To change what it costs or includes, create a new version: it gets its own Dodo product and the
      public listing; current subscribers stay here until you move them.
      {#snippet actions()}
        <Button size="sm" onclick={openVersion}
          ><Icon name="layers" size={16} /> Create new version</Button
        >
      {/snippet}
    </Alert>
  {/if}

  <div class="flex flex-col divide-y border-y">
    {#if creating}
      <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
        <div>
          <p class="text-sm font-medium">Identity</p>
          <p class="text-sm text-muted-foreground">The slug is what checkout and the API use.</p>
        </div>
        <div class="grid max-w-xl gap-4 sm:grid-cols-2">
          <Field.Root required>
            <Field.Label>Internal name</Field.Label>
            <Input bind:value={name} placeholder="GROWTH" />
          </Field.Root>
          <Field.Root required>
            <Field.Label>Slug</Field.Label>
            <Input bind:value={slug} placeholder="growth" class="font-mono" />
          </Field.Root>
        </div>
      </div>
    {/if}
    <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <div>
        <p class="text-sm font-medium">Name and description</p>
        <p class="text-sm text-muted-foreground">What owners see on the plan cards.</p>
      </div>
      <div class="flex max-w-xl flex-col gap-4">
        <Field.Root required>
          <Field.Label>Display name</Field.Label>
          <Input bind:value={displayName} />
        </Field.Root>
        <Field.Root>
          <Field.Label>Description</Field.Label>
          <Textarea bind:value={description} rows={2} maxlength={500} />
        </Field.Root>
      </div>
    </div>
    <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <div>
        <p class="text-sm font-medium">Price</p>
        <p class="text-sm text-muted-foreground">
          Per business, per month, before GST. INR only at launch.
        </p>
      </div>
      <div class="flex max-w-xl flex-col gap-4">
        <Field.Root disabled={frozen} class="max-w-56">
          <Field.Label>Monthly price</Field.Label>
          <MoneyInput bind:value={price} currency="INR" disabled={frozen} />
          {#if frozen}<Field.Description>{lockNote}</Field.Description
            >{:else if contactSales}<Field.Description
              >0 on a paid tier means custom pricing: the card says “Talk to us”. Enterprise also
              shows its published “from” price per outlet, which is fixed in the app, not here.</Field.Description
            >{/if}
        </Field.Root>
        {#if plan && tier !== 'FREE'}
          <div class="flex flex-col gap-1 text-sm" data-testid="plan-yearly">
            <p class="font-medium text-foreground">Yearly list price</p>
            <p class="text-muted-foreground tabular-nums">
              {#if contactSales}
                None: custom pricing.
              {:else if plan.priceYearly && Number(plan.priceYearly) > 0}
                {formatMoney(plan.priceYearly, plan.currency, { trimZeroFraction: true })} a year. Shown
                on the plan cards only; yearly checkout opens with the new payment provider.
              {:else}
                None set. The plan cards show the monthly price only.
              {/if}
            </p>
          </div>
        {/if}
        <Field.Root disabled={frozen}>
          <Field.Label>Dodo product id</Field.Label>
          <Input bind:value={product} disabled={frozen} class="font-mono" placeholder="pdt_…" />
          <Field.Description
            >{frozen
              ? lockNote
              : 'Checked at Dodo on save: it must be a subscription product at this price, in INR.'}</Field.Description
          >
        </Field.Root>
      </div>
    </div>
    <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <div>
        <p class="text-sm font-medium">Limits</p>
        <p class="text-sm text-muted-foreground">
          For each business on the plan. Blank is unlimited; 0 means not included.
        </p>
      </div>
      <div class="grid max-w-xl gap-4 sm:grid-cols-2">
        <Field.Root disabled={frozen}>
          <Field.Label>Team members</Field.Label>
          <Input bind:value={team} inputmode="numeric" disabled={frozen} placeholder="Unlimited" />
          <Field.Description>{limitPreview(team, 'members')}</Field.Description>
        </Field.Root>
        <Field.Root disabled={frozen}>
          <Field.Label>Orders a month</Field.Label>
          <Input
            bind:value={orders}
            inputmode="numeric"
            disabled={frozen}
            placeholder="Unlimited"
          />
          <Field.Description>{limitPreview(orders, 'orders')}</Field.Description>
        </Field.Root>
      </div>
    </div>
    <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <div>
        <p class="text-sm font-medium">Assistant</p>
        <p class="text-sm text-muted-foreground">
          Messages each business can send the assistant. One question is one message. Blank is
          unlimited; 0 means not included. Can be changed while the plan has subscribers.
        </p>
      </div>
      <div class="grid max-w-xl gap-4 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>Assistant messages per month</Field.Label>
          <Input bind:value={aiMonth} inputmode="numeric" placeholder="Unlimited" />
          <Field.Description>{limitPreview(aiMonth, 'messages a month')}</Field.Description>
        </Field.Root>
        <Field.Root>
          <Field.Label>Assistant messages in the trial</Field.Label>
          <Input bind:value={aiTrial} inputmode="numeric" placeholder="Unlimited" />
          <Field.Description>{limitPreview(aiTrial, 'messages for the trial')}</Field.Description>
        </Field.Root>
      </div>
    </div>
    <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <div>
        <p class="text-sm font-medium">Features</p>
        <p class="text-sm text-muted-foreground">
          What the {TIER_LABELS[tier]} tier grants, from the feature registry; not editable here.
          {#if tier === 'FREE'}A Free business also picks {FREE_PICK_LIMIT} of {pickLabels}.{/if}
        </p>
      </div>
      <ul class="grid max-w-2xl gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {#each features as f (f.slug)}
          <li class="flex items-center gap-2">
            <Icon name="check" size={16} class="text-success" />
            <span>{f.labels.default}</span>
            {#if f.minimumTier !== 'FREE'}<Badge tone="outline">{TIER_LABELS[f.minimumTier]}</Badge
              >{/if}
          </li>
        {/each}
      </ul>
    </div>
    <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <div>
        <p class="text-sm font-medium">Listing</p>
        <p class="text-sm text-muted-foreground">
          Private plans can’t be bought by owners; you can still move a subscription onto one.
        </p>
      </div>
      <div class="flex max-w-xl flex-col gap-4">
        <Field.Root orientation="horizontal">
          <Switch bind:checked={isPublic} />
          <Field.Label>Show on the plan cards</Field.Label>
        </Field.Root>
        <Field.Root class="max-w-32">
          <Field.Label>Order</Field.Label>
          <Input bind:value={sortOrder} inputmode="numeric" />
        </Field.Root>
      </div>
    </div>
  </div>

  <div class="mt-4"><FormAlert message={error} /></div>
  <div class="flex flex-wrap items-center justify-between gap-3 pt-6">
    {#if plan && plan.slug !== 'free'}
      <Button variant="outline" onclick={toggleArchive}
        ><Icon name={plan.status === 'archived' ? 'unarchive' : 'archive'} size={16} />
        {plan.status === 'archived' ? 'Restore plan' : 'Archive plan'}</Button
      >
    {:else}<span></span>{/if}
    <div class="flex gap-2">
      {#if plan && !frozen && plan.slug !== 'free'}
        <Button variant="outline" onclick={openVersion}>Create new version</Button>
      {/if}
      <Button type="submit" loading={saving}>{creating ? 'Create plan' : 'Save changes'}</Button>
    </div>
  </div>
</form>

{#if plan}
  <ConfirmDialog
    bind:open={versionOpen}
    title="New version of {plan.displayName}"
    description="Version {plan.version +
      1} gets its own Dodo product and the public listing. Businesses on v{plan.version} keep it until you move them with Change plan. Asks for a code."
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
          <Field.Label>Dodo product id</Field.Label>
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
