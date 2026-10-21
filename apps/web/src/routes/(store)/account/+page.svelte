<script lang="ts">
  import { goto } from '$app/navigation';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import AccountProfile from '$lib/store/account/AccountProfile.svelte';
  import { ACCOUNT_SECTIONS } from '$lib/store/account/nav';
  import { signOutCustomer } from '$lib/store/customer.svelte';

  /**
   * The account's overview (CX3): who is signed in, the pending-deletion
   * notice, and on phones the list of the account's pages (the rail shows
   * them from 768 px). Sign out at the end.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  async function signOut() {
    await signOutCustomer();
    await goto(storePath('/hub'));
  }
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_account_open(), name: appName })}</title></svelte:head>

<h1 class="font-heading text-[1.875rem] leading-tight font-semibold tracking-[-0.02em]">
  {m.store_account_open()}
</h1>

<AccountProfile class="mt-6" />

<ul class="mt-8 divide-y divide-border border-y border-border md:hidden" data-testid="account-sections">
  {#each ACCOUNT_SECTIONS.slice(1) as s (s.id)}
    <li>
      <a
        href={s.path}
        class="-mx-2 flex min-h-16 items-center gap-4 rounded-2xl px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon name={s.icon} size={24} class="shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{s.label()}</span>
          <span class="block truncate text-sm text-muted-foreground">{s.hint()}</span>
        </span>
        <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
      </a>
    </li>
  {/each}
</ul>

<Button variant="outline" class="mt-8 h-12 rounded-full px-6" onclick={signOut}>
  <Icon name="logout" size={20} />
  {m.store_account_sign_out()}
</Button>
