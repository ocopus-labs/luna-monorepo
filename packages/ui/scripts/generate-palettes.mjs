#!/usr/bin/env node
/**
 * Generates the three OKLCH palettes (Ledger, Graphite, Stone), maps them
 * onto the semantic tokens, and checks WCAG contrast for every text and
 * control pair (docs/frontend/design/theme-options.md).
 *
 *   node scripts/generate-palettes.mjs palettes.css
 *
 * Writes the palette blocks to the given file and prints the contrast table;
 * paste the blocks into src/styles.css.
 */
import fs from 'node:fs';
function oklchToSrgb(L, C, H) {
  const h = (H * Math.PI) / 180, a = C * Math.cos(h), b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b, m_ = L - 0.1055613458 * a - 0.0638541728 * b, s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, bb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [r, g, bb].map((x) => Math.min(1, Math.max(0, x)));
}
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const parse = (s) => s.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)/).slice(1).map(Number);
const cr = (x, y) => { const a = lum(oklchToSrgb(...parse(x))), b = lum(oklchToSrgb(...parse(y))); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
const ok = (L, C, H) => `oklch(${L.toFixed(3)} ${C.toFixed(3)} ${H})`;
const STEPS = { 0: 0.995, 25: 0.985, 50: 0.972, 75: 0.958, 100: 0.94, 150: 0.912, 200: 0.87, 300: 0.74, 400: 0.6, 500: 0.5, 600: 0.43, 700: 0.36, 750: 0.31, 800: 0.27, 850: 0.235, 900: 0.205, 950: 0.172, 975: 0.155 };
const themes = {
  ledger: { label: 'Ledger: green-grey neutral, deep green', nH: 160, nC: 0.006, nCdark: 0.008, canvas: [0.938, 0.008], canvasDark: [0.118, 0.008], panelDark: [0.3, 0.06, 158], acc: { light: [0.4, 0.085, 158], dark: [0.78, 0.115, 158], softL: [0.95, 0.03, 158], softD: [0.29, 0.05, 158] } },
  graphite: { label: 'Graphite: cool graphite, ink blue', nH: 260, nC: 0.006, nCdark: 0.009, canvas: [0.942, 0.008], canvasDark: [0.118, 0.009], panelDark: [0.3, 0.07, 262], acc: { light: [0.47, 0.13, 262], dark: [0.74, 0.11, 262], softL: [0.955, 0.02, 262], softD: [0.29, 0.045, 262] } },
  stone: { label: 'Stone: off-white stone, near-black', nH: 70, nC: 0.004, nCdark: 0.004, canvas: [0.945, 0.005], canvasDark: [0.12, 0.004], panelDark: [0.27, 0.004, 70], acc: { light: [0.22, 0.004, 70], dark: [0.95, 0.004, 70], softL: [0.94, 0.004, 70], softD: [0.3, 0.004, 70] } },
};
function ramp(t, dark) { const c = dark ? t.nCdark : t.nC; const r = {}; for (const [k, L] of Object.entries(STEPS)) r[k] = ok(L, c * (L > 0.97 ? 0.6 : 1), t.nH); return r; }
const status = {
  light: { destructive: [0.53, 0.17, 27], success: [0.5, 0.11, 155], warning: [0.78, 0.13, 78], info: [0.5, 0.12, 252],
    soft: { destructive: [[0.962, 0.022, 27], [0.45, 0.14, 27]], success: [[0.962, 0.025, 155], [0.4, 0.085, 155]], warning: [[0.968, 0.04, 85], [0.45, 0.095, 65]], info: [[0.962, 0.02, 252], [0.42, 0.11, 255]] } },
  dark: { destructive: [0.68, 0.15, 25], success: [0.74, 0.12, 155], warning: [0.8, 0.12, 78], info: [0.72, 0.11, 252],
    soft: { destructive: [[0.29, 0.06, 25], [0.86, 0.07, 25]], success: [[0.29, 0.045, 155], [0.86, 0.08, 155]], warning: [[0.3, 0.05, 75], [0.88, 0.09, 85]], info: [[0.29, 0.05, 255], [0.86, 0.06, 252]] } },
};
function tokens(t, dark) {
  const n = ramp(t, dark), a = t.acc, s = dark ? status.dark : status.light;
  const P = dark ? a.dark : a.light;
  const tk = dark ? {
    canvas: ok(t.canvasDark[0], t.canvasDark[1], t.nH), background: n[975], foreground: n[25], card: n[950], 'card-foreground': n[25], popover: n[900], 'popover-foreground': n[25],
    muted: n[900], 'muted-foreground': ok(0.68, t.nCdark, t.nH), accent: ok(...a.softD), 'accent-foreground': ok(0.9, a.dark[1] * 0.5, a.dark[2]),
    border: n[850], input: ok(0.485, t.nCdark, t.nH), ring: ok(P[0], P[1], P[2]),
    primary: ok(...P), 'primary-foreground': t === themes.stone ? n[950] : ok(0.18, P[1] * 0.4, P[2]),
    'accent-panel': ok(t.panelDark[0], t.panelDark[1], t.panelDark[2]), 'accent-panel-foreground': ok(0.965, Math.min(0.02, t.panelDark[1] * 0.4), t.panelDark[2]), 'accent-panel-raised': ok(t.panelDark[0] + 0.07, t.panelDark[1] * 0.75, t.panelDark[2]),
    secondary: n[850], 'secondary-foreground': n[25], sidebar: n[975], 'sidebar-foreground': n[25], 'sidebar-border': n[850], 'sidebar-accent': n[850], 'sidebar-accent-foreground': n[0],
  } : {
    canvas: ok(t.canvas[0], t.canvas[1], t.nH), background: n[25], foreground: n[900], card: n[0], 'card-foreground': n[900], popover: n[0], 'popover-foreground': n[900],
    muted: n[75], 'muted-foreground': n[500], accent: ok(...a.softL), 'accent-foreground': ok(0.32, a.light[1] * 0.8, a.light[2]),
    border: n[150], input: ok(0.655, t.nC, t.nH), ring: ok(t === themes.stone ? 0.45 : P[0] + 0.04, t === themes.stone ? 0.004 : P[1], P[2]),
    primary: ok(...P), 'primary-foreground': n[0], secondary: n[75], 'secondary-foreground': n[900],
    'accent-panel': ok(...P), 'accent-panel-foreground': n[0], 'accent-panel-raised': n[0],
    sidebar: n[50], 'sidebar-foreground': n[900], 'sidebar-border': n[150], 'sidebar-accent': n[100], 'sidebar-accent-foreground': n[950],
  };
  for (const k of ['destructive', 'success', 'warning', 'info']) {
    tk[k] = ok(...s[k]);
    tk[`${k}-foreground`] = k === 'warning' ? ok(dark ? 0.22 : 0.28, 0.05, 60) : dark ? ok(0.18, 0.03, s[k][2]) : ok(0.985, 0.008, s[k][2]);
    tk[`${k}-soft`] = ok(...s.soft[k][0]); tk[`${k}-soft-foreground`] = ok(...s.soft[k][1]);
  }
  return tk;
}
const report = [];
const pairs = [['accent-panel-foreground', 'accent-panel'], ['foreground', 'accent-panel-raised'], ['foreground', 'canvas'], ['muted-foreground', 'canvas'], ['foreground', 'background'], ['muted-foreground', 'background'], ['muted-foreground', 'muted'], ['foreground', 'card'], ['primary-foreground', 'primary'], ['primary', 'background'], ['accent-foreground', 'accent'], ['destructive', 'background'], ['destructive-foreground', 'destructive'], ['success-soft-foreground', 'success-soft'], ['warning-soft-foreground', 'warning-soft'], ['destructive-soft-foreground', 'destructive-soft'], ['info-soft-foreground', 'info-soft'], ['warning-foreground', 'warning'], ['success', 'background'], ['ring', 'background'], ['input', 'background']];
let css = '';
for (const [name, t] of Object.entries(themes)) {
  for (const dark of [false, true]) {
    const tk = tokens(t, dark);
    css += `\n:root[data-palette='${name}']${dark ? '.dark' : ''} {\n` + Object.entries(tk).map(([k, v]) => `  --${k}: ${v};`).join('\n') + '\n}\n';
    for (const [x, y] of pairs) { const r = cr(tk[x], tk[y]); const need = ['ring', 'input', 'primary', 'success', 'destructive'].includes(x) && y === 'background' ? 3 : 4.5; report.push(`${name.padEnd(9)} ${dark ? 'dark ' : 'light'} ${x.padEnd(28)} on ${y.padEnd(18)} ${r.toFixed(2)} ${r >= need ? 'ok' : `FAIL<${need}`}`); }
  }
}
fs.writeFileSync(process.argv[2], css);
console.log(report.join('\n'));
