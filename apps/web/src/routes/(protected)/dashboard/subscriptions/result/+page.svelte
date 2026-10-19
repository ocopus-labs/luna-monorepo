<script lang="ts">
  import {
    RESULT_POLL_BUDGET_MS,
    billingKeys,
    billingTargetKey,
    browserStorage,
    businessResultOutcome,
    fetchAccountBilling,
    fetchBusinessBilling,
    readStored,
    removeStored,
    resultPollDelay,
    type BusinessBilling,
    type BusinessResultOutcome,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, Icon, Progress, Spinner } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { billingDate } from '$lib/billing/copy';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';

  // pa23 (PRD 18 BIL-FR-08, per business): confirm from this business's own
  // plan, uncached, with backoff for up to 2 minutes. Success only when it
  // shows the target plan; running out of time is "still processing", never
  // "cancelled".
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const params = page.url.searchParams;
  const businessId = params.get('business');
  const dodoStatus = params.get('status');
  const from = params.get('from');

  // The business's name and its billing page, from the owner's list.
  const account = createQuery(() => ({
    queryKey: billingKeys.account(),
    queryFn: () => fetchAccountBilling(client),
    enabled: !!businessId,
  }));
  const row = $derived(account.data?.businesses.find((b) => b.businessId === businessId) ?? null);
  const billingHref = $derived(
    row ? `${tenantBase(row.type, row.slug)}/settings/billing` : '/dashboard/billing',
  );
  const businessName = $derived(row?.name ?? m.billing_move_this_business());

  let target = $state<string | null>(params.get('plan'));
  let outcome = $state<BusinessResultOutcome>({ kind: 'pending' });
  let elapsed = $state(0);
  let checking = $state(false);
  let offline = $state(false);
  /** A 4xx (not this business's owner, unknown business): stop, say why. */
  let failure = $state<string | null>(null);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = 0;
  let attempt = 0;
  let stopped = false;

  async function check(): Promise<void> {
    if (!businessId) return;
    checking = true;
    let billing: BusinessBilling | null;
    try {
      billing = await fetchBusinessBilling(client, businessId);
    } catch (error) {
      const presented = toPresentedError(error);
      const status = presented.status ?? 0;
      if (status >= 400 && status < 500 && status !== 429) {
        stopped = true;
        checking = false;
        failure = presented.message;
        return;
      }
      billing = null;
    }
    checking = false;
    elapsed = Date.now() - started;
    outcome = businessResultOutcome({
      billing,
      target,
      dodoStatus,
      elapsedMs: elapsed,
      budgetMs: RESULT_POLL_BUDGET_MS,
    });
    if (outcome.kind === 'confirmed' || outcome.kind === 'scheduled') await confirmed();
  }

  async function confirmed() {
    if (businessId) removeStored(browserStorage(), billingTargetKey(businessId), data.user.id);
    await queryClient.invalidateQueries({ queryKey: billingKeys.account() });
    if (businessId) await queryClient.invalidateQueries({ queryKey: billingKeys.all(businessId) });
    await invalidateAll();
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped || outcome.kind !== 'pending') return;
    if (!navigator.onLine) {
      offline = true;
      return;
    }
    timer = setTimeout(async () => {
      await check();
      attempt += 1;
      schedule();
    }, resultPollDelay(attempt));
  }

  async function restart() {
    started = Date.now();
    attempt = 0;
    outcome = { kind: 'pending' };
    await check();
    schedule();
  }

  $effect(() => {
    if (!businessId) return;
    target ??=
      readStored<{ slug: string }>(browserStorage(), billingTargetKey(businessId), data.user.id)
        ?.slug ?? null;
    started = Date.now();
    void check().then(schedule);
    const online = () => {
      offline = false;
      schedule();
    };
    window.addEventListener('online', online);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  });

  const waited = $derived(Math.min(elapsed, RESULT_POLL_BUDGET_MS));
</script>

