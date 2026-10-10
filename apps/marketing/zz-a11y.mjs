import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const BASE = 'http://localhost:4321';
const routes = ['/', '/pricing', '/contact', '/privacy', '/terms', '/404'];
const browser = await chromium.launch();
const out = {};
for (const w of [1280, 320]) {
  for (const motion of ['reduce']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, reducedMotion: motion });
    const page = await ctx.newPage();
    for (const r of routes) {
      await page.goto(BASE + r, { waitUntil: 'networkidle' });
      const key = `${w} ${r}`;
      const res = {};
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']).analyze();
      res.axe = axe.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, nodes: v.nodes.slice(0,4).map(n => n.target.join(' ') + ' :: ' + (n.failureSummary||'').replace(/\s+/g,' ').slice(0,220)) }));
      res.incomplete = axe.incomplete.filter(v=>v.id==='color-contrast').map(v => ({ id: v.id, n: v.nodes.length, nodes: v.nodes.slice(0,6).map(n => n.target.join(' ') + ' :: ' + (n.any?.[0]?.message||'').slice(0,160)) }));
      res.struct = await page.evaluate(() => ({
        h1: document.querySelectorAll('h1').length,
        headings: [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(h => h.tagName + ':' + h.textContent.trim().replace(/\s+/g,' ').slice(0,50)),
        landmarks: [...document.querySelectorAll('header,nav,main,footer,aside,[role=region],section[aria-labelledby],article')].map(e => e.tagName.toLowerCase() + (e.getAttribute('aria-label')? '['+e.getAttribute('aria-label')+']':'')).join(','),
        lang: document.documentElement.lang,
        title: document.title,
        imgs: [...document.querySelectorAll('img')].map(i => (i.alt||'(EMPTY)').slice(0,40)),
        svgs: [...document.querySelectorAll('svg')].filter(s => s.getAttribute('aria-hidden')!=='true' && !s.getAttribute('aria-label')).length,
      }));
      // reflow
      res.reflow = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const sw = document.documentElement.scrollWidth;
        const offenders = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.right > vw + 1 && !e.closest('.overflow-x-auto') && getComputedStyle(e).position!=='fixed'; }).slice(0,8).map(e => e.tagName.toLowerCase()+'.'+[...e.classList].join('.')+' r='+Math.round(e.getBoundingClientRect().right));
        const scrollers = [...document.querySelectorAll('.overflow-x-auto')].map(e => ({ sw: e.scrollWidth, cw: e.clientWidth }));
        return { vw, sw, offenders, scrollers };
      });
      // text spacing
      await page.addStyleTag({ content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }' });
      res.spacing = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const sw = document.documentElement.scrollWidth;
        const clipped = [...document.querySelectorAll('body *')].filter(e => { const cs = getComputedStyle(e); return (e.scrollWidth > e.clientWidth + 1 && cs.overflowX !== 'visible' && !e.classList.contains('overflow-x-auto')) || (e.scrollHeight > e.clientHeight + 1 && cs.overflowY === 'hidden' && e.clientHeight>2); }).slice(0,6).map(e=>e.tagName.toLowerCase()+'.'+[...e.classList].join('.'));
        const over = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.right > vw + 1 && !e.closest('.overflow-x-auto') && getComputedStyle(e).position!=='fixed'; }).slice(0,6).map(e => e.tagName.toLowerCase()+'.'+[...e.classList].join('.')+' "'+(e.textContent||'').trim().slice(0,20)+'" r='+Math.round(e.getBoundingClientRect().right));
        const hdr = document.querySelector('header > div'); const hb = hdr.getBoundingClientRect();
        const hdrOverflow = [...hdr.querySelectorAll('a')].filter(a => { const b = a.getBoundingClientRect(); return b.width && (b.bottom > hb.bottom+1 || b.top < hb.top-1); }).map(a=>a.textContent.trim());
        return { sw, vw, clipped, over, hdrOverflow };
      });
      out[key] = res;
    }
    await ctx.close();
  }
}
console.log(JSON.stringify(out, null, 1));
await browser.close();
