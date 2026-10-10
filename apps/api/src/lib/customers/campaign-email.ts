/**
 * Campaign email rendering (customers-brief §5.7): the body is plain text with
 * light markdown (paragraphs, **bold**, [links](https://…)), HTML-escaped
 * first so nothing a manager types becomes markup. The server always appends
 * the fixed footer (business name and postal address, why they get it, and
 * Unsubscribe); staff can't remove it.
 */

export interface CampaignEmailInput {
  subject: string;
  body: string;
  businessName: string;
  postalAddress: string;
  /** Hex accent for links; falls back to a neutral ink. */
  accent?: string | null;
  /** The web page a person clicks; the one-click POST target is separate. */
  unsubscribeUrl: string;
}

export interface RenderedCampaignEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const LINK_RE = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)/g;
const BOLD_RE = /\*\*([^*\n]{1,500})\*\*/g;

/** One escaped paragraph with bold and http(s) links. */
function inline(paragraph: string, accent: string): string {
  return escapeHtml(paragraph)
    .replace(LINK_RE, (_m, label: string, url: string) => {
      // `url` is already escaped; `&amp;` inside an href is correct HTML.
      return `<a href="${url}" style="color:${accent};text-decoration:underline">${label}</a>`;
    })
    .replace(BOLD_RE, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function paragraphs(body: string): string[] {
  return body
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/** The body as plain text: links become "label (url)", bold markers drop. */
function plain(body: string): string {
  return paragraphs(body)
    .map((p) => p.replace(LINK_RE, '$1 ($2)').replace(BOLD_RE, '$1'))
    .join('\n\n');
}

export function footerLines(
  businessName: string,
  postalAddress: string,
): string[] {
  return [
    `${businessName} · ${postalAddress}`,
    `You're getting this because you agreed to hear from ${businessName}.`,
  ];
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function renderCampaignEmail(
  input: CampaignEmailInput,
): RenderedCampaignEmail {
  const accent =
    input.accent && HEX_RE.test(input.accent) ? input.accent : '#1f2937';
  const [who, why] = footerLines(input.businessName, input.postalAddress);
  const unsubscribe = escapeHtml(input.unsubscribeUrl);
  const bodyHtml = paragraphs(input.body)
    .map((p) => `<p style="margin:0 0 16px">${inline(p, accent)}</p>`)
    .join('');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f6f4">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f6f4"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px">
<tr><td style="padding:28px 28px 8px;font:600 15px/1.4 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${accent}">${escapeHtml(input.businessName)}</td></tr>
<tr><td style="padding:8px 28px 12px;font:400 15px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937">${bodyHtml}</td></tr>
<tr><td style="padding:16px 28px 28px;border-top:1px solid #e5e5e3;font:400 12px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#6b7280">
<p style="margin:0">${escapeHtml(who)}</p>
<p style="margin:0">${escapeHtml(why)}</p>
<p style="margin:8px 0 0"><a href="${unsubscribe}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a></p>
</td></tr></table></td></tr></table></body></html>`;

  const text = [
    plain(input.body),
    '',
    '—',
    who,
    why,
    `Unsubscribe: ${input.unsubscribeUrl}`,
  ].join('\n');

  return { subject: input.subject, html, text };
}

/**
 * RFC 2369 / RFC 8058 headers. `oneClickUrl` must accept a POST with
 * `List-Unsubscribe=One-Click` and act without any further interaction.
 */
export function listUnsubscribeHeaders(
  oneClickUrl: string,
): Record<string, string> {
  return {
    'List-Unsubscribe': `<${oneClickUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}
