<script lang="ts">
  import {
    acknowledgeNotice,
    fetchNoticeStatus,
    queryKeys,
    safeReturnTo,
    toPresentedError,
    type PresentedError,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Checkbox, ErrorState, Field, Skeleton } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient, signOutEverywhere } from '$lib/session/staff';
  import AppFrame from '$lib/shell/AppFrame.svelte';
  import Brand from '$lib/shell/Brand.svelte';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { productAnalytics, track } from '$lib/analytics/gate';
  import type { PageProps } from './$types';

  // Compliance PR-5 (PRD 01 AUTH-FR-30): held here until the current privacy
  // notice is acknowledged. Running the account rests on our contract with
  // the user, so this is an acknowledgement of a notice, not a consent;
  // marketing and usage analytics (2.1) are the optional choices here and
  // stay withdrawable. The assistant asks separately, per business, before
  // its first question.
  let { data }: PageProps = $props();
  const env = publicEnv();
  const appName = env.PUBLIC_APP_NAME;
  const contact = env.PUBLIC_SUPPORT_EMAIL;
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const status = createQuery(() => ({
    queryKey: queryKeys.account.notice(),
    queryFn: () => fetchNoticeStatus(client),
    staleTime: 0,
  }));

  let marketing = $state<boolean | null>(null);
  const marketingValue = $derived(marketing ?? status.data?.optional.marketing ?? false);
  // Usage analytics (notice 2.1, PostHog plan): off unless already given.
  let analytics = $state<boolean | null>(null);
  const analyticsValue = $derived(analytics ?? status.data?.optional.analytics ?? false);
  let saving = $state(false);
  let signingOut = $state(false);
  let failure = $state<PresentedError | null>(null);
  const updated = $derived(!!status.data?.acknowledgedVersion);

  async function acknowledge() {
    if (!status.data) return;
    saving = true;
    failure = null;
    try {
      await acknowledgeNotice(client, {
        version: status.data.currentVersion,
        marketing: marketingValue,
        analytics: analyticsValue,
      });
      // Product analytics follows the choice at once (PostHog plan PR 3).
      productAnalytics.setConsent(analyticsValue);
      if (analyticsValue) track('consent_changed', { type: 'analytics', granted: true });
      await goto(safeReturnTo(page.url.searchParams.get('returnTo')), {
        invalidateAll: true,
        replaceState: true,
      });
    } catch (error) {
      failure = toPresentedError(error);
      // The notice changed while this screen was open: show the new one.
      if ((error as { code?: string }).code === 'NOTICE_VERSION_STALE') {
        await queryClient.invalidateQueries({ queryKey: queryKeys.account.notice() });
      }
      saving = false;
    }
  }

  async function signOut() {
    signingOut = true;
    await signOutEverywhere(queryClient).catch(() => (signingOut = false));
  }

  // Message functions, called in the markup so a language switch re-renders them.
  const POINTS: { id: string; title: () => string; body: () => string }[] = [
    { id: 'keep', title: m.privacy_consent_keep_title, body: m.privacy_consent_keep_body },
    { id: 'why', title: m.privacy_consent_why_title, body: m.privacy_consent_why_body },
    { id: 'who', title: m.privacy_consent_who_title, body: m.privacy_consent_who_body },
    { id: 'rights', title: m.privacy_consent_rights_title, body: m.privacy_consent_rights_body },
  ];
</script>

<svelte:head><title>{m.privacy_consent_head_title({ app: appName })}</title></svelte:head>

<AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
  <Brand name={appName} />
  <main class="flex flex-1 items-start justify-center pt-10 sm:pt-14">
    <section aria-labelledby="consent-title" class="flex w-full max-w-lg flex-col">
      <div class="flex flex-col gap-2">
        <h1 id="consent-title" class="text-2xl font-semibold tracking-tight text-foreground">
          {updated ? m.privacy_consent_title_changed() : m.privacy_consent_title()}
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          <RichText text={m.privacy_consent_intro({ notice: slot('notice') })}
            >{#snippet part()}<a
                href="/privacy"
                class="font-medium text-primary underline-offset-4 hover:underline"
                >{m.privacy_consent_notice_link()}</a
              >{/snippet}</RichText
          >
        </p>
      </div>

      <dl class="mt-6 flex flex-col divide-y border-y">
        {#each POINTS as point (point.id)}
          <div class="flex flex-col gap-1 py-3">
            <dt class="text-sm font-medium text-foreground">{point.title()}</dt>
            <dd class="text-sm leading-6 text-muted-foreground">{point.body()}</dd>
          </div>
        {/each}
        <div class="flex flex-col gap-1 py-3">
          <dt class="text-sm font-medium text-foreground">{m.privacy_consent_questions_title()}</dt>
          <dd class="text-sm leading-6 text-muted-foreground">
            {#if contact}
              <RichText text={m.privacy_consent_write_to({ email: slot('email') })}
                >{#snippet part()}<a
                    href={`mailto:${contact}`}
                    class="font-medium text-primary underline-offset-4 hover:underline">{contact}</a
                  >{/snippet}</RichText
              >
            {:else}
              {m.privacy_consent_write()}
            {/if}
            {m.privacy_consent_reply()}
          </dd>
        </div>
      </dl>

      <div class="flex flex-col gap-4 py-6">
        {#if failure}<Alert tone="destructive">{failure.message}</Alert>{/if}
        {#if status.isPending}
          <div class="flex items-center gap-3" aria-busy="true" aria-label={m.common_loading()}>
            <Skeleton class="size-4 rounded" /><Skeleton class="h-4 w-64" />
          </div>
        {:else if status.isError}
          <ErrorState
            level={3}
            title={m.privacy_consent_load_failed()}
            message={toPresentedError(status.error).message}
            onRetry={() => status.refetch()}
            retrying={status.isFetching}
          />
        {:else}
          <Field.Root orientation="horizontal">
            <Checkbox
              bind:checked={() => marketingValue, (v) => (marketing = v)}
              name="marketing"
            />
            <Field.Label class="font-normal">
              {m.privacy_consent_marketing()}
            </Field.Label>
          </Field.Root>
          <Field.Root orientation="horizontal">
            <Checkbox
              bind:checked={() => analyticsValue, (v) => (analytics = v)}
              name="analytics"
            />
            <Field.Label class="font-normal">
              {m.privacy_consent_analytics()}
            </Field.Label>
          </Field.Root>
        {/if}
        <p class="text-xs leading-5 text-muted-foreground">
          {m.privacy_consent_signed_in({ email: data.user.email })}
        </p>
      </div>

      <div class="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Button variant="ghost" loading={signingOut} onclick={signOut}
          >{m.privacy_consent_sign_out()}</Button
        >
        <Button loading={saving} disabled={!status.data} onclick={acknowledge}>
          {saving ? m.common_saving() : m.privacy_consent_continue()}
        </Button>
      </div>
    </section>
  </main>
</AppFrame>
