<script lang="ts">
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Why a GST page can't open (UI-4c, on the shared `PageEmpty`; replaces
   * the state notices): the role doesn't include it (restricted, back to
   * the GST summary when that opens), or tax isn't set up as GST (a setup
   * step: Settings › Tax for MANAGER+).
   */
  interface Props {
    reason: 'forbidden' | 'unregistered';
    /** The GST summary, when the caller may open it (forbidden on a return page). */
    gstHref?: string | null;
    /** Settings › Tax, when the caller may open it (unregistered). */
    settingsHref?: string | null;
    /** The page's own restricted words (e-invoices, e-way bills). */
    forbiddenTitle?: string;
    forbiddenBody?: string;
  }
  let {
    reason,
    gstHref = null,
    settingsHref = null,
    forbiddenTitle,
    forbiddenBody,
  }: Props = $props();
</script>

{#if reason === 'forbidden'}
  <PageEmpty
    kind="restricted"
    level={2}
    title={forbiddenTitle ?? m.finance_gst_forbidden()}
    description={forbiddenBody ?? m.finance_gst_forbidden_body()}
    action={gstHref ? { label: m.finance_einvoice_back_to_gst(), href: gstHref } : null}
  />
{:else}
  <PageEmpty
    kind="first-run"
    level={2}
    icon="tax"
    title={m.finance_gst_unregistered()}
    description={settingsHref
      ? m.finance_gst_unregistered_body_settings()
      : m.finance_gst_unregistered_body()}
    action={settingsHref ? { label: m.finance_gst_set_up(), href: settingsHref } : null}
  />
{/if}
