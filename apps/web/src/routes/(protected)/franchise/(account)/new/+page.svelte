<script lang="ts">
  import {
    ApiError,
    addOwnedOutlet,
    completeBrand,
    createDraftBrand,
    queryKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Badge,
    Button,
    Field,
    Icon,
    Input,
    PageHeader,
    Stepper,
    Textarea,
    toast,
    type StepperStep,
  } from '@ocopus/ui';
  import { goto, invalidate } from '$app/navigation';
  import { enterpriseAnchorArgs } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { brandVertical } from '$lib/hq/page';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Create a brand (franchise-plan §2.2 step 1 and §5 "new wizard", RX-38).
   * Step 1 names the brand and saves it as a server-side draft (RX-35), so
   * the wizard resumes from the brand list or the switcher. Step 2 brings
   * outlets in: a business the caller owns joins as a company outlet, or a
   * new outlet is created in the setup wizard, linked to the brand and
   * copying nothing from another outlet. Finishing needs an outlet and an
   * outlet on Enterprise (403 otherwise; the plans are one tap away).
   */
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  let name = $state('');
  let description = $state('');
  let nameError = $state<string | null>(null);
  let nameInput = $state<HTMLInputElement | null>(null);
  const uid = $props.id();
  // CQ-25: the brand's words follow its outlets' types (or the candidates' before any joined).
  const wizardVertical = $derived(
    data.step === 'outlets'
      ? brandVertical(
          data.outlets.length
            ? data.outlets.map((o) => o.type)
            : (data.candidates ?? []).map((c) => c.type),
        )
      : 'default',
  );
  let busy = $state(false);
  let adding = $state<string | null>(null);
  let failure = $state<{ message: string; plan: boolean } | null>(null);

  const steps = $derived<StepperStep[]>([
    {
      id: 'name',
      label: m.hq_wizard_step_name(),
      state: data.step === 'name' ? 'current' : 'done',
      summary: data.step === 'outlets' ? data.brand.name : null,
    },
    {
      id: 'outlets',
      label: m.hq_wizard_step_outlets(),
      state: data.step === 'outlets' ? 'current' : 'upcoming',
      summary:
        data.step === 'outlets' && data.outlets.length > 0
          ? m.hq_outlet_count({ count: String(data.outlets.length) })
          : null,
    },
    { id: 'finish', label: m.hq_wizard_step_finish(), state: 'upcoming' },
  ]);

  function problem(e: unknown) {
    const plan = e instanceof ApiError && e.status === 403 && e.code === 'FEATURE_NOT_IN_PLAN';
    failure = { message: toPresentedError(e).message, plan };
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    nameError = trimmed.length < 2 ? m.hq_wizard_name_short() : null;
    if (nameError) {
      nameInput?.focus();
      return;
    }
    busy = true;
    failure = null;
    try {
      const brand = await createDraftBrand(client, {
        name: trimmed,
        description: description.trim() || undefined,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account.brands() });
      await goto(`/franchise/new?brand=${encodeURIComponent(brand.slug)}`, { replaceState: true });
    } catch (e) {
      problem(e);
    } finally {
      busy = false;
    }
  }

  async function add(businessId: string) {
    if (data.step !== 'outlets') return;
    adding = businessId;
    failure = null;
    try {
      await addOwnedOutlet(client, data.brand.id, businessId);
      await invalidate('franchise:wizard');
    } catch (e) {
      problem(e);
    } finally {
      adding = null;
    }
  }

  async function finish() {
    if (data.step !== 'outlets') return;
    busy = true;
    failure = null;
    try {
      const brand = await completeBrand(client, data.brand.id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.account.brands() });
      toast.success(m.hq_wizard_done({ brand: brand.name }));
      await goto(`/franchise/${encodeURIComponent(brand.slug)}`, { invalidateAll: true });
    } catch (e) {
      problem(e);
      busy = false;
    }
  }

  const talkHref = $derived(
    env.PUBLIC_SUPPORT_EMAIL
      ? `mailto:${env.PUBLIC_SUPPORT_EMAIL}?subject=${encodeURIComponent(m.hq_wizard_talk_subject())}`
      : null,
  );
</script>

<svelte:head><title>{m.hq_wizard_head({ app: env.PUBLIC_APP_NAME })}</title></svelte:head>

