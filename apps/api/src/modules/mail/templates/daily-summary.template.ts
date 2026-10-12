/**
 * The owner's daily summary by email (restroiq-gaps-brief §1.4 point 5,
 * WA-06): the same lines the WhatsApp template carries, for Free plans and
 * email recipients, and the fallback when WhatsApp fails for the day (R1,
 * R8). Every value is escaped; the links are built by the server from our
 * own frontend origin. No customer data, no offer, no upsell.
 */
import { baseTemplate, type TemplateConfig } from './base.template';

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
}

export function dailySummaryEmailTemplate(
  data: DailySummaryEmailData,
  config: Partial<TemplateConfig> = {},
): { subject: string; html: string; text: string } {
  const rows = data.lines
    .map(
      (l) =>
        `<div class="info-row"><span class="info-label">${escapeHtml(l.label)}</span><span class="info-value">${escapeHtml(l.value)}</span></div>`,
    )
    .join('\n');
  const body = [
    `<h1>${escapeHtml(data.businessName)}</h1>`,
    `<p class="lede">${escapeHtml(
      data.quiet
        ? `No sales recorded on ${data.dayLabel}.`
        : `How ${data.dayLabel} went.`,
    )}</p>`,
    data.fallbackNote
      ? `<p class="text-muted text-small">${escapeHtml(data.fallbackNote)}</p>`
      : '',
    `<div class="section">${rows}</div>`,
    `<p class="text-muted text-small">Figures are for the business day, net of refunds, and match Analytics in the app.</p>`,
    `<div class="btn-row"><a class="btn" href="${escapeHtml(data.dashboardUrl)}">Open dashboard</a></div>`,
  ].join('\n');
  const text = [
    `${data.businessName}: ${data.dayLabel}`,
    '',
    ...(data.fallbackNote ? [data.fallbackNote, ''] : []),
    ...(data.quiet ? [`No sales recorded on ${data.dayLabel}.`, ''] : []),
    ...data.lines.map((l) => `${l.label}: ${l.value}`),
    '',
    'Figures are for the business day, net of refunds.',
    `Open dashboard: ${data.dashboardUrl}`,
    '',
    `Stop these emails: ${data.stopUrl}`,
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
        footerText: `${escapeHtml(`You get this because you receive the daily summary for ${data.businessName}.`)} <a href="${escapeHtml(data.stopUrl)}">Stop these emails</a>`,
      },
      config,
    ),
    text,
  };
}
