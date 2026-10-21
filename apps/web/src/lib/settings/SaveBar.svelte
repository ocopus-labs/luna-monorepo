<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, ConfirmDialog, toast } from '@ocopus/ui';
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { track } from '$lib/analytics/gate';
  import { settingsArea } from '$lib/analytics/events';
  import type { PageForms } from './form.svelte';

  /**
   * The page's one save bar (settings-brief §3): sticky at the foot of the
   * content column, above the bottom nav on phones. It saves every dirty
   * section in order, says why Save is off, and guards navigation away from
   * unsaved edits with a dialog whose safe choice is staying (D12).
   */
  interface Props {
    forms: PageForms;
    /** Shown when no form on the page loaded (Save stays off). */
    blockedReason?: string | null;
    onSaved?: () => void | Promise<void>;
  }

  let { forms, blockedReason = null, onSaved }: Props = $props();

  const dirty = $derived(forms.anyDirty);
  const saving = $derived(forms.saving);
  const conflicts = $derived(forms.conflicts);
  const message = $derived.by(() => {
    if (conflicts.length > 0) {
      const sections = conflicts
        .map((f) => f.label.toLowerCase())
        .reduce((first, second) => m.settings_list_and({ first, second }));
      return m.settings_save_conflict({ sections });
    }
    if (blockedReason) return blockedReason;
    if (dirty) return m.settings_save_unsaved();
    return '';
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

{#if forms.anyEditable && (dirty || saving || conflicts.length > 0 || blockedReason)}
  <div
    class="sticky bottom-24 z-20 -mx-1 mt-10 flex flex-wrap items-center justify-end gap-3 border-t bg-background/95 px-1 py-3.5 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:bottom-0"
    data-save-bar
  >
    <p
      class="mr-auto min-w-0 flex-1 basis-full text-sm leading-5 text-pretty sm:basis-60 {conflicts.length
        ? 'text-warning-soft-foreground'
        : 'text-muted-foreground'}"
      aria-live="polite"
    >
      {message}
    </p>
    {#if dirty && !saving}
      <Button variant="ghost" onclick={() => forms.discardAll()}>{m.common_discard()}</Button>
    {/if}
    <Button
      onclick={save}
      loading={saving}
      disabled={!dirty || saving || conflicts.length > 0}
      data-testid="settings-save"
    >
      {saving ? m.common_saving() : m.settings_save_changes()}
    </Button>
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