<div class="flex flex-col gap-8">
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_wizard_title()} description={m.hq_wizard_lead()} />

  <div class="grid gap-10 lg:grid-cols-[14rem_minmax(0,1fr)]">
    <Stepper {steps} label={m.hq_wizard_steps()} />

    <div class="flex max-w-2xl min-w-0 flex-col gap-8">
      {#if failure}
        <Alert
          tone={failure.plan ? 'info' : 'destructive'}
          title={failure.plan ? m.hq_wizard_plan_title() : undefined}
        >
          {failure.plan ? m.hq_wizard_plan_body(enterpriseAnchorArgs()) : failure.message}
          {#snippet actions()}
            {#if failure?.plan}
              {#if talkHref}
                <Button size="sm" href={talkHref}>{m.hq_wizard_talk()}</Button>
              {/if}
              <Button size="sm" variant="outline" href="/dashboard/billing"
                >{m.hq_coverage_see_plans()}</Button
              >
            {/if}
          {/snippet}
        </Alert>
      {/if}

      {#if data.step === 'name'}
        {#if data.drafts.length > 0}
          <section class="flex flex-col gap-3" aria-labelledby="{uid}-drafts">
            <h2 id="{uid}-drafts" class="text-sm font-medium text-muted-foreground">
              {m.hq_wizard_resume_heading()}
            </h2>
            <ul class="flex flex-col divide-y border-y">
              {#each data.drafts as draft (draft.id)}
                <li class="flex min-h-14 items-center gap-3 py-2">
                  <BusinessMark name={draft.name} logo={draft.logo} size="sm" />
                  <span class="min-w-0 flex-1 truncate text-sm font-medium">{draft.name}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    href={`/franchise/new?brand=${encodeURIComponent(draft.slug)}`}
                    >{m.hq_wizard_resume()}</Button
                  >
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <form class="flex flex-col gap-6" onsubmit={create} novalidate>
          <Field.Root required>
            <Field.Label>{m.hq_wizard_name_label()}</Field.Label>
            <Input
              bind:ref={nameInput}
              bind:value={name}
              maxlength={100}
              autocomplete="organization"
            />
            <Field.Description>{m.hq_wizard_name_hint()}</Field.Description>
            <Field.Error message={nameError} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.hq_wizard_description_label()}</Field.Label>
            <Textarea bind:value={description} maxlength={500} rows={3} />
          </Field.Root>
          <div class="flex flex-wrap gap-3">
            <Button type="submit" loading={busy}
              >{m.hq_wizard_continue()} <Icon name="arrow-right" /></Button
            >
            <Button href="/franchise" variant="ghost">{m.common_cancel()}</Button>
          </div>
        </form>
      {:else}
        <section class="flex flex-col gap-3" aria-labelledby="{uid}-added">
          <h2 id="{uid}-added" class="text-base font-semibold text-foreground">
            {m.hq_wizard_outlets_title({ brand: data.brand.name })}
          </h2>
          <p class="text-sm leading-6 text-muted-foreground">
            {m.hq_wizard_outlets_lead({ vertical: wizardVertical })}
          </p>
          {#if data.outlets.length === 0}
            <p class="border-y py-4 text-sm text-muted-foreground">{m.hq_wizard_no_outlets()}</p>
          {:else}
            <ul class="flex flex-col divide-y border-y" data-testid="wizard-outlets">
              {#each data.outlets as o (o.id)}
                <li class="flex min-h-14 items-center gap-3 py-2">
                  <BusinessMark name={o.name} size="sm" />
                  <span class="min-w-0 flex-1 truncate text-sm font-medium">{o.name}</span>
                  {#if o.kind === 'warehouse'}<Badge tone="info">{m.hq_kind_warehouse()}</Badge
                    >{/if}
                  <Badge tone={o.coverage === 'covered' ? 'success' : 'neutral'}
                    >{o.coverage === 'covered'
                      ? m.hq_on_enterprise()
                      : m.hq_not_on_enterprise()}</Badge
                  >
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="{uid}-own">
          <h3 id="{uid}-own" class="text-sm font-medium text-foreground">
            {m.hq_wizard_add_own_title()}
          </h3>
          {#if data.candidates === null}
            <p class="text-sm text-muted-foreground">{m.hq_wizard_candidates_failed()}</p>
          {:else if data.candidates.length === 0}
            <p class="text-sm text-muted-foreground">{m.hq_wizard_no_candidates()}</p>
          {:else}
            <ul class="flex flex-col divide-y border-y">
              {#each data.candidates as b (b.id)}
                <li class="flex min-h-14 items-center gap-3 py-2">
                  <BusinessMark name={b.name} logo={b.logo} size="sm" />
                  <span class="min-w-0 flex-1 truncate text-sm">{b.name}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    loading={adding === b.id}
                    disabled={adding !== null && adding !== b.id}
                    onclick={() => add(b.id)}
                    aria-label={m.hq_wizard_add_named({ name: b.name })}>{m.hq_wizard_add()}</Button
                  >
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        <section class="flex flex-col items-start gap-3" aria-labelledby="{uid}-create">
          <h3 id="{uid}-create" class="text-sm font-medium text-foreground">
            {m.hq_wizard_create_title()}
          </h3>
          <p class="text-sm leading-6 text-muted-foreground">{m.hq_wizard_create_body()}</p>
          <Button
            variant="outline"
            href={`/business/setup?franchise=${encodeURIComponent(data.brand.id)}`}
            ><Icon name="plus" /> {m.hq_add_outlet()}</Button
          >
        </section>

        <div class="flex flex-wrap items-center gap-3 border-t pt-6">
          <Button
            onclick={finish}
            loading={busy}
            disabled={data.outlets.length === 0}
            aria-describedby={data.outlets.length === 0 ? `${uid}-finish-needs` : undefined}
            >{m.hq_wizard_finish()}</Button
          >
          {#if data.outlets.length === 0}
            <p id="{uid}-finish-needs" class="text-sm text-muted-foreground">
              {m.hq_wizard_finish_needs_outlet()}
            </p>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>
