/**
 * UI-3 page-structure probe, run inside the page (`page.evaluate`). Lifted
 * from the UI-0 audit's DOM checks (tmp-inv/ui-audit/scripts/domchecks.js)
 * and the UI-1 shooter: the same truncation, overflow and target rules, cut
 * down to what the page-structure spec asserts. Self-contained: Playwright
 * serialises the function, so it may not use anything from module scope.
 */
export interface ProbeResult {
  /** Numeric or currency text cut by an ellipsis, a clip or a line clamp. */
  truncatedNumeric: { text: string; tag: string; width: number }[];
  /** How far the page itself scrolls sideways (px). */
  pageOverflow: number;
  /** Visible tables whose scroll container scrolls sideways (px each). */
  tableOverflow: { index: number; overflow: number; head: string }[];
  /** Interactive targets in the main area under 40 px either way. */
  smallTargets: { tag: string; w: number; h: number; label: string }[];
}

export function probe(): ProbeResult {
  const root = document.querySelector('#main') ?? document.querySelector('main') ?? document.body;
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
  };
  const hidden = (el: Element) =>
    Boolean(el.closest('.sr-only,[data-sr-only],[aria-hidden="true"],[role=listbox],[role=menu]'));
  const ownText = (el: Element) =>
    [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  const numericRe = /^[\s₹$€£+\-−–(]*\d[\d,.\s]*(%|L|Cr|K|M|B|k)?[)\s]*$/;
  const isNumeric = (t: string) => {
    if (!/\d/.test(t)) return false;
    if (numericRe.test(t) || /^[₹$€£]/.test(t)) return true;
    const compact = t.replace(/\s/g, '');
    return t.replace(/\D/g, '').length / compact.length > 0.6;
  };
  const clips = (s: CSSStyleDeclaration) =>
    s.textOverflow === 'ellipsis' ||
    /hidden|clip/.test(s.overflowX) ||
    s.webkitLineClamp !== 'none';
  const cut = (el: Element, s: CSSStyleDeclaration) =>
    el.scrollWidth > el.clientWidth + 1 ||
    (s.webkitLineClamp !== 'none' && el.scrollHeight > el.clientHeight + 2);

  const truncatedNumeric: ProbeResult['truncatedNumeric'] = [];
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('svg') || hidden(el)) continue;
    const text = ownText(el) || (el.childElementCount === 0 ? (el.textContent ?? '').trim() : '');
    if (!text || !isNumeric(text)) continue;
    const s = getComputedStyle(el);
    if (!clips(s) || !cut(el, s) || !visible(el)) continue;
    truncatedNumeric.push({
      text: text.slice(0, 40),
      tag: el.tagName.toLowerCase(),
      width: el.clientWidth,
    });
  }

  const scrollerOverflow = (el: Element) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (
        /(auto|scroll)/.test(getComputedStyle(p).overflowX) &&
        p.scrollWidth > p.clientWidth + 2
      ) {
        return p.scrollWidth - p.clientWidth;
      }
    }
    return 0;
  };
  const tableOverflow = [...root.querySelectorAll('table')]
    .filter(visible)
    .map((t, index) => ({
      index,
      overflow: scrollerOverflow(t),
      head: (t.querySelector('th')?.textContent ?? '').trim().slice(0, 30),
    }))
    .filter((t) => t.overflow > 0);

  const TARGETS =
    'button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=menuitem]';
  const inlineLink = (el: Element) =>
    el.tagName === 'A' &&
    getComputedStyle(el).display === 'inline' &&
    /^(p|li|span)$/i.test(el.parentElement?.tagName ?? '');
  const smallTargets: ProbeResult['smallTargets'] = [];
  for (const el of root.querySelectorAll(TARGETS)) {
    if (!visible(el) || el.closest('.sr-only') || inlineLink(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.height >= 40 && r.width >= 40) continue;
    const label =
      el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('placeholder') ?? '';
    smallTargets.push({
      tag: el.tagName.toLowerCase(),
      w: Math.round(r.width),
      h: Math.round(r.height),
      label: label.trim().replace(/\s+/g, ' ').slice(0, 30),
    });
  }

  return {
    truncatedNumeric,
    pageOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    tableOverflow,
    smallTargets,
  };
}
