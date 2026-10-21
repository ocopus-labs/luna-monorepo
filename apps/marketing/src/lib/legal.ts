import {
  CONSENT_POLICY_VERSION,
  RETENTION,
  RETENTION_POLICY,
  SUBPROCESSORS,
  SUBPROCESSOR_NOTICE_DAYS,
  type Subprocessor,
} from '@ocopus/domain';
import { BRAND, CONFIG } from './config';

/**
 * The review state of every legal page (compliance PR-5). Legal sign-off
 * hasn't happened: each page shows "Draft — pending legal review". Flipping
 * this one line to `'final'` removes the marker from all of them.
 */
export const LEGAL_STATUS: 'draft' | 'final' = 'draft';

const esc = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const mail = (address: string): string => `<a href="mailto:${esc(address)}">${esc(address)}</a>`;

/** The public privacy request form in the web app (compliance PR-4). */
const requestForm = (): string => `<a href="${esc(`${BRAND.appUrl}/privacy/request`)}">request form</a>`;

/** Wraps `[Bracketed placeholder]` text so the draft's gaps stand out. */
function markPlaceholders(html: string): string {
  return html.replace(/\[([A-Za-z][^\]<>]{2,200})\](?!\()/g, '<span class="placeholder">[$1]</span>');
}

function table(head: readonly string[], rows: readonly (readonly string[])[], caption: string): string {
  return [
    '<div class="legal-table-wrap"><table>',
    `<caption class="sr-only">${esc(caption)}</caption>`,
    `<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>`,
    '<tbody>',
    ...rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`),
    '</tbody></table></div>',
  ].join('');
}

/**
 * The retention table on the privacy page, generated from `RETENTION_POLICY`
 * in `@ocopus/domain`: the same numbers the API's retention sweeps delete by
 * (compliance PR-3). `test/legal.test.ts` fails if a row goes missing.
 */
export function retentionTableHtml(): string {
  return table(
    ['Data', 'How long'],
    RETENTION_POLICY.map((r) => [esc(r.data), `${esc(r.rule)}${r.pendingLegal ? ' (to be confirmed)' : ''}`]),
    'How long we keep each kind of data',
  );
}

const STATUS_LABEL: Record<Subprocessor['status'], string> = {
  active: 'In use',
  standby: 'Switched off',
  legacy: 'Existing records only',
};

/** Rows for a list of sub-processors (the `/subprocessors` page and the privacy summary). */
export function subprocessorTableHtml(list: readonly Subprocessor[] = SUBPROCESSORS, full = true): string {
  const head = full
    ? ['Service', 'What it does', 'Personal data', 'Where', 'Status', 'Data processing terms']
    : ['Service', 'What it does', 'Where'];
  const rows = list.map((s) => {
    const purpose = `${esc(s.purpose)}${s.when ? ` ${esc(s.when)}` : ''}`;
    return full
      ? [
          esc(s.name),
          purpose,
          s.data.map(esc).join('; '),
          esc(s.region),
          STATUS_LABEL[s.status],
          s.engagement === 'restaurant'
            ? 'The restaurant’s own contract'
            : s.dpaUrl
              ? `<a href="${esc(s.dpaUrl)}">Terms</a>`
              : 'Being signed',
        ]
      : [esc(s.name), purpose, esc(s.region)];
  });
  return table(head, rows, 'Services that process personal data for us');
}

/** Sub-processors we engage, then the ones a restaurant connects itself. */
export const SUBPROCESSOR_GROUPS = {
  ours: SUBPROCESSORS.filter((s) => s.engagement === 'ours'),
  restaurants: SUBPROCESSORS.filter((s) => s.engagement === 'restaurant'),
};

/**
 * Fill the legal markdown's placeholders: brand (`{name}`, `{endorsed}`,
 * `{company}`), contacts (`{supportEmail}`, `{grievanceEmail}`,
 * `{securityEmail}`), the privacy request form (`{requestForm}`), the notice version, the notice period, the closing
 * period and invoice term (`{closingDays}`, `{invoiceYears}`), the product
 * analytics terms (`{analyticsDays}`, `{recordingDays}`), and the
 * generated tables (`{retentionTable}`, `{subprocessorSummary}`). Anything in
 * `[Square brackets]` is a placeholder still to fill and is highlighted.
 */
export function brandText(html: string): string {
  const out = html
    .replace(/<p>\s*\{retentionTable\}\s*<\/p>/g, retentionTableHtml())
    .replace(/<p>\s*\{subprocessorSummary\}\s*<\/p>/g, subprocessorTableHtml(SUBPROCESSOR_GROUPS.ours, false))
    .replaceAll('{name}', BRAND.name)
    .replaceAll('{endorsed}', BRAND.endorsed)
    .replaceAll('{company}', BRAND.company)
    .replaceAll('{supportEmail}', mail(BRAND.supportEmail))
    .replaceAll('{grievanceEmail}', mail(CONFIG.grievanceEmail))
    .replaceAll('{requestForm}', requestForm())
    .replaceAll('{securityEmail}', mail(CONFIG.securityEmail))
    .replaceAll('{noticeVersion}', CONSENT_POLICY_VERSION)
    .replaceAll('{noticeDays}', String(SUBPROCESSOR_NOTICE_DAYS))
    .replaceAll('{closingDays}', String(RETENTION.businessClosingDays))
    .replaceAll('{invoiceYears}', String(RETENTION.invoiceFieldYears))
    .replaceAll('{analyticsDays}', String(RETENTION.productAnalyticsEventDays))
    .replaceAll('{recordingDays}', String(RETENTION.sessionRecordingDays));
  return markPlaceholders(out);
}

export function formatLegalDate(iso: string | Date): string {
  const d =
    typeof iso !== 'string' ? iso : /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00+05:30`) : new Date(iso);
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}
