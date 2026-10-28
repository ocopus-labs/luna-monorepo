<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import StateNotice from '$lib/section/StateNotice.svelte';

  /**
   * UI-0: the GST returns need this business's GSTIN (`isNoGstinError`). One
   * next step: Settings › Tax for MANAGER+, otherwise who to ask.
   */
  interface Props {
    /** Settings › Tax, when the caller may open it. */
    settingsHref: string | null;
  }
  let { settingsHref }: Props = $props();
</script>

<StateNotice
  icon="tax"
  title={m.finance_gst_no_gstin()}
  body={settingsHref ? m.finance_gst_no_gstin_body_settings() : m.finance_gst_no_gstin_body()}
  href={settingsHref}
  action={m.finance_gst_add_gstin()}
/>
