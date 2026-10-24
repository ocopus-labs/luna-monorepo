# @ocopus/i18n

Luna's UI words in English, Hindi and Marathi ([Paraglide JS 2](https://paraglidejs.com/) / inlang), and the rules for choosing a language and formatting numbers and dates. Plan: `tmp-inv/i18n-plan.md` (PR 1: foundation, shell, auth; PR 2: staff operations and API errors).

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

## Nouns per vertical (I18N-1)

A restaurant's "Menu" is a salon's "Services" and a shop's "Products". The vertical is `@ocopus/domain`'s `verticalOf(business.type)` (`BUSINESS_TYPE_VERTICALS`: restaurant, cafe, bar, food truck → `restaurant`; salon, spa, clinic → `services`; retail → `retail`; gym, other and unknown types → `default`). In the web app, `businessVertical()` (`apps/web/src/lib/i18n/vertical.ts`) reads it from the tenant layout's context (`restaurant` outside a business).

- **A noun on its own** (a heading, a nav label, a tab): `noun(kind, vertical)` from `@ocopus/i18n/nouns`. Kinds: `catalog`, `catalogItem`, `catalogItems`, `order`, `orders`, `station`, `ticket`, `table`, `customer` (messages `noun_*`).
- **A sentence that names one** gets its own variants on a `vertical` input, never an interpolated noun (Hindi and Marathi verbs agree with the noun's gender and number):

  ```json
  "catalog_ro_view": [{
    "declarations": ["input vertical"],
    "selectors": ["vertical"],
    "match": {
      "vertical=restaurant": "You can view the menu. A manager or owner can change it.",
      "vertical=services": "You can view the services. …",
      "vertical=retail": "You can view the catalog. …",
      "vertical=*": "You can view the catalog. …"
    }
  }]
  ```

  Call it `m.catalog_ro_view({ vertical })`. The `restaurant` variant keeps today's words: `test/restaurant-wording.test.ts` compares every such key with the pre-I18N-1 text frozen in `test/fixtures/restaurant-wording.json` (add a converted key there). hi/mr need the same four variants.

## Adding a string

1. Add the key to `messages/en.json`. Name it `<area>_<screen or thing>_<what>`, snake_case: `auth_login_title`, `shell_user_sign_out`, `common_cancel`. The area must be in `areas.json`. Reuse `common_*` for words like Cancel, Retry, Close.
2. Add the same key to `hi.json` and `mr.json` (write it with `glossary.md`; mark it for review in the PR). If the area isn't `shipped` yet you may leave it out: the check warns and English shows.

   Shortcut for steps 1–2: write a fragment `{ "pos_ticket_title": { "en": "…", "hi": "…", "mr": "…" } }` and run `pnpm --filter @ocopus/i18n i18n:add <fragment.json>`. It merges into all three files in sorted order, refuses a key that already exists with different English, and takes a lock, so several people (or agents) converting areas at once don't overwrite each other.

3. Use it (`m.key()`), and remove the English literal. `ocopus-guards --raw-strings` (web and ui `lint`) fails if a file gains a hard-coded string; when a file loses some, tighten its count with `pnpm --filter web exec ocopus-guards --raw-strings --update-baseline src` (same in `packages/ui`).
4. `pnpm --filter @ocopus/i18n lint` (also run by `turbo lint` and `turbo test`) checks: snake_case + area, hi/mr complete for shipped areas, the same `{placeholders}` as English, nothing stale (in hi/mr but not en), nothing unused, nothing empty.

`vite dev` recompiles on save; elsewhere run `pnpm --filter @ocopus/i18n build`.

## API errors (`err_<code>`)

Every code in `ERROR_CODES` (`@ocopus/domain`) outside `socket` has a sentence `err_<code in lowercase>` (`ITEM_OUT_OF_STOCK` → `err_item_out_of_stock`), mapped in `packages/client-core/src/errors/error-messages.ts`; `client-core/test/errors-i18n.test.ts` fails on a code with no sentence in en, hi or mr. A new code needs a row there and its three texts.

`toPresentedError` picks the words: a handler's own copy (a message function) → outside English, the code's sentence → the server's `message` (English; in English it is shown as is, since it names the item or table) → a status sentence (`err_status_*`; never a raw code). Generic sentences name nothing. When the API puts names in `details` (`{ item: 'Paneer Tikka' }`), add a named form to `NAMED_ERROR_MESSAGES` (`err_<code>_named`, `params: ['item']`, optional `when: { reason: '…' }` to pick between throws); it is used only when every param is a non-empty string or a number. The table is its own lazily loaded chunk (`loadErrorMessages()` at app start and in the server's `init`).

