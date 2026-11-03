<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ACCOUNT_API,
    toPresentedAuthError,
    validateName,
    type PresentedError,
  } from '@ocopus/client-core';
  import {
    Avatar,
    Badge,
    Button,
    Field,
    Icon,
    Input,
    PageHeader,
    RadioGroup,
    SettingsGroup,
    toast,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { onMount } from 'svelte';
  import { invalidate } from '$app/navigation';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import ProfilePhoto from '$lib/account/ProfilePhoto.svelte';
  import DisplayPreferences from '$lib/account/DisplayPreferences.svelte';
  import AccountLanguage from '$lib/account/AccountLanguage.svelte';
  import { publicEnv } from '$lib/env';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffAuth } from '$lib/session/staff';
  import { setThemeMode, themeMode, type ThemeMode } from '$lib/shell/theme';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import type { PageProps } from './$types';

  // PRD 01 AUTH-FR-23/24. The form seeds from the session and follows it
  // (FND-FR-33): after a save the layout reloads and the menu shows the name.
  let { data }: PageProps = $props();
  const env = publicEnv();
  const supportEmail = env.PUBLIC_SUPPORT_EMAIL;

  const name = new FormField<string>('', validateName);
  let seededFrom = $state<string | null>(null);
  $effect(() => {
    if (seededFrom !== data.user.name) {
      seededFrom = data.user.name;
      name.reset(data.user.name);
    }
  });
  const dirty = $derived(name.value.trim() !== data.user.name);
  let saving = $state(false);
  let failure = $state<PresentedError | null>(null);

  async function saveName(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    if (!validateFields([name])) return;
    if (!dirty) return;
    saving = true;
    try {
      await browserStaffAuth().updateUser({ name: name.value.trim() });
      await invalidate('app:session');
      toast.success(m.account_profile_name_saved());
    } catch (error) {
      failure = toPresentedAuthError(error);
    } finally {
      saving = false;
    }
  }

  // Appearance is a device preference (FND-FR-78); time zone and formats are
  // stored on the account (BE-36, AUTH-FR-24).
  // Read on the client after mount (the bootstrap script already applied it),
  // so the server render and hydration agree.
  let mounted = $state(false);
  onMount(() => (mounted = true));
  let theme = $derived<ThemeMode>(mounted ? themeMode() : 'system');
  const THEME_OPTIONS = $derived([
    {
      value: 'system',
      label: m.account_profile_theme_system(),
      description: m.account_profile_theme_system_desc(),
    },
    { value: 'light', label: m.account_profile_theme_light() },
    { value: 'dark', label: m.account_profile_theme_dark() },
  ]);
</script>

<svelte:head><title>{m.account_profile_head({ app: env.PUBLIC_APP_NAME })}</title></svelte:head>

<div class="flex flex-col gap-8">
  <PageHeader title={m.account_profile_title()} description={m.account_profile_lead()} />

  <SettingsGroup
    id="identity"
    title={m.account_profile_identity()}
    description={m.account_profile_identity_desc()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <form class="flex flex-col gap-5" novalidate onsubmit={saveName}>
        <FormAlert message={failure?.message} />
        <div class="flex items-center gap-4">
          {#if ACCOUNT_API.photoUpload}
            <ProfilePhoto name={data.user.name || data.user.email} image={data.user.image} />
          {:else}
            <Avatar
              name={data.user.name || data.user.email}
              src={cloudImage(data.user.image, 'avatar')}
              size="xl"
            />
            <p class="max-w-xs text-sm leading-6 text-muted-foreground">
              {data.user.image
                ? m.account_profile_photo_google()
                : m.account_profile_photo_initial()}
            </p>
          {/if}
        </div>
        <Field.Root required>
          <Field.Label>{m.account_profile_full_name()}</Field.Label>
          <Input
            name="name"
            autocomplete="name"
            bind:value={name.value}
            bind:ref={name.ref}
            onblur={name.blur}
            class="max-w-md"
          />
          <Field.Error message={name.error} />
        </Field.Root>
        <div class="flex items-center gap-3">
          <Button type="submit" loading={saving}
            >{saving ? m.common_saving() : m.account_profile_save_name()}</Button
          >
          {#if dirty && !saving}
            <Button variant="ghost" onclick={() => name.reset(data.user.name)}
              >{m.common_discard()}</Button
            >
          {/if}
        </div>
      </form>
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="email"
    title={m.account_profile_email()}
    description={m.account_profile_email_desc()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span class="text-base font-medium break-all text-foreground">{data.user.email}</span>
        {#if data.user.emailVerified}
          <Badge tone="success"
            ><Icon name="check-circle" size={16} />
            {m.account_profile_verified()}</Badge
          >
        {:else}
          <Badge tone="warning"
            ><Icon name="warning" size={16} />
            {m.account_profile_not_verified()}</Badge
          >
        {/if}
      </div>
      <p class="text-sm leading-6 text-muted-foreground">
        <RichText text={m.account_profile_email_change({ link: slot('link') })}
          >{#snippet part()}<a
              class="font-medium text-primary underline-offset-4 hover:underline"
              href="mailto:{supportEmail}?subject=Change%20my%20sign-in%20email"
              >{m.account_profile_email_link({ address: supportEmail })}</a
            >{/snippet}</RichText
        >
      </p>
    </div>
  </SettingsGroup>

  {#if ACCOUNT_API.displayPreferences}
    <SettingsGroup
      id="language"
      title={m.account_language_title()}
      description={m.account_language_description()}
    >
      <div class="flex min-w-0 flex-col gap-5">
        <AccountLanguage />
      </div>
    </SettingsGroup>

    <SettingsGroup
      id="region"
      title={m.account_profile_region()}
      description={m.account_profile_region_desc()}
    >
      <div class="flex min-w-0 flex-col gap-5">
        <DisplayPreferences />
      </div>
    </SettingsGroup>
  {/if}

  <SettingsGroup
    id="appearance"
    title={m.account_profile_appearance()}
    description={m.account_profile_appearance_desc()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <RadioGroup
        aria-label={m.account_profile_theme()}
        options={THEME_OPTIONS}
        bind:value={
          () => theme,
          (v) => {
            theme = v as ThemeMode;
            setThemeMode(theme);
          }
        }
      />
    </div>
  </SettingsGroup>
</div>
