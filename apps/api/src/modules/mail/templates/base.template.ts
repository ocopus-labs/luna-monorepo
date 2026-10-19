/**
 * Email template foundation — modern minimal layout.
 *
 * Design principles:
 *  - Single 600px card on a soft page background; 1px hairline border, no shadow.
 *  - Wordmark or logo header (no colored bar) — Stripe/Linear feel.
 *  - 15px base, 1.55 line-height, accent-driven buttons + totals rule.
 *  - Tabular numerals for amounts; no zebra rows.
 *  - Dark-mode aware via @media + Outlook [data-ogsc] fallback.
 *
 * Public API is unchanged: child templates still call baseTemplate(content,
 * options, config) and get back an HTML string.
 */

import {
  COMPANY_NAME,
  platformBrand,
  tokens,
} from '../../../lib/branding/brand';
import { EMAIL_COPY } from '../../../lib/i18n/email-copy';
import { htmlLangOf, pick, type ServerLocale } from '../../../lib/i18n/locale';

export interface TemplateConfig {
  appName: string;
  /** The company in the default © footer line ("Ocopus Labs"). */
  companyName?: string;
  appUrl: string;
  supportEmail: string;
  logoUrl?: string;
  /**
   * The product's square mark (hosted PNG), shown beside the name as text
   * when there is no `logoUrl`: Luna's own emails.
   */
  markUrl?: string;
  /** Accent color (hex, e.g. #111827). Used for primary buttons, totals rule. */
  primaryColor?: string;
  /** Legacy alias for primaryColor — kept for back-compat. */
  accentColor?: string;
}

export interface BaseTemplateOptions {
  preheader?: string;
  footerText?: string;
  /** Optional small line under the wordmark, e.g. business address. */
  headerSubline?: string;
  /** The recipient's language (i18n PR 5): `<html lang>` and the footer. */
  lang?: ServerLocale;
}

/**
 * The platform brand (Luna by Ocopus Labs). URL and support address come from
 * FRONTEND_URL / SUPPORT_EMAIL, else the placeholder domain (TODO(domain)).
 */
function defaultConfig(): TemplateConfig {
  const brand = platformBrand();
  return {
    appName: brand.appName,
    companyName: brand.companyName,
    appUrl: brand.appUrl,
    supportEmail: brand.supportEmail,
    primaryColor: tokens.accent.default,
    accentColor: tokens.accent.default,
  };
}

/** Resolve final accent — primaryColor wins, then legacy accentColor, then default. */
function resolveAccent(cfg: TemplateConfig): string {
  return cfg.primaryColor || cfg.accentColor || tokens.accent.default;
}

