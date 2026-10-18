<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ACCOUNT_API,
    toPresentedAuthError,
    validateName,
    type PresentedError,
  } from '@ocopus/client-core';
  import { Avatar, Badge, Button, Field, Icon, Input, RadioGroup, toast } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { onMount } from 'svelte';
  import { invalidate } from '$app/navigation';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import ProfilePhoto from '$lib/account/ProfilePhoto.svelte';
  import DisplayPreferences from '$lib/account/DisplayPreferences.svelte';
  import AccountLanguage from '$lib/account/AccountLanguage.svelte';
  import { publicEnv } from '$lib/env';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import { browserStaffAuth } from '$lib/session/staff';
  import { setThemeMode, themeMode, type ThemeMode } from '$lib/shell/theme';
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
      toast.success('Name saved');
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
  const THEME_OPTIONS = [
    {
      value: 'system',
      label: 'Match this device',
      description: 'Light or dark, as your system is set.',
    },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];
</script>

<svelte:head><title>Profile · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader title="Profile" lead="How you appear to your team, and how this app looks to you." />

  <SettingsSection
    id="identity"
    title="Name and photo"
    description="Your team sees this on orders, shifts and the activity log."
  >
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
              ? 'Your photo comes from your Google account.'
              : 'Your initial stands in for a photo.'}
          </p>
        {/if}
      </div>
      <Field.Root required>
        <Field.Label>Full name</Field.Label>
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
        <Button type="submit" loading={saving}>{saving ? 'Saving…' : 'Save name'}</Button>
        {#if dirty && !saving}
          <Button variant="ghost" onclick={() => name.reset(data.user.name)}>Discard</Button>
        {/if}
      </div>
    </form>
  </SettingsSection>

  <SettingsSection
    id="email"
    title="Email"
    description="You sign in with this address, and receipts and alerts go to it."
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span class="text-base font-medium break-all text-foreground">{data.user.email}</span>
      {#if data.user.emailVerified}
        <Badge tone="success"><Icon name="check-circle" size={16} /> Verified</Badge>
      {:else}
        <Badge tone="warning"><Icon name="warning" size={16} /> Not verified</Badge>
      {/if}
    </div>
    <p class="text-sm leading-6 text-muted-foreground">
      To change it, <a
        class="font-medium text-primary underline-offset-4 hover:underline"
        href="mailto:{supportEmail}?subject=Change%20my%20sign-in%20email">email {supportEmail}</a
      > from this address. We check it's you before switching.
    </p>
  </SettingsSection>

  {#if ACCOUNT_API.displayPreferences}
    <SettingsSection
      id="language"
      title={m.account_language_title()}
      description={m.account_language_description()}
    >
      <AccountLanguage />
    </SettingsSection>

    <SettingsSection
      id="region"
      title="Time zone and formats"
      description="How dates and times appear across your account."
    >
      <DisplayPreferences />
    </SettingsSection>
  {/if}

  <SettingsSection
    id="appearance"
    title="Appearance"
    description="Saved on this device only, so a shared counter tablet keeps its own setting."
  >
    <RadioGroup
      aria-label="Theme"
      options={THEME_OPTIONS}
      bind:value={
        () => theme,
        (v) => {
          theme = v as ThemeMode;
          setThemeMode(theme);
        }
      }
    />
  </SettingsSection>
</div>
