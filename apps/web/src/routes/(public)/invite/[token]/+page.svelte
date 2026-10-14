<script lang="ts">
  import {
    ApiError,
    acceptInvitation,
    createStaffClient,
    fetchInvitationPreview,
    formatDateKey,
    dateKey,
    type InvitationPreview,
    type StaffSession,
  } from '@ocopus/client-core';
  import { Alert, Button, Icon, Skeleton } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { browserStaffAuth } from '$lib/session/staff';
  import { apiFetch, bearerTransport } from '$lib/session/transport';
  import { teamErrorMessage } from '$lib/team/errors';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * The invitation link (team-brief §5.4, §9; BE-TEAM-06, D3). Public: the
   * token is the credential, and the server load never reads a session. In
   * the browser it shows who invited you to what, then:
   *  - signed out → sign in or create an account with the email prefilled,
   *    coming back here after;
   *  - signed in as the invited email → Join;
   *  - signed in as someone else → say so, and offer to switch account.
   * Expired, cancelled and already-used links each say what to do.
   * The app ships this page too (NAT-04): an invite link opens in the app.
   */
  const env = publicEnv();
  const appName = env.PUBLIC_APP_NAME;
  const token = $derived(page.params.token ?? '');
  // No redirect on 401 here: a signed-out visitor is a normal state of this page.
  // In the app (NAT-04) it goes through the device-bound bearer session.
  const client = createStaffClient({ baseUrl: env.PUBLIC_API_BASE, fetch: apiFetch() });
  const auth = browserStaffAuth();

  let preview = $state<InvitationPreview | null>(null);
  let loadError = $state<{ code: string | null; message: string } | null>(null);
  let session = $state<StaffSession | null>(null);
  let loading = $state(true);
  /** The session check failed: don't guess "signed out". */
  let sessionUnknown = $state(false);
  let busy = $state(false);
  let acceptError = $state<string | null>(null);

  $effect(() => {
    void load(token);
  });

  async function load(t: string) {
    loading = true;
    loadError = null;
    try {
      const [p, s] = await Promise.all([
        fetchInvitationPreview(client, t),
        auth.getSession().then(
          (v) => ({ ok: true as const, v }),
          () => ({ ok: false as const, v: null }),
        ),
      ]);
      preview = p;
      session = s.v;
      sessionUnknown = !s.ok;
    } catch (failure) {
      loadError = {
        code: failure instanceof ApiError ? (failure.code ?? null) : null,
        message: teamErrorMessage(failure),
      };
    } finally {
      loading = false;
    }
  }

  const here = $derived(`/invite/${encodeURIComponent(token)}`);
  const signedInEmail = $derived(session?.user.email?.toLowerCase() ?? null);
  const matches = $derived(!!preview?.email && signedInEmail === preview.email.toLowerCase());
  const loginHref = $derived(
    `/login?returnTo=${encodeURIComponent(here)}${preview?.email ? `&email=${encodeURIComponent(preview.email)}` : ''}`,
  );
  const registerHref = $derived(
    `/register?returnTo=${encodeURIComponent(here)}${preview?.email ? `&email=${encodeURIComponent(preview.email)}` : ''}`,
  );
  const expires = $derived(preview ? formatDateKey(dateKey(preview.expiresAt)) : '');
  /** "as staff", "as a manager", "as an accountant". */
  const asRole = $derived.by(() => {
    if (!preview) return '';
    const word = preview.roleLabel.toLowerCase();
    if (word === 'staff') return 'staff';
    return `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;
  });

  async function join() {
    if (busy) return;
    busy = true;
    acceptError = null;
    try {
      const res = await acceptInvitation(client, token);
      await goto(`${tenantBase(res.business.type, res.business.slug)}/dashboard`, { invalidateAll: true });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        session = null;
        acceptError = 'Your session ended. Sign in again to join.';
      } else if (failure instanceof ApiError && failure.code === 'INVITATION_EMAIL_UNVERIFIED') {
        acceptError = 'Verify your email address first, then come back to this link.';
      } else if (failure instanceof ApiError && failure.code === 'TEAM_ALREADY_MEMBER') {
        acceptError = 'You’re already on this team. Open it from your businesses.';
      } else {
        acceptError = teamErrorMessage(failure);
      }
      await load(token);
    } finally {
      busy = false;
    }
  }

  async function switchAccount() {
    busy = true;
    try {
      await auth.signOut();
    } finally {
      // The app's keystore token goes with the session (bearer mode).
      await bearerTransport()?.forgetSession();
      busy = false;
      window.location.assign(loginHref);
    }
  }
</script>

<svelte:head><title>Join {preview?.business.name ?? 'a team'} · {appName}</title></svelte:head>

<div class="min-h-dvh bg-canvas sm:p-3">
  <div class="mx-auto flex min-h-dvh max-w-xl flex-col bg-background px-6 pt-6 pb-8 sm:min-h-[calc(100dvh-1.5rem)] sm:rounded-[1.25rem] sm:px-10 sm:pt-8 sm:shadow-xs">
    <a href="/" class="-m-1 self-start rounded-lg p-1" aria-label="{appName} home">
      <Brand name={appName} />
    </a>
    <main class="flex flex-1 items-start justify-center pt-14 pb-10 sm:items-center sm:pt-10">
      <div class="flex w-full max-w-[400px] flex-col gap-6">
        {#if loading}
          <div aria-busy="true" class="flex flex-col gap-4">
            <span class="sr-only">Opening the invitation…</span>
            <Skeleton class="size-12 rounded-2xl" />
            <Skeleton class="h-8 w-72" />
            <Skeleton class="h-4 w-full" />
            <Skeleton class="h-4 w-56" />
            <Skeleton class="mt-4 h-12 w-full rounded-lg" />
          </div>
        {:else if loadError || !preview}
          <div class="flex flex-col gap-3">
            <span class="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground" aria-hidden="true"><Icon name="not-found" size={24} variant="duotone" /></span>
            <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">This link doesn’t work</h1>
            <p class="text-sm leading-6 text-muted-foreground">
              {loadError?.code === 'INVITATION_NOT_FOUND'
                ? 'It may have been replaced by a newer invitation. Use the latest email, or ask the person who invited you to send it again.'
                : loadError?.message}
            </p>
            {#if loadError?.code !== 'INVITATION_NOT_FOUND'}
              <Button variant="outline" class="self-start" onclick={() => load(token)}>Try again</Button>
            {/if}
          </div>
        {:else}
          {@const pending = preview.status === 'pending'}
          <div class="flex flex-col gap-3">
            {#if preview.business.logo}
              <BusinessMark name={preview.business.name} logo={preview.business.logo} size="lg" class="rounded-2xl" />
            {:else}
              <span class="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary" aria-hidden="true">
                <Icon name="team" size={24} variant="duotone" />
              </span>
            {/if}
            {#if pending}
              <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-balance text-foreground">
                Join {preview.business.name}
              </h1>
              <p class="text-sm leading-6 text-muted-foreground">
                {preview.inviterName ?? 'The team'} invited you to join as
                <span class="font-medium text-foreground">{asRole}</span>.
                The invitation is for <span class="font-medium text-foreground">{preview.email}</span> and works until {expires}.
              </p>
            {:else if preview.status === 'expired'}
              <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">This invitation has expired</h1>
              <p class="text-sm leading-6 text-muted-foreground">Invitations to {preview.business.name} last 7 days. Ask the person who invited you to send a new one.</p>
            {:else if preview.status === 'cancelled'}
              <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">This invitation was cancelled</h1>
              <p class="text-sm leading-6 text-muted-foreground">{preview.business.name} cancelled it. If that’s a mistake, ask them to invite you again.</p>
            {:else}
              <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">Already accepted</h1>
              <p class="text-sm leading-6 text-muted-foreground">This invitation to {preview.business.name} has been used. Sign in to open the business.</p>
            {/if}
          </div>

          {#if acceptError}<Alert tone="destructive">{acceptError}</Alert>{/if}
          {#if sessionUnknown}
            <Alert tone="warning" title="Couldn’t check whether you’re signed in">
              {#snippet actions()}<Button variant="outline" size="sm" onclick={() => load(token)}>Try again</Button>{/snippet}
            </Alert>
          {/if}

          {#if pending}
            {#if sessionUnknown}
              <!-- Wait for a known session state before offering anything. -->
            {:else if !session}
              <div class="flex flex-col gap-3">
                <Button href={registerHref} size="lg" block>Create an account</Button>
                <Button href={loginHref} variant="outline" size="lg" block>I already have an account</Button>
                <p class="text-[0.8125rem] text-muted-foreground">Use {preview.email}. You’ll come back here to join.</p>
              </div>
            {:else if matches}
              <div class="flex flex-col gap-3">
                <Button size="lg" block loading={busy} onclick={join}>Join {preview.business.name}</Button>
                <p class="text-[0.8125rem] text-muted-foreground">Signed in as {session.user.email}.</p>
              </div>
            {:else}
              <Alert tone="warning" title="You’re signed in as {session.user.email}">
                This invitation is for {preview.email}. Sign in with that email to join.
              </Alert>
              <Button variant="outline" size="lg" block loading={busy} onclick={switchAccount}>Switch account</Button>
            {/if}
          {:else if !session}
            <Button href="/login" variant="outline" size="lg" block>Sign in</Button>
          {:else}
            <Button href="/dashboard" variant="outline" size="lg" block>Go to your businesses</Button>
          {/if}
        {/if}
      </div>
    </main>
  </div>
</div>