export function baseTemplate(
  content: string,
  options: BaseTemplateOptions = {},
  config: Partial<TemplateConfig> = {},
): string {
  // An unset value (undefined or '') keeps the platform default.
  const set = Object.fromEntries(
    Object.entries(config).filter(([, v]) => v !== undefined && v !== ''),
  ) as Partial<TemplateConfig>;
  const cfg = { ...defaultConfig(), ...set };
  const accent = resolveAccent(cfg);
  const preheader = options.preheader || '';
  const currentYear = new Date().getFullYear();
  const company = cfg.companyName || COMPANY_NAME;
  // "Luna by Ocopus Labs" (BRAND.endorsed), then the © line.
  const footerText =
    options.footerText ||
    pick(EMAIL_COPY, options.lang).footer(
      escapeHtml(cfg.appName),
      escapeHtml(company),
      currentYear,
    );

  const wordmark = cfg.logoUrl
    ? `<img src="${cfg.logoUrl}" alt="${escapeAttr(cfg.appName)}" width="120" style="display:block;max-width:160px;height:auto;border:0;outline:none;text-decoration:none;">`
    : cfg.markUrl
      ? `<img src="${escapeAttr(cfg.markUrl)}" alt="" width="28" height="28" style="display:inline-block;vertical-align:middle;border:0;outline:none;border-radius:7px;margin-right:10px;"><span class="wordmark" style="vertical-align:middle;">${escapeHtml(cfg.appName)}</span>`
      : `<span class="wordmark">${escapeHtml(cfg.appName)}</span>`;

  return `<!DOCTYPE html>
<html lang="${htmlLangOf(options.lang ?? 'en')}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeHtml(cfg.appName)}</title>
  <!--[if mso]>
  <noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
  <![endif]-->
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 0;
      font-family: ${tokens.font.sans};
      font-size: 15px;
      line-height: 1.55;
      color: ${tokens.ink[700]};
      background-color: ${tokens.surface.page};
      -webkit-font-smoothing: antialiased;
      -webkit-text-size-adjust: 100%;
    }
    .preheader {
      display: none !important; visibility: hidden; mso-hide: all;
      font-size: 1px; line-height: 1px; max-height: 0; max-width: 0;
      opacity: 0; overflow: hidden;
    }
    .wrapper { width: 100%; background-color: ${tokens.surface.page}; padding: 32px 16px; }
    .container {
      max-width: 560px; margin: 0 auto;
      background-color: ${tokens.surface.card};
    }
    .header {
      padding: 8px 0 32px;
    }
    .wordmark {
      font-size: 18px; font-weight: 600; letter-spacing: -0.01em;
      color: ${tokens.ink[900]};
    }
    .header-subline {
      margin-top: 6px;
      font-size: 14px; color: ${tokens.ink[500]};
    }
    .body { padding: 0; }
    .footer {
      padding: 40px 0 8px;
      margin-top: 56px;
      border-top: 1px solid ${tokens.surface.line};
    }
    .footer p { color: ${tokens.ink[500]}; font-size: 13px; margin: 4px 0; line-height: 1.6; }
    .footer a { color: ${tokens.ink[500]}; text-decoration: underline; }

    h1, h2, h3 { color: ${tokens.ink[900]}; margin: 0 0 16px; font-weight: 600; letter-spacing: -0.01em; }
    h1 { font-size: 24px; line-height: 1.35; }
    h2 { font-size: 20px; line-height: 1.35; }
    h3 { font-size: 17px; line-height: 1.4; }
    p { margin: 0 0 18px; }

    .lede { font-size: 16px; color: ${tokens.ink[700]}; margin-bottom: 24px; }
    .text-muted { color: ${tokens.ink[500]}; }
    .text-small { font-size: 13px; }
    .text-mono { font-family: ${tokens.font.mono}; font-size: 13px; }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .nums { font-variant-numeric: tabular-nums; }

    .accent-rule {
      width: 32px; height: 2px;
      background-color: ${accent};
      border: 0; margin: 0 0 24px;
    }
    .divider {
      height: 1px; background-color: ${tokens.surface.line};
      border: 0; margin: 36px 0;
    }

    .btn {
      display: inline-block;
      padding: 14px 26px;
      background-color: ${accent};
      color: #ffffff !important;
      text-decoration: none;
      border-radius: ${tokens.radius.md}px;
      font-weight: 600; font-size: 15px;
      line-height: 1.2;
      mso-padding-alt: 0;
    }
    .btn-secondary { background-color: ${tokens.ink[700]}; }
    .btn-success { background-color: ${tokens.accent.success}; }
    .btn-danger { background-color: ${tokens.accent.danger}; }
    .btn-block { display: block; text-align: center; }
    .btn-row { margin: 28px 0 12px; }

    .section { margin-bottom: 36px; }
    .section:last-child { margin-bottom: 0; }

    /* Quiet, letter-style key/value list — no row dividers, just breathing room. */
    .info-row {
      padding: 4px 0;
      line-height: 1.6;
    }
    .info-label {
      display: inline-block; min-width: 140px;
      color: ${tokens.ink[500]}; font-size: 14px;
    }
    .info-value {
      color: ${tokens.ink[900]}; font-weight: 500; font-size: 14px;
      font-variant-numeric: tabular-nums;
    }

    .panel {
      padding: 0; margin: 24px 0;
      background-color: transparent;
      border: 0;
    }
    .panel-subtle { background-color: transparent; }
    .panel-accent { border-left: 2px solid ${accent}; padding-left: 16px; }

    .badge {
      display: inline-block;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 11px; font-weight: 600;
      letter-spacing: 0.04em; text-transform: uppercase;
      line-height: 1.6;
      border: 1px solid transparent;
    }
    .badge-success { background-color: #ECFDF5; color: ${tokens.accent.success}; border-color: #A7F3D0; }
    .badge-warning { background-color: #FFFBEB; color: ${tokens.accent.warn};    border-color: #FDE68A; }
    .badge-error   { background-color: #FEF2F2; color: ${tokens.accent.danger};  border-color: #FECACA; }
    .badge-info    { background-color: #EFF6FF; color: ${tokens.accent.info};    border-color: #BFDBFE; }
    .badge-neutral { background-color: ${tokens.surface.subtle}; color: ${tokens.ink[700]}; border-color: ${tokens.surface.line}; }

    table.data { width: 100%; border-collapse: collapse; }
    table.data th, table.data td {
      padding: 12px 8px; text-align: left;
      border-bottom: 1px solid ${tokens.surface.line};
      font-size: 14px;
    }
    table.data th {
      font-weight: 600; font-size: 11px;
      color: ${tokens.ink[500]}; text-transform: uppercase; letter-spacing: 0.06em;
      border-bottom: 1px solid ${tokens.surface.line};
      background: transparent;
    }
    table.data td.amt, table.data th.amt { text-align: right; font-variant-numeric: tabular-nums; }
    table.data td.qty, table.data th.qty { text-align: center; }
    table.data tr:last-child td { border-bottom: none; }

    .totals { width: 100%; border-collapse: collapse; }
    .totals td { padding: 8px 0; font-size: 14px; }
    .totals .label { color: ${tokens.ink[500]}; }
    .totals .value { text-align: right; color: ${tokens.ink[700]}; font-variant-numeric: tabular-nums; }
    .totals .total-row td {
      padding-top: 14px;
      border-top: 2px solid ${accent};
      font-size: 16px; font-weight: 700; color: ${tokens.ink[900]};
    }

    .grid-2 { width: 100%; }
    .grid-2 td { width: 50%; vertical-align: top; padding-right: 12px; }
    .grid-2 td:last-child { padding-right: 0; padding-left: 12px; }

    /* ----- Tables in body (used by invoice items) — calm, ledger-like ----- */
    .body table:not(.totals):not(.grid-2):not(.container) {
      width: 100%; border-collapse: collapse;
    }
    .body table:not(.totals):not(.grid-2):not(.container) th,
    .body table:not(.totals):not(.grid-2):not(.container) td {
      padding: 14px 0; text-align: left;
      border-bottom: 1px solid ${tokens.surface.line};
      font-size: 15px; color: ${tokens.ink[700]};
    }
    .body table:not(.totals):not(.grid-2):not(.container) th {
      font-weight: 500; font-size: 13px;
      color: ${tokens.ink[500]};
      border-bottom: 1px solid ${tokens.surface.line};
      padding: 6px 0 14px;
      background: transparent; text-transform: none; letter-spacing: 0;
    }
    .amount { color: ${tokens.ink[900]}; font-variant-numeric: tabular-nums; }

    /* ----- Legacy aliases (keep child templates rendering unchanged) ----- */
    .email-wrapper { width: 100%; padding: 32px 16px; }
    .email-container { max-width: 560px; margin: 0 auto; }
    /* Children use .card heavily — render quiet, no border, just spacing. */
    .card { padding: 0; margin: 24px 0; background-color: transparent; border: 0; }
    .card-accent { border-left: 2px solid ${accent}; padding-left: 16px; }
    .section-title { font-size: 17px; font-weight: 600; color: ${tokens.ink[900]}; margin-bottom: 14px; }
    .mt-4 { margin-top: 24px; }
    .mb-4 { margin-bottom: 24px; }

    .code-link {
      word-break: break-all; font-family: ${tokens.font.mono};
      font-size: 12px; color: ${accent};
    }

    @media only screen and (max-width: 600px) {
      .wrapper { padding: 24px 20px; }
      .header { padding: 4px 0 24px; }
      .footer { margin-top: 40px; padding: 32px 0 8px; }
      .info-label { display: block; min-width: 0; margin-bottom: 2px; }
      .btn { display: block; width: 100%; text-align: center; }
      .grid-2 td { display: block; width: 100% !important; padding: 0 0 24px !important; }
    }

    @media (prefers-color-scheme: dark) {
      body, .wrapper { background-color: #0B0B0F !important; }
      .container { background-color: #0B0B0F !important; }
      .header, .footer { border-color: #1F1F26 !important; }
      h1, h2, h3, .wordmark, .info-value, .totals .total-row td, .amount { color: #F4F4F5 !important; }
      body, p, .totals .value { color: #D4D4D8 !important; }
      .lede, .text-muted, .info-label, .totals .label, .footer p { color: #9CA3AF !important; }
      .body table:not(.totals):not(.grid-2):not(.container) th,
      .body table:not(.totals):not(.grid-2):not(.container) td,
      .divider { border-color: #1F1F26 !important; background-color: #1F1F26 !important; }
      .body table:not(.totals):not(.grid-2):not(.container) td { background-color: transparent !important; }
      .body table:not(.totals):not(.grid-2):not(.container) th { color: #9CA3AF !important; }
    }
  </style>
</head>
<body>
  ${preheader ? `<div class="preheader">${escapeHtml(preheader)}</div>` : ''}
  <div class="wrapper">
    <table role="presentation" class="container" cellpadding="0" cellspacing="0" align="center" width="560">
      <tr><td>
        <div class="header">
          ${wordmark}
          ${options.headerSubline ? `<div class="header-subline">${escapeHtml(options.headerSubline)}</div>` : ''}
        </div>
        <div class="body">
          ${content}
        </div>
        <div class="footer">
          <p>${footerText}</p>
          <p>
            <a href="${escapeAttr(cfg.appUrl)}">${escapeHtml(stripProtocol(cfg.appUrl))}</a>
            &nbsp;&middot;&nbsp;
            <a href="mailto:${escapeAttr(cfg.supportEmail)}">${escapeHtml(cfg.supportEmail)}</a>
          </p>
        </div>
      </td></tr>
    </table>
  </div>
</body>
</html>`;
}

/** Plain-text fallback generated from arbitrary HTML. */
export function generatePlainText(content: string): string {
  return content
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

function stripProtocol(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}
