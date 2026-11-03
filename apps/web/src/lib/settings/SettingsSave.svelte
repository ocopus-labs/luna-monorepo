<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { ConfirmDialog, FormFooter, toast } from '@ocopus/ui';
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { track } from '$lib/analytics/gate';
  import { settingsArea } from '$lib/analytics/events';
  import type { PageForms } from './form.svelte';

  /**
   * The shared `FormFooter` (archetypes.md §1 Settings form) bound to a
   * settings page's `PageForms`: one Save for every dirty section (each with
   * its own version), Discard, the state in words ("2 unsaved changes",
   * a save error, a 409 conflict), sticky only while something is unsaved.
   * It also guards leaving with unsaved edits; staying is the safe choice
   * (D12). Shown only to someone who can edit at least one section.
   */
  interface Props {
    forms: PageForms;
    /** Why Save can't run (no section loaded), in words. */
    blockedReason?: string | null;
    onSaved?: () => void | Promise<void>;
  }

  let { forms, blockedReason = null, onSaved }: Props = $props();

  const conflicts = $derived(forms.conflicts);
  const error = $derived.by(() => {
    if (conflicts.length > 0) {
      const sections = conflicts
        .map((f) => f.label.toLowerCase())
        .reduce((first, second) => m.settings_list_and({ first, second }));
      return m.settings_save_conflict({ sections });
    }
    if (forms.failure) return forms.failure;
    if (forms.invalid) return m.settings_save_unsaved();
    return blockedReason;
  });

  async function save() {
    const ok = await forms.saveAll();
    if (ok) {
      toast.success(m.settings_saved_toast());
      track('settings_saved', { area: settingsArea(page.route.id) });
      await onSaved?.();
    }
  }

  let leaving = $state(false);
  let target = $state<string | null>(null);
  let bypass = false;

  beforeNavigate((navigation) => {
    if (bypass || !forms.anyDirty || forms.saving) return;
    if (navigation.type === 'leave') {
      navigation.cancel();
      return;
    }
    if (navigation.to?.url) {
      navigation.cancel();
      target = navigation.to.url.pathname + navigation.to.url.search;
      leaving = true;
    }
  });

  async function discardAndLeave() {
    forms.discardAll();
    leaving = false;
    if (target) {
      bypass = true;
      await goto(target);
      bypass = false;
    }
  }
</script>

{#if forms.anyEditable}
  <div data-testid="settings-save-bar" class="contents">
    <FormFooter
      changes={conflicts.length > 0 ? 0 : forms.changes}
      saving={forms.saving}
      {error}
      onSave={() => void save()}
      onDiscard={() => forms.discardAll()}
      saveTestId="settings-save"
    />
  </div>
{/if}

<ConfirmDialog
  bind:open={leaving}
  title={m.settings_leave_title()}
  description={m.settings_leave_body()}
  cancelLabel={m.settings_leave_stay()}
  confirmLabel={m.settings_leave_discard()}
  tone="destructive"
  onConfirm={discardAndLeave}
  onCancel={() => (target = null)}
/>