## The en-XA pseudo-locale

`I18N_PSEUDO=1 pnpm --filter web dev` replaces English with accented, ~35 % longer text plus a Devanagari conjunct (`[Ŝàṽé क्ष··]`), compiled from a generated `.pseudo/` copy (`scripts/pseudo.mjs`; gitignored). Untranslated strings stand out as plain English, and clipping or overflow shows before a translator sees the screen. Hindi and Marathi stay real. The web Vite config refuses `vite build` with it set. The Playwright smoke (`apps/web/tests/e2e/i18n-staff.spec.ts`, `E2E_PSEUDO=1` against that dev server) checks POS, KDS and tables at 1280 × 800 and 360 × 740.

## Missing translations

English is the base locale: a key missing from `hi.json`/`mr.json` compiles to the English text, so a screen never shows a raw key. Shipped areas can't have gaps (the check fails); others only warn.

## Translator workflow

1. **Draft.** A developer (or an LLM pass with `glossary.md` and the screen in the prompt) fills `hi.json`/`mr.json` in the same PR as the English. Short, polite, everyday words (`आप` / `तुम्ही`); keep the English loanwords staff use (ऑर्डर, बिल, टेबल, KOT, POS, GST, UPI).
2. **Review.** A native speaker who works in a restaurant (proposal D4: one per language from the pilot businesses) reads the JSON _and_ the screens: run the app, pick हिन्दी or मराठी on the sign-in screen, or Account › Language. Legal and consent text goes to a professional translator.
3. **In context.** Hindi and Marathi run 10–35 % wider than English: check buttons, chips and nav labels at 360 px and 1280 × 800 (tablet). Typography for Devanagari (line height, no letter-spacing or capitals) is in `@ocopus/ui/styles.css` under `:lang(hi), :lang(mr)`.
4. Corrections are plain edits to the JSON files; no code change needed.

**I18N-1 (nouns per vertical): the services, retail and default variants in hi/mr are first drafts and need native-speaker review like the rest.**

**Status at PR 5: every hi and mr string (shell, auth, staff operations, API errors, guest pages, back office, server messages) is a first draft by the build agent and needs native-speaker review.** Legal and consent text (privacy notices, consent, deletion, DSR forms, unsubscribe) needs a professional translator.

## Printed tickets and bills (PR 3)

The `print_` area holds the printed words; `@ocopus/print` itself carries no catalogue and takes a `labels` object (client-core `kotLabels(locale)` builds it with `{ locale }`, so a kitchen printer prints its own language whatever the screen shows).

