<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button, Icon, IconButton, Img, Input, cn } from '@ocopus/ui';
  import type { LunaLocale } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { page } from '$app/state';
  import { cloudImage } from '$lib/media/image';
  import GuestLanguageSwitch from './GuestLanguageSwitch.svelte';

  /**
   * The U01 header block: the restaurant's wordmark (or logo) big on a dark,
   * rounded block, the cart pill in the business accent on the right, a status
   * line, and the search field inside the block. Dark in both themes: near
   * black in light mode, the card surface on a near-black page in dark mode.
   */
  interface Props {
    name: string;
    logo: string | null;
    /** "Open · closes 11 pm · ~25 min". */
    status?: string;
    /** The status line's dot. */
    tone?: 'open' | 'closed' | 'none';
    cartCount?: number;
    onCart?: () => void;
    /** Show the search field (menu pages). */
    search?: boolean;
    query?: string;
    back?: { href: string; label: string };
    /** Under the status line (e.g. "Your account"). */
    subtitle?: string;
    /** Beside the cart pill (the table page's "Call staff"). */
    actions?: Snippet;
    /** Opens the guest page's "About" sheet (GC2); no button without it. */
    onInfo?: () => void;
    /** The about button's name ("About The Kitchen") and its visible word ("Info"). */
    infoLabel?: string;
    infoText?: string;
    /**
     * The languages the guest may switch to (i18n PR 4); defaults to the
     * page's `guestLanguages` (the store loads put them there).
     */
    languages?: readonly LunaLocale[];
    /**
     * The guest's account (CX2, plan §5.2): their initial, linking to the
     * account, once signed in; a person mark that opens sign-in before.
     * Absent where there is no account to go to (ordering off, until CX3).
     */
    account?: { name: string | null; href: string; onSignIn: () => void };
    /** Beside the name's row, before the language (the dish page's Share). */
    lead?: Snippet;
    /** The name is the page's heading, unless the page has its own `h1` (menu, dish). */
    nameIsHeading?: boolean;
    children?: Snippet;
    class?: string;
  }

  let {
    name,
    logo,
    status,
    tone = 'none',
    cartCount = 0,
    onCart,
    search = false,
    query = $bindable(''),
    back,
    subtitle,
    actions,
    onInfo,
    infoLabel,
    infoText,
    languages,
    account,
    lead,
    nameIsHeading = true,
    children,
    class: className,
  }: Props = $props();

  /** The first letter of the guest's name, else a neutral mark. */
  const initial = (name: string) => [...name.trim()][0]?.toLocaleUpperCase() ?? '·';

  const offered = $derived(
    languages ?? (page.data.guestLanguages as readonly LunaLocale[] | undefined) ?? [],
  );
</script>

<header
  class={cn(
    'rounded-b-[2rem] bg-foreground pt-[max(1.25rem,env(safe-area-inset-top))] pb-6 text-background dark:bg-muted dark:text-foreground',
    className,
  )}
>
  <div class="mx-auto flex w-full max-w-[75rem] flex-col px-5">
    <div class="flex min-h-12 items-center gap-2">
      {#if back}
        <a
          href={back.href}
          class="-ml-2 flex print:hidden size-11 shrink-0 items-center justify-center rounded-full hover:bg-background/10 dark:hover:bg-muted"
          aria-label={back.label}
        >
          <Icon name="arrow-left" size={24} />
        </a>
      {/if}
      <div class="mr-1 flex min-w-0 flex-1 items-center gap-3">
        {#if logo}
          <Img
            image={cloudImage(logo, 'logo')}
            loading="eager"
            class="size-10 shrink-0 rounded-xl bg-background/10 object-cover"
          />
        {/if}
        <svelte:element
          this={subtitle || !nameIsHeading ? 'p' : 'h1'}
          class="truncate font-heading text-[1.625rem] leading-8 font-semibold tracking-[-0.02em]"
        >
          {name}
        </svelte:element>
      </div>
      <div class="contents print:hidden">
      {@render lead?.()}
      <GuestLanguageSwitch languages={offered} />
      {@render actions?.()}
      {#if account}
        {#if account.name !== null}
          <Button
            href={account.href}
            variant="ghost"
            aria-label={m.store_account_open()}
            data-testid="guest-account"
            class="size-11 shrink-0 rounded-full bg-background/10 p-0 text-base font-semibold text-background hover:bg-background/20 hover:text-background dark:bg-background/40 dark:text-foreground dark:hover:bg-background/60"
          >
            <span aria-hidden="true">{initial(account.name)}</span>
          </Button>
        {:else}
          <IconButton
            label={m.store_account_sign_in()}
            icon="profile"
            variant="ghost"
            data-testid="guest-account"
            class="size-11 shrink-0 rounded-full text-background/85 hover:bg-background/10 hover:text-background dark:text-muted-foreground dark:hover:bg-background/40 dark:hover:text-foreground"
            onclick={account.onSignIn}
          />
        {/if}
      {/if}
      {#if onCart}
        <IconButton
          label={cartCount > 0
            ? m.store_cart_label_count({ count: cartCount })
            : m.store_cart_label()}
          data-cart-pill
          variant="primary"
          class="h-11 w-auto min-w-11 gap-1.5 rounded-xl px-3 font-semibold"
          onclick={onCart}
        >
          <Icon name="cart" size={20} />
          {#if cartCount > 0}<span class="tabular-nums">{cartCount}</span>{/if}
        </IconButton>
      {/if}
      </div>
    </div>

    {#if status}
      <p class="mt-1 flex items-center gap-2 text-sm text-background/70 dark:text-muted-foreground">
        {#if tone !== 'none'}
          <span
            class={cn(
              'size-2 shrink-0 rounded-full',
              tone === 'open' ? 'bg-success' : 'bg-warning',
            )}
            aria-hidden="true"
          ></span>
        {/if}
        <span class={onInfo ? 'min-w-0 truncate' : undefined}>{status}</span>
        {#if onInfo && infoLabel}
          <!-- The About sheet (GC2): on the status line, so the name keeps its width. -->
          <Button
            variant="ghost"
            size="sm"
            aria-label={infoLabel}
            class="-my-2 -mr-2.5 ml-auto shrink-0 gap-1.5 rounded-full px-2.5 text-background/80 hover:bg-background/10 hover:text-background dark:text-muted-foreground dark:hover:bg-background/40 dark:hover:text-foreground"
            onclick={onInfo}
          >
            <Icon name="info" size={16} />
            {infoText}
          </Button>
        {/if}
      </p>
    {/if}
    {#if subtitle}
      <h1 class="mt-3 text-xl font-semibold">{subtitle}</h1>
    {/if}

    {#if search}
      <div class="relative mt-4 print:hidden">
        <Icon
          name="search"
          size={20}
          class="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-background/60 dark:text-muted-foreground"
        />
        <Input
          type="search"
          bind:value={query}
          aria-label={m.store_search_label()}
          placeholder={m.store_search_placeholder()}
          class="h-12 rounded-2xl border-transparent bg-background/10 pl-11 text-base text-background shadow-none placeholder:text-background/55 focus-visible:bg-background/15 dark:bg-background/60 dark:text-foreground dark:placeholder:text-muted-foreground"
        />
      </div>
    {/if}
    {@render children?.()}
  </div>
</header>
