<script lang="ts">
  import type { Snippet } from 'svelte';
  import { LUNA_LOCALES } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Skeleton, cn } from '@ocopus/ui';
  import Brand from '$lib/shell/Brand.svelte';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import GuestLanguageSwitch from './GuestLanguageSwitch.svelte';
  import { customer } from './customer.svelte';
  import { initialOf } from './order-words';

  /**
   * The customer app's own header (CX3, consumer-pages-plan v2 §5.2): the
   * hub and the account are Luna's pages, not a business's, so a plain light
   * bar with the Luna logo (to the hub), the language switch (every launch
   * language: there is no business to limit them) and the guest's initial
   * (to the account) or Sign in. No business accent here.
   */
  interface Props {
    /** Beside the logo (the account's back link on phones). */
    leading?: Snippet;
    class?: string;
  }

  let { leading, class: className }: Props = $props();

  const appName = publicEnv().PUBLIC_APP_NAME;
  const name = $derived(customer.user ? customer.user.name || customer.user.email || '' : null);
</script>

<header
  class={cn(
    'sticky top-0 z-30 border-b border-border bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur-sm print:hidden',
    className,
  )}
>
  <div class="mx-auto flex h-16 w-full max-w-[72rem] items-center gap-2 px-5">
    {@render leading?.()}
    <a
      href={storePath('/hub')}
      class="-ml-1 flex min-h-11 items-center rounded-lg px-1 focus-visible:outline-2 focus-visible:outline-ring"
      aria-label={m.store_hub_home_label({ name: appName })}
    >
      <Brand name={appName} />
    </a>
    <div class="ml-auto flex items-center gap-1">
      <GuestLanguageSwitch languages={LUNA_LOCALES} tone="light" />
      {#if customer.resolved}
        {#if name !== null}
          <Button
            href={storePath('/account')}
            variant="ghost"
            aria-label={m.store_account_open()}
            data-testid="guest-account"
            class="size-11 shrink-0 rounded-full bg-muted p-0 text-base font-semibold text-foreground hover:bg-border"
          >
            <span aria-hidden="true">{initialOf(name)}</span>
          </Button>
        {:else}
          <Button
            variant="outline"
            size="sm"
            data-testid="guest-account"
            class="h-10 rounded-full px-4"
            onclick={() => (customer.signInOpen = true)}
          >
            {m.store_account_sign_in()}
          </Button>
        {/if}
      {:else}
        <!-- Same footprint while the session check runs: no jump. -->
        <Skeleton class="size-11 rounded-full" />
      {/if}
    </div>
  </div>
</header>
