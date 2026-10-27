<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { PageTabs, type PageTab } from '@ocopus/ui';
  import type { GstAccess } from '$lib/finance/access';
  import { gstNavTabs, type GstNavPage } from './gst-nav';

  /**
   * QA ACC-6: the GST pages as one set of tabs (the summary, GSTR-1,
   * GSTR-3B, GSTR-2B, e-invoices, e-way bills), each shown only to whoever
   * may open it. The month travels with you between the monthly pages, so a
   * return opens on the month you were looking at.
   */
  interface Props {
    tenant: string;
    access: GstAccess;
    current: GstNavPage;
    /** The month on screen (`YYYY-MM`), carried to the monthly pages. */
    month?: string | null;
    class?: string;
  }

  let { tenant, access, current, month = null, class: className }: Props = $props();

  const tabs = $derived<PageTab[]>(
    gstNavTabs(tenant, access, current, month).map((t) => ({
      href: t.href,
      current: t.current,
      label:
        t.id === 'summary'
          ? m.finance_gst_nav_summary()
          : t.id === 'gstr1'
            ? m.finance_gstr1_open()
            : t.id === 'gstr3b'
              ? m.finance_gstr3b_open()
              : t.id === 'gstr2b'
                ? m.finance_gst_nav_gstr2b()
                : t.id === 'einvoice'
                  ? m.finance_gst_nav_einvoice()
                  : m.finance_eway_open_files(),
    })),
  );
</script>

{#if tabs.length > 1}
  <div class={['border-b', className]}>
    <PageTabs label={m.finance_gst_nav_label()} {tabs} />
  </div>
{/if}
