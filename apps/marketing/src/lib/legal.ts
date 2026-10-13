import { BRAND } from './config';

/** Fill the brand placeholders the legal markdown uses ({name}, {endorsed}, {company}, {supportEmail}). */
export function brandText(html: string): string {
  return html
    .replaceAll('{name}', BRAND.name)
    .replaceAll('{endorsed}', BRAND.endorsed)
    .replaceAll('{company}', BRAND.company)
    .replaceAll('{supportEmail}', `<a href="mailto:${BRAND.supportEmail}">${BRAND.supportEmail}</a>`);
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
