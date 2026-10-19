/**
 * The owner's daily summary by email (restroiq-gaps-brief §1.4 point 5,
 * WA-06): the same lines the WhatsApp template carries, for Free plans and
 * email recipients, and the fallback when WhatsApp fails for the day (R1,
 * R8). Every value is escaped; the links are built by the server from our
 * own frontend origin. No customer data, no offer, no upsell.
 */
import { baseTemplate, type TemplateConfig } from './base.template';
import { EMAIL_COPY } from '../../../lib/i18n/email-copy';
import { pick, type ServerLocale } from '../../../lib/i18n/locale';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface DailySummaryEmailData {
  businessName: string;
  /** `Sat 11 Oct`. */
  dayLabel: string;
  subject: string;
  quiet: boolean;
  lines: { label: string; value: string }[];
  dashboardUrl: string;
  /** Account › Notifications, where the recipient can stop these. */
  stopUrl: string;
  /** Set when WhatsApp failed and this is the fallback copy. */
  fallbackNote?: string;
  /** The recipient's language (i18n PR 5); default English. */
  lang?: ServerLocale;
}

export function dailySummaryEmailTemplate(
  data: DailySummaryEmailData,
  config: Partial<TemplateConfig> = {},
): { subject: string; html: string; text: string } {
  const t = pick(EMAIL_COPY, data.lang).summary;
  const rows = data.lines
    .map(
      (l) =>
        `<div class="info-row"><span class="info-label">${escapeHtml(l.label)}</span><span class="info-value">${escapeHtml(l.value)}</span></div>`,
    )
    .join('\n');
  const body = [
    `<h1>${escapeHtml(data.businessName)}</h1>`,
    `<p class="lede">${escapeHtml(t.lede(data.dayLabel, data.quiet))}</p>`,
    data.fallbackNote
      ? `<p class="text-muted text-small">${escapeHtml(data.fallbackNote)}</p>`
      : '',
    `<div class="section">${rows}</div>`,
    `<p class="text-muted text-small">${escapeHtml(t.figuresNote)}</p>`,
    `<div class="btn-row"><a class="btn" href="${escapeHtml(data.dashboardUrl)}">${escapeHtml(t.open)}</a></div>`,
  ].join('\n');
  const text = [
    `${data.businessName}: ${data.dayLabel}`,
    '',
    ...(data.fallbackNote ? [data.fallbackNote, ''] : []),
    ...(data.quiet ? [t.lede(data.dayLabel, true), ''] : []),
    ...data.lines.map((l) => `${l.label}: ${l.value}`),
    '',
    t.figuresNoteText,
    `${t.open}: ${data.dashboardUrl}`,
    '',
    `${t.stop}: ${data.stopUrl}`,
  ].join('\n');
  return {
    subject: data.subject,
    html: baseTemplate(
      body,
      {
        preheader: data.lines[0]
          ? `${data.lines[0].label}: ${data.lines[0].value}`
          : data.subject,
        // baseTemplate inserts the footer as HTML: escape it here.
        footerText: `${escapeHtml(t.because(data.businessName))} <a href="${escapeHtml(data.stopUrl)}">${escapeHtml(t.stop)}</a>`,
        lang: data.lang,
      },
      config,
    ),
    text,
  };
}
