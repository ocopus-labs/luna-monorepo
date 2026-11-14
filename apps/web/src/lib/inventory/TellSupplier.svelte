<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon } from '@ocopus/ui';

  /**
   * CQ-17b (RE-7): marking a PO sent tells nobody, so the step after it
   * says so and offers the ways the PO page already has to reach the
   * supplier: WhatsApp (the share sheet with the PDF), the PDF itself, and
   * email. Shown right after "Save & send" or "Mark as sent".
   */
  interface Props {
    number: string;
    supplier: string | null;
    /** The PDF and WhatsApp share (`poPdf`). */
    canShare: boolean;
    /** Email the PDF (`poEmail`). */
    canEmail: boolean;
    busy?: boolean;
    onWhatsApp: () => void;
    onPdf: () => void;
    onEmail: () => void;
    onDone: () => void;
  }

  let {
    number,
    supplier,
    canShare,
    canEmail,
    busy = false,
    onWhatsApp,
    onPdf,
    onEmail,
    onDone,
  }: Props = $props();
</script>

<section
  aria-labelledby="po-tell-supplier"
  class="flex flex-col gap-4 border-y py-5"
  data-tell-supplier
>
  <div class="flex flex-col gap-1">
    <h2 id="po-tell-supplier" class="text-base font-semibold text-foreground">
      {m.inv_po_tell_title()}
    </h2>
    <p class="max-w-2xl text-sm text-muted-foreground">
      {supplier
        ? m.inv_po_tell_lead({ number, supplier })
        : m.inv_po_tell_lead_no_supplier({ number })}
    </p>
  </div>
  <div class="flex flex-wrap gap-2">
    {#if canShare}
      <Button onclick={onWhatsApp} disabled={busy} data-tell="whatsapp"
        ><Icon name="share" size={16} />{m.inv_po_share_whatsapp()}</Button
      >
      <Button variant="outline" onclick={onPdf} disabled={busy} data-tell="pdf"
        ><Icon name="download" size={16} />{m.inv_po_download_pdf()}</Button
      >
    {/if}
    {#if canEmail}
      <Button variant="outline" onclick={onEmail} disabled={busy} data-tell="email"
        ><Icon name="mail" size={16} />{m.inv_po_email_supplier()}</Button
      >
    {/if}
    <Button variant="ghost" onclick={onDone} data-tell="done">{m.inv_po_tell_done()}</Button>
  </div>
</section>
