<script lang="ts">
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * UI-0 (#392): the GST returns need this business's GSTIN
   * (`isNoGstinError`). One next step: Settings › Tax for MANAGER+,
   * otherwise who to ask. UI-4c: on the shared `PageEmpty` (first run: it
   * is a setup step, not an error), same words.
   */
  interface Props {
    /** Settings › Tax, when the caller may open it. */
    settingsHref: string | null;
  }
  let { settingsHref }: Props = $props();
</script>

<PageEmpty
  kind="first-run"
  level={2}
  icon="tax"
  title={m.finance_gst_no_gstin()}
  description={settingsHref
    ? m.finance_gst_no_gstin_body_settings()
    : m.finance_gst_no_gstin_body()}
  action={settingsHref ? { label: m.finance_gst_add_gstin(), href: settingsHref } : null}
/>
