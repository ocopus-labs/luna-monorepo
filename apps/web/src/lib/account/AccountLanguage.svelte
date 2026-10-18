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
   */
  const queryClient = useQueryClient();
  const options = LUNA_LOCALES.map((locale) => ({
    value: locale,
    label:
      locale === 'en'
        ? LOCALE_NAMES.en.native
        : `${LOCALE_NAMES[locale].native} (${LOCALE_NAMES[locale].english})`,
  }));
  let saving = $state(false);
  let failure = $state<string | null>(null);

  async function choose(value: string) {
    if (!isLunaLocale(value) || value === i18n.userLocale) return;
    const previous = i18n.userLocale;
    i18n.setUserLocale(toLanguageTag(value));
    saving = true;
    failure = null;
    try {
      const saved = await updateDisplayPreferences(browserStaffClient(), {
        language: toLanguageTag(value),
      });
      queryClient.setQueryData(queryKeys.account.preferences(), saved);
      toast.success(m.account_language_saved());
    } catch (error) {
      if (previous) i18n.setUserLocale(toLanguageTag(previous));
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
    <Select {options} value={i18n.userLocale ?? i18n.locale} onValueChange={choose} />
    <Field.Description>
      {i18n.deviceOverride ? m.account_language_device_wins() : m.account_language_hint()}
    </Field.Description>
  </Field.Root>
</div>
