<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { BrandSummary } from '@ocopus/client-core';
  import { Avatar, Button, ConfirmDialog, DropdownMenu, Icon, cn, toast } from '@ocopus/ui';
  import { offlineOutbox } from '$lib/offline/outbox.svelte';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { cloudImage } from '$lib/media/image';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { goto } from '$app/navigation';
  import { signOutEverywhere } from '$lib/session/staff';
  import { toggleTheme } from '$lib/shell/theme';
  import { currentInstallAction, startInstall } from '$lib/pwa/install.svelte';
  import {
    chooseLanguage,
    currentLanguageChoice,
    languageOptions,
  } from '$lib/account/language.svelte';
  import { currentHelpLinks, helpIcon, helpLabel, openHelpLink } from './help-links';

  interface Props {
    user: { name: string; email: string; image?: string | null };
    /** The caller's role in the current business, when inside one. */
    roleLabel?: string | null;
    /** Full-width trigger with name and email, for the account rail footer. */
    wide?: boolean;
    /** Avatar only (the till's top bar on smaller screens). */
    compact?: boolean;
    /** RE-11: the brands whose HQ this person belongs to, one tap away. */
    brands?: readonly BrandSummary[] | null;
    /** RE-11: Settings › Features, when the Assistant is off and this person can turn it on. */
    assistantHref?: string | null;
  }

  let {
    user,
    roleLabel = null,
    wide = false,
    compact = false,
    brands = null,
    assistantHref = null,
  }: Props = $props();
  // CQ-10: guides, FAQ, contact and support email, from the deployment's env.
  const helpLinks = currentHelpLinks();
  const queryClient = useQueryClient();
  const displayName = $derived(user.name || user.email);
  let signingOut = $state(false);
  // Install (pwa-brief §5.1): hidden once installed or where the browser can't.
  const install = $derived(currentInstallAction());

  // Unsent sales on this till (OFF-04, FND-FR-74): they stay on the device
  // and send when someone signs in again, but say so before signing out.
  let unsentOpen = $state(false);
  const unsent = $derived(offlineOutbox.unsent());
  function askSignOut() {
    if (unsent > 0) {
      unsentOpen = true;
      return;
    }
    void signOut();
  }

  // QA I18N-2: the language, one tap from anywhere (also in Account › Language).
  const languages = $derived(languageOptions());
  async function pickLanguage(value: string) {
    if (value === currentLanguageChoice()) return;
    const failure = await chooseLanguage(value, queryClient);
    if (failure) toast.error(failure);
  }

  async function signOut() {
    signingOut = true;
    try {
      await signOutEverywhere(queryClient);
    } catch {
      signingOut = false;
      toast.error(m.shell_user_sign_out_failed(), {
        description: m.shell_user_sign_out_failed_hint(),
      });
    }
  }
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        data-rail-item={wide ? '' : undefined}
        variant="ghost"
        class={cn('gap-2 px-2', wide && 'h-auto w-full justify-start py-2 text-left')}
      >
        <Avatar name={displayName} src={cloudImage(user.image, 'avatar')} size="sm" />
        <span
          data-rail-hide
          class={cn(
            'max-w-40 truncate text-left',
            wide ? 'block min-w-0 flex-1' : compact ? 'hidden' : 'hidden sm:block',
          )}
          aria-hidden="true"
        >
          <span class="block truncate text-sm leading-5 font-medium">{displayName}</span>
          {#if roleLabel}
            <span class="block truncate text-xs text-muted-foreground">{roleLabel}</span>
          {:else if wide}
            <span class="block truncate text-xs font-normal text-muted-foreground"
              >{user.email}</span
            >
          {/if}
        </span>
        <span class="sr-only"
          >{roleLabel
            ? m.shell_user_menu_label_role({ name: displayName, role: roleLabel })
            : m.shell_user_menu_label({ name: displayName })}</span
        >
        <span data-rail-hide class="contents"
          ><Icon
            name={wide ? 'chevrons-up-down' : 'chevron-down'}
            class={cn('text-muted-foreground', !wide && 'hidden sm:block', compact && 'sm:hidden')}
          /></span
        >
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content align={wide ? 'start' : 'end'} side={wide ? 'top' : 'bottom'} class="w-64">
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading class="flex flex-col gap-0.5">
        <span class="truncate text-sm font-medium text-foreground">{user.name}</span>
        <span class="truncate font-normal">{user.email}</span>
      </DropdownMenu.GroupHeading>
      <DropdownMenu.Item onSelect={() => goto('/dashboard')}>
        <Icon name="businesses" />
        {m.shell_all_businesses()}
      </DropdownMenu.Item>
      {#each brands ?? [] as brand (brand.id)}
        <DropdownMenu.Item onSelect={() => goto(`/franchise/${encodeURIComponent(brand.slug)}`)}>
          <Icon name="branch" />
          <span class="min-w-0 flex-1 truncate"
            >{m.shell_help_open_brand({ brand: brand.name })}</span
          >
        </DropdownMenu.Item>
      {/each}
      <DropdownMenu.Item onSelect={() => goto('/dashboard/settings')}>
        <Icon name="profile" />
        {m.shell_user_account_settings()}
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => goto('/dashboard/billing')}>
        <Icon name="billing" />
        {m.shell_account_billing()}
      </DropdownMenu.Item>
      <!-- pwa-brief §6.8: order alerts are set per device, from Account › Notifications. -->
      <DropdownMenu.Item onSelect={() => goto('/dashboard/notifications#device')}>
        <Icon name="notifications" />
        {m.shell_user_device_notifications()}
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={toggleTheme}>
        <Icon name="theme" />
        {m.shell_user_switch_theme()}
      </DropdownMenu.Item>
      {#if install}
        <DropdownMenu.Item onSelect={startInstall} data-testid="install-app">
          {#if install === 'ios-sheet'}
            <Icon name="add-square" /> {m.shell_user_add_to_home()}
          {:else}
            <Icon name="download" /> {m.shell_user_install()}
          {/if}
        </DropdownMenu.Item>
      {/if}
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Group data-testid="help-menu">
      <DropdownMenu.GroupHeading>{m.shell_help_title()}</DropdownMenu.GroupHeading>
      {#if assistantHref}
        <DropdownMenu.Item onSelect={() => goto(assistantHref!)}>
          <Icon name="assistant" />
          {m.shell_help_assistant_off()}
        </DropdownMenu.Item>
      {/if}
      {#each helpLinks as link (link.id)}
        <DropdownMenu.Item onSelect={() => openHelpLink(link)} data-help-link={link.id}>
          <Icon name={helpIcon(link.id)} />
          <span class="min-w-0 flex-1 truncate">{helpLabel(link.id)}</span>
          {#if link.external}
            <Icon name="arrow-up-right" class="text-muted-foreground" />
            <span class="sr-only">{m.ui_sidebar_new_tab()}</span>
          {/if}
        </DropdownMenu.Item>
      {/each}
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading>{m.lang_label()}</DropdownMenu.GroupHeading>
      <DropdownMenu.RadioGroup value={currentLanguageChoice()} onValueChange={pickLanguage}>
        {#each languages as option (option.value)}
          <DropdownMenu.RadioItem value={option.value}>
            <span lang={option.lang}>{option.label}</span>
          </DropdownMenu.RadioItem>
        {/each}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Item variant="destructive" disabled={signingOut} onSelect={askSignOut}>
      <Icon name="logout" />
      {m.shell_user_sign_out()}
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<ConfirmDialog
  bind:open={unsentOpen}
  title={m.shell_user_unsent_title()}
  description={deviceProfile.shared
    ? m.shell_user_unsent_shared({ count: unsent })
    : m.shell_user_unsent_personal({ count: unsent })}
  confirmLabel={m.shell_user_sign_out()}
  tone="destructive"
  busy={signingOut}
  onConfirm={() => {
    unsentOpen = false;
    void signOut();
  }}
/>
