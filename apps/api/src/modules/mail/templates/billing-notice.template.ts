/**
 * Billing notices (platform-admin brief §11): templated, transactional, the
 * business name in the subject. No free-form HTML reaches this template:
 * every field is escaped, and links are built by the server from our own
 * frontend origin.
 */
import { baseTemplate, type TemplateConfig } from './base.template';

export interface BillingNoticeAction {
  label: string;
  url: string;
}

export interface BillingNoticeData {
  subject: string;
  preheader: string;
  heading: string;
  /** Plain-text paragraphs. */
  paragraphs: string[];
  actions: BillingNoticeAction[];
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function billingNoticeTemplate(
  data: BillingNoticeData,
  config: Partial<TemplateConfig> = {},
): { subject: string; html: string; text: string } {
  const body = [
    `<h1>${esc(data.heading)}</h1>`,
    ...data.paragraphs.map((p) => `<p>${esc(p)}</p>`),
    ...data.actions.map(
      (a) =>
        `<p><a class="button" href="${esc(a.url)}">${esc(a.label)}</a></p>`,
    ),
  ].join('\n');
  const text = [
    data.heading,
    '',
    ...data.paragraphs,
    '',
    ...data.actions.map((a) => `${a.label}: ${a.url}`),
  ].join('\n');
  return {
    subject: data.subject,
    html: baseTemplate(body, { preheader: data.preheader }, config),
    text,
  };
}