<svelte:head><title>{m.billing_result_title()} · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#snippet mark(
  tone: 'muted' | 'success' | 'destructive' | 'warning',
  icon: 'check-circle' | 'error' | 'minus-circle' | 'waiting' | null,
)}
  <span
    class="flex size-12 items-center justify-center rounded-xl {tone === 'success'
      ? 'bg-success-soft text-success-soft-foreground'
      : tone === 'destructive'
        ? 'bg-destructive-soft text-destructive-soft-foreground'
        : tone === 'warning'
          ? 'bg-warning-soft text-warning-soft-foreground'
          : 'bg-muted text-muted-foreground'}"
    aria-hidden="true"
  >
    {#if icon}<Icon name={icon} variant="duotone" size={24} />{:else}<Spinner />{/if}
  </span>
{/snippet}

{#snippet heading(title: string, body: string)}
  <div class="flex flex-col gap-2">
    <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
      {title}
    </h1>
    <p class="text-sm leading-6 text-pretty text-muted-foreground">{body}</p>
  </div>
{/snippet}

<div class="flex flex-1 items-start justify-center pt-6 sm:items-center sm:pt-0">
  <section
    class="flex w-full max-w-md flex-col items-start gap-5"
    aria-labelledby="result-title"
    aria-live="polite"
  >
    {#if !businessId}
      {@render mark('muted', 'minus-circle')}
      {@render heading(m.billing_result_which(), m.billing_result_which_body())}
      <Button href="/dashboard/billing">{m.billing_result_see_plans()}</Button>
    {:else if failure}
      {@render mark('muted', 'minus-circle')}
      {@render heading(m.billing_result_cant_show(), failure)}
      <Button href="/dashboard/billing">{m.billing_result_see_plans()}</Button>
    {:else if outcome.kind === 'pending'}
      {@render mark('muted', null)}
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          {m.billing_result_confirming({ business: businessName })}
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          {from === 'change' ? m.billing_result_change_wait() : m.billing_result_payment_wait()}
          {#if offline}
            {m.billing_result_offline()}{/if}
        </p>
      </div>
      <Progress
        hatched
        value={waited}
        max={RESULT_POLL_BUDGET_MS}
        label={m.billing_result_waiting()}
        valueText={m.billing_result_checked({ seconds: Math.round(waited / 1000) })}
      />
    {:else if outcome.kind === 'confirmed'}
      {@render mark('success', 'check-circle')}
      {@render heading(
        m.billing_result_on_plan({ business: businessName, plan: outcome.planName }),
        m.billing_result_live(),
      )}
      <div class="flex flex-wrap gap-2">
        <Button href={row ? tenantBase(row.type, row.slug) : '/dashboard'}
          >{m.billing_result_open({
            name: row ? row.name : m.billing_result_your_businesses(),
          })}</Button
        >
        <Button href={billingHref} variant="outline">{m.billing_result_see_billing()}</Button>
      </div>
    {:else if outcome.kind === 'scheduled'}
      {@render mark('success', 'check-circle')}
      {@render heading(
        m.billing_page_autopay_approved(),
        m.billing_result_trial_until({
          business: businessName,
          date: outcome.firstChargeAt
            ? billingDate(outcome.firstChargeAt)
            : m.billing_result_trial_ends(),
        }),
      )}
      <div class="flex flex-wrap gap-2">
        <Button href={row ? tenantBase(row.type, row.slug) : '/dashboard'}
          >{m.billing_result_open({
            name: row ? row.name : m.billing_result_your_businesses(),
          })}</Button
        >
        <Button href={billingHref} variant="outline">{m.billing_result_see_billing()}</Button>
      </div>
    {:else if outcome.kind === 'payment-failed'}
      {@render mark('destructive', 'error')}
      {@render heading(
        m.billing_result_failed(),
        m.billing_result_failed_body({ business: businessName }),
      )}
      <div class="flex flex-wrap gap-2">
        <Button href={billingHref}>{m.billing_result_back_billing()}</Button>
        <Button href="mailto:{env.PUBLIC_SUPPORT_EMAIL}" variant="ghost"
          >{m.billing_result_contact()}</Button
        >
      </div>
    {:else if outcome.kind === 'cancelled'}
      {@render mark('muted', 'minus-circle')}
      {@render heading(
        m.billing_result_cancelled(),
        m.billing_result_cancelled_body({ business: businessName }),
      )}
      <div class="flex flex-wrap gap-2">
        <Button href="{billingHref}#plans">{m.billing_result_back_plans()}</Button>
        <Button href="/dashboard" variant="ghost">{m.billing_result_businesses()}</Button>
      </div>
    {:else}
      {@render mark('warning', 'waiting')}
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          {m.billing_result_processing()}
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          <RichText
            text={m.billing_result_processing_body({
              business: businessName,
              email: slot('email'),
            })}
            >{#snippet part()}<a
                class="font-medium text-primary underline-offset-4 hover:underline"
                href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
              >{/snippet}</RichText
          >
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button loading={checking} onclick={restart}
          ><Icon name="refresh" size={16} /> {m.billing_result_check_again()}</Button
        >
        <Button href={billingHref} variant="outline">{m.billing_result_back_billing()}</Button>
      </div>
    {/if}
  </section>
</div>
