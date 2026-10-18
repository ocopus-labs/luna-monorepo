<script lang="ts">
  import { LOCALE_NAMES, LUNA_LOCALES, isLunaLocale } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { RadioGroup, SegmentedControl } from '@ocopus/ui';
  import { i18n } from './locale.svelte';

  /**
   * The language choice (i18n-plan §3.2). Every language is named in its own
   * script, so someone who can't read the current one still finds theirs.
   *
   * - `sign-in`: before anyone is signed in (sign-in, register). It applies
   *   at once and is saved to the account after sign-in.
   * - `device`: Account › This device. Overrides each person's language on
   *   this device (a shared kitchen tablet in Marathi), kept across sign-ins.
   */
  interface Props {
    variant: 'sign-in' | 'device';
    class?: string;
  }

  let { variant, class: className }: Props = $props();

  const FOLLOW = 'follow';
  // Each name carries its own `lang`, so a screen reader reads हिन्दी as Hindi
  // on an English page (WCAG 3.1.2).
  const languages = LUNA_LOCALES.map((locale) => ({
    value: locale,
    label: LOCALE_NAMES[locale].native,
    lang: locale,
  }));
  const deviceOptions = $derived([
    {
      value: FOLLOW,
      label: m.lang_device_follow(),
      description: m.lang_device_follow_hint(),
    },
    ...languages,
  ]);
</script>

{#if variant === 'sign-in'}
  <div class={className} data-testid="language-picker">
    <SegmentedControl
      aria-label={m.lang_label()}
      options={languages}
      value={i18n.locale}
      onValueChange={(value) => {
        if (isLunaLocale(value)) i18n.chooseBeforeSignIn(value);
      }}
    />
  </div>
{:else}
  <div class={className} data-testid="device-language">
    <RadioGroup
      aria-label={m.lang_device_label()}
      options={deviceOptions}
      value={i18n.deviceOverride ?? FOLLOW}
      onValueChange={(value) => i18n.setDeviceOverride(isLunaLocale(value) ? value : null)}
    />
  </div>
{/if}
