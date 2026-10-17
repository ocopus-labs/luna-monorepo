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
  import type { PageProps } from './$types';

  // Compliance PR-5 (PRD 01 AUTH-FR-30): held here until the current privacy
  // notice is acknowledged. Running the account rests on our contract with
  // the user, so this is an acknowledgement of a notice, not a consent;
  // marketing is the one optional choice here and stays withdrawable. The
  // assistant asks separately, per business, before its first question.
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
      });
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

  const POINTS: { title: string; body: string }[] = [
    {
      title: 'What we keep',
      body: 'Your name, email, sign-in details and the devices you use; the business data you enter; and, on a device you sell from offline, unsent sales and a scrambled (hashed) device PIN.',
    },
    {
      title: 'Why',
      body: 'To run the service you signed up for (orders, bills, GST and reports), to keep accounts secure, and to keep the records tax law requires.',
    },
    {
      title: 'Who else handles it',
      body: 'Hosting, email, payments, push notifications and, if a business turns it on, the assistant’s model provider. The full notice lists each one and where it is.',
    },
    {
      title: 'Your rights',
      body: 'See, correct, export or delete your account data in Account › Privacy, withdraw optional choices at any time, and name someone to act for you.',
    },
  ];
</script>

<svelte:head><title>Privacy notice · {appName}</title></svelte:head>

<AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
  <Brand name={appName} />
  <main class="flex flex-1 items-start justify-center pt-10 sm:pt-14">
    <section aria-labelledby="consent-title" class="flex w-full max-w-lg flex-col">
      <div class="flex flex-col gap-2">
        <h1 id="consent-title" class="text-2xl font-semibold tracking-tight text-foreground">
          {updated ? 'Our privacy notice has changed' : 'How we handle your data'}
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          Please read this before you continue. It is a short version of our
          <a href="/privacy" class="font-medium text-primary underline-offset-4 hover:underline"
            >privacy notice</a
          >.
        </p>
      </div>

      <dl class="mt-6 flex flex-col divide-y border-y">
        {#each POINTS as point (point.title)}
          <div class="flex flex-col gap-1 py-3">
            <dt class="text-sm font-medium text-foreground">{point.title}</dt>
            <dd class="text-sm leading-6 text-muted-foreground">{point.body}</dd>
          </div>
        {/each}
        <div class="flex flex-col gap-1 py-3">
          <dt class="text-sm font-medium text-foreground">Questions or complaints</dt>
          <dd class="text-sm leading-6 text-muted-foreground">
            {#if contact}
              Write to our Grievance Officer at
              <a
                href={`mailto:${contact}`}
                class="font-medium text-primary underline-offset-4 hover:underline">{contact}</a
              >.
            {:else}
              Write to our Grievance Officer.
            {/if}
            We reply within 30 days. If you are not satisfied, you can complain to the Data Protection
            Board of India. This notice is available in Hindi on request.
          </dd>
        </div>
      </dl>

      <div class="flex flex-col gap-4 py-6">
        {#if failure}<Alert tone="destructive">{failure.message}</Alert>{/if}
        {#if status.isPending}
          <div class="flex items-center gap-3" aria-busy="true" aria-label="Loading">
            <Skeleton class="size-4 rounded" /><Skeleton class="h-4 w-64" />
          </div>
        {:else if status.isError}
          <ErrorState
            level={3}
            title="Couldn’t load the notice"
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
              Also send me product news, about once a month (optional)
            </Field.Label>
          </Field.Root>
        {/if}
        <p class="text-xs leading-5 text-muted-foreground">
          Signed in as {data.user.email}. The assistant asks separately, in each business, before
          your first question. You can change optional choices any time in Account › Privacy.
        </p>
      </div>

      <div class="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Button variant="ghost" loading={signingOut} onclick={signOut}>Sign out</Button>
        <Button loading={saving} disabled={!status.data} onclick={acknowledge}>
          {saving ? 'Saving…' : 'I’ve read this, continue'}
        </Button>
      </div>
    </section>
  </main>
</AppFrame>
