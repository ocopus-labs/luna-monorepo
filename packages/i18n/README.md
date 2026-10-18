# @ocopus/i18n

Luna's UI words in English, Hindi and Marathi ([Paraglide JS 2](https://paraglidejs.com/) / inlang), and the rules for choosing a language and formatting numbers and dates. Plan: `tmp-inv/i18n-plan.md` (PR 1 of 6).

| Path                                   | What                                                                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `messages/en.json`                     | **The source.** Every key is added here first, in the same PR as the UI that uses it.                                               |
| `messages/hi.json`, `messages/mr.json` | Translations. **Need native-speaker review** (see below).                                                                           |
| `areas.json`                           | Key prefixes (`shell_`, `auth_`, …) and which areas are _shipped_ (hi/mr must be complete).                                         |
| `glossary.md`                          | Restaurant words in hi/mr: what staff actually say. Use it for every translation.                                                   |
| `project.inlang/settings.json`         | inlang project: base `en`, locales `en hi mr`, the message-format plugin loaded from `node_modules` (no network at build).          |
| `paraglide.options.mjs`                | Compiler options shared by `scripts/compile.mjs` and the web app's Vite plugin.                                                     |
| `src/locale.ts`                        | `resolveLocale`, `toLunaLocale`, `formattingLocale` (always `en-IN` for numbers), `dateLocale` (local month names, Western digits). |
| `src/paraglide/`                       | Generated, gitignored. `build` (`i18n:compile`) writes it; turbo runs it before anything that depends on this package.              |

## Using a message

```svelte
<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
</script>

<Button>{m.common_retry()}</Button>
<p>{m.auth_resend_in({ seconds })}</p>
```

- **Call messages in markup or in a `$derived`, never in a plain `const`.** The browser's `getLocale()` reads a rune (`apps/web/src/lib/i18n/locale.svelte.ts`), so a call in markup re-renders when the language changes. A string saved in a `const` at mount keeps the old language.
- `m.key()` only, never `m[someKey]`: a static name lets each route chunk carry only the messages it uses. For a map from a domain id to words, write the map out (`apps/web/src/lib/i18n/labels.ts`).
- A sentence with a link or bold text inside stays **one** message with a slot, rendered by `RichText` (`m.auth_register_terms({ terms: slot('terms'), privacy: slot('privacy') })`). Never join translated fragments: word order differs in Hindi and Marathi.
- Plurals use inlang variants (`en`, `hi` and `mr` all have `one`/`other`; in Hindi `one` also covers 0):

  ```json
  "shell_user_unsent_personal": [{
    "declarations": ["input count", "local countPlural = count: plural"],
    "selectors": ["countPlural"],
    "match": { "countPlural=one": "{count} action is …", "countPlural=other": "{count} actions are …" }
  }]
  ```

- Money, counts and quantities never go through a message's own formatting: format them with client-core (`formatMoney`, `formatCount`), which is `en-IN` (Western digits, lakh grouping) in every language, then pass the string in. Bills and GST invoices stay English (decision D1).
- Platform admin (`/admin`) stays English (decision D3); the raw-strings guard exempts it.

## Adding a string

1. Add the key to `messages/en.json`. Name it `<area>_<screen or thing>_<what>`, snake_case: `auth_login_title`, `shell_user_sign_out`, `common_cancel`. The area must be in `areas.json`. Reuse `common_*` for words like Cancel, Retry, Close.
2. Add the same key to `hi.json` and `mr.json` (write it with `glossary.md`; mark it for review in the PR). If the area isn't `shipped` yet you may leave it out: the check warns and English shows.
3. Use it (`m.key()`), and remove the English literal. `ocopus-guards --raw-strings` (web and ui `lint`) fails if a file gains a hard-coded string; when a file loses some, tighten its count with `pnpm --filter web exec ocopus-guards --raw-strings --update-baseline src` (same in `packages/ui`).
4. `pnpm --filter @ocopus/i18n lint` (also run by `turbo lint` and `turbo test`) checks: snake_case + area, hi/mr complete for shipped areas, the same `{placeholders}` as English, nothing stale (in hi/mr but not en), nothing unused, nothing empty.

`vite dev` recompiles on save; elsewhere run `pnpm --filter @ocopus/i18n build`.

## Missing translations

English is the base locale: a key missing from `hi.json`/`mr.json` compiles to the English text, so a screen never shows a raw key. Shipped areas can't have gaps (the check fails); others only warn.

## Translator workflow

1. **Draft.** A developer (or an LLM pass with `glossary.md` and the screen in the prompt) fills `hi.json`/`mr.json` in the same PR as the English. Short, polite, everyday words (`आप` / `तुम्ही`); keep the English loanwords staff use (ऑर्डर, बिल, टेबल, KOT, POS, GST, UPI).
2. **Review.** A native speaker who works in a restaurant (proposal D4: one per language from the pilot businesses) reads the JSON _and_ the screens: run the app, pick हिन्दी or मराठी on the sign-in screen, or Account › Language. Legal and consent text goes to a professional translator.
3. **In context.** Hindi and Marathi run 10–35 % wider than English: check buttons, chips and nav labels at 360 px and 1280 × 800 (tablet). Typography for Devanagari (line height, no letter-spacing or capitals) is in `@ocopus/ui/styles.css` under `:lang(hi), :lang(mr)`.
4. Corrections are plain edits to the JSON files; no code change needed.

**Status at PR 1: every hi and mr string is a first draft by the build agent and needs native-speaker review.**

## Bundle and offline

- Messages compile to one ES module per message (`outputStructure: 'message-modules'`), each holding its en/hi/mr text. A route chunk carries only the messages it calls: the login page's chunk has auth words, not POS words.
- They are code: the service worker precaches them and the Android/Windows apps (`build:spa`) bundle them, so switching language works offline with no request.
- The Devanagari font (`@fontsource-variable/noto-sans-devanagari`, weight axis, devanagari subset only, about 118 KB woff2) has a `unicode-range`, so English screens never download it at runtime; it is in the precache like Inter.

## Choosing the language

`resolveLocale` (first match wins): this device's override (Account › This device; a shared kitchen tablet) → the signed-in person's preference (`User.preferences.language`, set in Account › Language or on the sign-in screen) → the business default (slot ready; Settings › General doesn't offer it yet) → for guests only, the browser → English. The web app mirrors the result to `localStorage` and the `ocopus-locale` cookie, so SSR paints `<html lang>` and the first render in it, and the SPA's inline bootstrap does the same before first paint.