- **KOT = the printing device's language** (decision D2): each printer can be set to a language (`/device/printers` › a printer › Ticket language); otherwise it follows this device. The whole ticket is in it: fixed words, the order type, removals (`print_without`: "No onion", "बिना onion", "onion नको"; the ingredient stays the menu's word) and the item name when the menu has a translation (PR 4's `translations`), else the stored name. The browser KOT (`KotTicket.svelte`) uses the screen's language.
- **Bills = English + a local line** (decision D1, `billLocalLine`, on by default): under the English, the item's name in the receipt printer's language (only when the menu has a different one) and `print_receipt_thanks`. GSTIN, bill and invoice numbers, dates, tax lines and amounts never change and stay Latin text with 0–9.
- **Hindi and Marathi print as images.** No ESC/POS code page has Devanagari, so the hybrid encoder (`encodeHybrid`) draws only those lines as `GS v 0` bands on a canvas, after loading the bundled Noto Sans Devanagari, and keeps every Latin line as text (an English ticket is byte-for-byte the text one). A device that can't draw (no canvas) prints English.
- **API PDFs stay English** (plan R6). Devanagari names and the ₹ sign in them are set in an embedded Noto Sans Devanagari subset (`@fontsource/noto-sans-devanagari`), since Helvetica has neither. The API's thermal `PrintService` is text-only and English.
- Check shapes without a printer: `node apps/web/scripts/print-preview.mjs <dir>` renders en/hi/mr KOTs and bills at 58 and 80 mm in headless Chromium through the real encoder.

## Bundle and offline

- Messages compile to one ES module per message (`outputStructure: 'message-modules'`), each holding its en/hi/mr text. A route chunk carries only the messages it calls: the login page's chunk has auth words, not POS words.
- They are code: the service worker precaches them and the Android/Windows apps (`build:spa`) bundle them, so switching language works offline with no request.
- The Devanagari font (`@fontsource-variable/noto-sans-devanagari`, weight axis, devanagari subset only, about 118 KB woff2) has a `unicode-range`, so English screens never download it at runtime; it is in the precache like Inter.

## Choosing the language

`resolveLocale` (first match wins): this device's override (Account › This device; a shared kitchen tablet) → the signed-in person's preference (`User.preferences.language`, set in Account › Language or on the sign-in screen; `null` = "Business default") → the business's default staff language (Settings › General › Staff language, `Restaurant.settings.language`; the last business opened is kept on the device as `ocopus:business-locale` for the account screens and cold starts) → for guests only, the browser → English. A stored `en-IN` is the pre-PR-5 default and counts as "not chosen"; choosing English stores `en`. The web app mirrors the result to `localStorage` and the `ocopus-locale` cookie, so SSR paints `<html lang>` and the first render in it, and the SPA's inline bootstrap does the same before first paint.

## Server messages (PR 5)

The API renders emails, SMS, push and WhatsApp in the **recipient's** language, from typed per-locale records (a missing hi/mr text is a compile error), not from this catalogue (the API is CommonJS and the texts are few):

- `apps/api/src/lib/i18n/locale.ts`: the chains. Staff: their choice → the business default → `en`. Guests: the language they ordered in (`customerInfo.locale`) if the business still offers it → its default guest language → `en`. `recipients.ts` loads them in one or two reads.
- Copy: `lib/i18n/email-copy.ts` (sign-in codes, welcome, team invitation, data export, daily summary email), `lib/i18n/sms.ts` (guest sign-in code; `smsLength` counts GSM-7 / UCS-2 segments: Devanagari is 70 per SMS, 67 per part), `modules/notification/order-sms-copy.ts` (guest order SMS), `modules/push/push-copy.ts`, `modules/daily-summary/daily-summary-copy.ts` (lines, subject and the WhatsApp `daily_summary_v1` body per language).
- WhatsApp: each language is a Meta translation of the same template; list the approved ones in `WHATSAPP_TEMPLATE_LANGUAGES` (`en,hi,mr`; default `en`). Until then hi/mr recipients get the English template on WhatsApp and their language by email.
- India SMS (DLT): each language's SMS wording must be registered with the provider before going live with a real gateway.
- Stay English on purpose: receipts and invoices (bills, D1/R6), platform billing notices, legal notices (privacy requests, retention, breach, sub-processors) until professionally translated, and campaign emails (the owner's words).
- `apps/web/src/lib/pwa/offline-page.ts` carries all three languages and picks the device's; Android's native strings are in `apps/mobile/android/app/src/main/res/values-{hi,mr}`.
