<script lang="ts">
  import { LOCALE_NAMES, LUNA_LOCALES, isLunaLocale, toLanguageTag } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { queryKeys, toPresentedError, updateDisplayPreferences } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Field, Select, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * The account's language (i18n-plan §3.2): saved to `User.preferences`, so
   * it follows the person to every device, and applied here at once. A
   * shared device's own language (Account › This device) still wins there.
   * "Business default" stores no language (null), so each business's staff
   * language applies (i18n PR 5).
   */
  const queryClient = useQueryClient();
  /** "Business default": no language of my own (i18n PR 5). */
  const FOLLOW = 'business';
  const options = $derived([
    {
      value: FOLLOW,
      label: m.account_language_follow(),
      // The language the last business opened here uses (each business can
      // differ; the description says so).
      hint: m.account_language_follow_now({
        language: LOCALE_NAMES[i18n.businessLocale ?? 'en'].native,
      }),
    },
    ...LUNA_LOCALES.map((locale) => ({
      value: locale,
      label: LOCALE_NAMES[locale].native,
      // Each language named in its own script, marked as such (WCAG 3.1.2).
      lang: locale,
    })),
  ]);
  let saving = $state(false);
  let failure = $state<string | null>(null);

  async function choose(value: string) {
    const next = value === FOLLOW ? null : isLunaLocale(value) ? value : undefined;
    if (next === undefined || next === i18n.userLocale) return;
    const previous = i18n.userLocale;
    i18n.setUserLocale(next ? toLanguageTag(next) : null);
    saving = true;
    failure = null;
    try {
      const saved = await updateDisplayPreferences(browserStaffClient(), {
        language: next ? toLanguageTag(next) : null,
      });
      queryClient.setQueryData(queryKeys.account.preferences(), saved);
      toast.success(m.account_language_saved());
    } catch (error) {
      i18n.setUserLocale(previous ? toLanguageTag(previous) : null);
      failure = toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }
</script>

<div class="flex flex-col gap-4">
  <FormAlert message={failure} />
  <Field.Root disabled={saving} class="max-w-md">
    <Field.Label>{m.account_language_label()}</Field.Label>
    <Select {options} value={i18n.userLocale ?? FOLLOW} onValueChange={choose} />
    <Field.Description>
      {i18n.deviceOverride
        ? m.account_language_device_wins()
        : i18n.userLocale
          ? m.account_language_hint()
          : m.account_language_follow_hint()}
    </Field.Description>
  </Field.Root>
</div>
