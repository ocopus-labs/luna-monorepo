import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain/browser';
import { PALETTE_HEX } from './colors.generated';

/**
 * `/offline.html` (pwa-brief §4.7, §5.5, PWA-06): the page the service
 * worker shows when a staff navigation fails at the network layer. Self-
 * contained: inline CSS with the token colours (light and dark through
 * `prefers-color-scheme`), the Solar `wi-fi-off` glyph inline, no data, and
 * one script that reloads when the device is back online.
 *
 * Plain HTML on purpose: it is served and precached outside Svelte, so it
 * can't use `packages/ui`. The Retry button copies the `Button` look.
 */

/**
 * The page's words in each launch language (i18n PR 5). The page is
 * precached once for every language, so it carries all three and an inline
 * script picks the device's (the same storage keys as `src/app.html`:
 * device override → person → business default), else English. `{app}` is
 * the escaped app name. First drafts for native-speaker review.
 */
export const OFFLINE_COPY = {
  en: {
    title: "You're offline",
    body: "{app} can't reach the internet. A sale you already started in the POS is saved on this device, so you can finish it when you're back.",
    retry: 'Retry',
  },
  hi: {
    title: 'आप ऑफ़लाइन हैं',
    body: '{app} इंटरनेट से कनेक्ट नहीं हो पा रहा। POS में शुरू की गई बिक्री इस डिवाइस पर सेव है, इंटरनेट लौटने पर उसे पूरा कर सकते हैं।',
    retry: 'फिर से कोशिश करें',
  },
  mr: {
    title: 'तुम्ही ऑफलाइन आहात',
    body: '{app} इंटरनेटशी कनेक्ट होऊ शकत नाही. POS मध्ये सुरू केलेली विक्री या डिव्हाइसवर सेव्ह आहे, इंटरनेट परत आल्यावर ती पूर्ण करू शकता.',
    retry: 'पुन्हा प्रयत्न करा',
  },
} as const;

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Solar wi-fi-off, linear (packages/ui glyphs.generated.ts).
const WIFI_OFF =
  '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.5"><path d="M22 2L2 22"/><path d="M12.959 14.5085C13.8293 14.7027 14.6585 15.1642 15.3339 15.8931"/><path d="M5.33301 12.295C7.78006 9.65377 11.2376 8.76794 14.3625 9.63754"/><path d="M16.7622 10.7053C17.4423 11.1355 18.0831 11.6654 18.6665 12.2951"/><path d="M2 8.69694C6.38843 3.96024 12.9434 2.98729 18.2219 5.77811"/><path d="M20.3218 7.14575C20.9088 7.60795 21.4703 8.12503 22.0002 8.69699"/><path stroke-linejoin="round" d="M12.0176 19.4644H12.0177"/></g>';

export function offlinePage(appName: string): string {
  const light = PALETTE_HEX[DEFAULT_BUSINESS_PALETTE].light;
  const dark = PALETTE_HEX[DEFAULT_BUSINESS_PALETTE].dark;
  const name = escape(appName);
  const wordsIn = (t: (typeof OFFLINE_COPY)[keyof typeof OFFLINE_COPY]) => ({
    // Our own constant copy (no markup); only the app name is outside text.
    title: t.title,
    body: t.body.replace('{app}', name),
    retry: t.retry,
  });
  const words = {
    en: wordsIn(OFFLINE_COPY.en),
    hi: wordsIn(OFFLINE_COPY.hi),
    mr: wordsIn(OFFLINE_COPY.mr),
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="${light.background}">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${dark.background}">
<meta name="robots" content="noindex">
<title>${words.en.title} · ${name}</title>
<style>
:root{--bg:${light.background};--fg:${light.foreground};--muted:${light['muted-foreground']};--primary:${light.primary};--on-primary:${light['primary-foreground']};--ring:${light.ring};color-scheme:light dark}
@media (prefers-color-scheme: dark){:root{--bg:${dark.background};--fg:${dark.foreground};--muted:${dark['muted-foreground']};--primary:${dark.primary};--on-primary:${dark['primary-foreground']};--ring:${dark.ring}}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--bg);color:var(--fg)}
body{display:grid;place-items:center;min-height:100dvh;padding:1.5rem;font:400 0.9375rem/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:28rem;display:flex;flex-direction:column;align-items:flex-start;gap:0.75rem}
svg{width:2rem;height:2rem;color:var(--muted)}
h1{margin:0.5rem 0 0;font-size:1.25rem;line-height:1.75rem;font-weight:600;letter-spacing:-0.01em}
p{margin:0;color:var(--muted);text-wrap:pretty}
button{margin-top:0.75rem;display:inline-flex;align-items:center;justify-content:center;height:2.75rem;padding:0 1.25rem;border:0;border-radius:0.625rem;background:var(--primary);color:var(--on-primary);font:500 0.875rem/1 inherit;cursor:pointer}
button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
</style>
</head>
<body>
<main>
<svg viewBox="0 0 24 24" aria-hidden="true">${WIFI_OFF}</svg>
<h1 id="t">${words.en.title}</h1>
<p id="b">${words.en.body}</p>
<button id="r" type="button" onclick="location.reload()">${words.en.retry}</button>
</main>
<script>
(function(){var W=${JSON.stringify(words).replace(/</g, '\u003c')};var l;try{l=localStorage.getItem('ocopus:device-locale')||localStorage.getItem('ocopus:locale')||localStorage.getItem('ocopus:business-locale')}catch(e){}
var w=W[l];if(!w||l==='en')return;document.documentElement.lang=l;document.title=w.title+document.title.slice(document.title.indexOf(' · '));
['t','b','r'].forEach(function(id,i){document.getElementById(id).innerHTML=w[['title','body','retry'][i]]})})();
addEventListener('online',function(){location.reload()})
</script>
</body>
</html>
`;
}
