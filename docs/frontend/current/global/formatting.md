# Formatting, currency, timezone, i18n, sounds

Paths are relative to `frontend/src/`.

## 1. Currency config (`lib/utils/i18n.ts`)

| Code | Symbol | Decimals | Symbol position | Region → locale used by `formatCurrency` |
|---|---|---|---|---|
| USD | $ | 2 | before | us → en-US |
| EUR | € | 2 | **after** (`"1.234,50 €"`) | eu → de-DE |
| GBP | £ | 2 | before | uk → en-GB |
| JPY | ¥ | 0 | before | jp → ja-JP |
| CAD | C$ | 2 | before | ca → en-CA |
| AUD | A$ | 2 | before | au → en-AU |
| CHF | CHF | 2 | before (no space: `CHF1,234.50`) | **no region**, falls back to us → en-US |
| CNY | ¥ (same as JPY) | 2 | before | cn → zh-CN |
| INR | ₹ | 2 | before | in → hi-IN |
| BRL | R$ | 2 | before | br → pt-BR |

Lines: `CurrencyCode` (`:6-7`), `CURRENCY_CONFIG` (`:46-106`), `REGION_CONFIGS` (`:108-200`, 9 regions with timezone, date format, tax system and measurement system), `CURRENCY_TO_REGION` (`:597-608`).

| Function | Behaviour |
|---|---|
| `formatCurrency(amount, currency='USD')` (`:653-658`) | Picks the region from the currency, uses `Intl.NumberFormat` in decimal style with the configured decimals, then attaches the configured symbol. **An unknown code falls back to the USD config** (`CurrencyFormatter` constructor, `:209`), so a business in any other currency renders with `$`. Amounts are **major units** (rupees, not paise). Used in 44 `.svelte` files, with the currency taken from `business.settings.currency` (about 30 reads). |
| `CurrencyFormatter`, `NumberFormatter`, `DateTimeFormatter`, `MeasurementConverter`, `InternationalizationUtils`, `formatPrice`, `formatDate(date, region)` | Mostly unused helpers. |
| `TaxCalculator`, `calculateOrderTotal` (`:386-425`, `:629-651`) | **Client-side tax maths.** The only caller is `lib/utils/i18n-examples.ts`. It must not survive into the rebuild: POS totals come from `POST /business/:id/orders/quote`. |

The backend doesn't validate currency ([domain-constants.md](domain-constants.md), drift #4).

## 2. Money across currencies (`lib/utils/money.ts`)

`MoneyByCurrency = Record<ISO code, number>` mirrors `backend/src/lib/common/utils/money.util.ts`. It's for figures that span outlets (the franchise and platform dashboards, used in 6 files).

| Function | Rule |
|---|---|
| `moneyEntries(totals)` (`:16-21`) | Non-zero buckets, largest first |
| `soleCurrency(totals)` (`:28-31`) | The code when there's exactly one bucket, otherwise `null` (the caller then can't use a single-value display) |
| `formatMoney(totals, emptyCurrency='INR')` (`:40-49`) | One figure per currency joined with `" · "`. **Never summed.** Empty renders as a formatted 0. |
| `moneyIn(totals, code)` (`:56-58`) | That one bucket, or 0 |

## 3. Timezone (`lib/utils/timezone.ts`)

The rule: render in the **outlet's** IANA zone (`business.timezone`, the promoted column), never in the browser's. Every function takes the zone explicitly, with no default (`:1-16`). It mirrors the backend `date.util.ts` model of half-open intervals and minutes from midnight.

| Function | Purpose |
|---|---|
| `zonedParts(instant, tz)` | `{year,month,day,hour,minute}` using `hourCycle:'h23'`, so midnight is 0 and not 24 (`:28-48`). Formatters are cached per zone. |
| `zonedMinutesOfDay`, `zonedDateKey` (`YYYY-MM-DD`), `todayInZone` | Calendar positioning |
| `shiftDateKey(key, days)`, `formatDateKey(key)` | Date-key arithmetic and display |
| `formatZonedTime(instant, tz)` | Time label in the zone |
| `minutesToWallClock(m)` / `wallClockToMinutes('HH:MM')` | Form round-trip (`null` when invalid) |

Used by 9 files (appointments day and week calendars, schedule, commissions…). **Everything else formats in the browser zone**: `lib/utils/formatting.ts` `formatDate`, `formatDateTime` and `formatTime` (`:9-46`) pass no `timeZone`, and there are 81 direct `toLocale*String` calls in `.svelte` files. Order times, reports and history therefore shift for a user in another zone.

## 4. Date formatting (`lib/utils/formatting.ts`)

| Function | Output | Locale |
|---|---|---|
| `formatDate(s)` | "Mar 28, 2026", or `-` when empty | `en-US` fixed |
| `formatDateShort(s)` | "Mar 28" | browser default |
| `formatDateTime(s)` | "Mar 28, 2026, 02:30 PM", or `-` | browser default |
| `formatTime(s)` | "02:30 PM" | browser default |

## 5. Status and label mappings (data only)

`getStatusBadgeVariant(status)` (`formatting.ts:57-91`) maps a status to a semantic variant:

| Variant (meaning) | Statuses |
|---|---|
| `default` (positive) | active, completed, paid, confirmed, processed |
| `destructive` (negative) | cancelled, refunded, failed, suspended, expired |
| `secondary` (neutral or in progress) | pending, partially_refunded, preparing, trialing, scheduled, archived, inactive |
| `outline` (unknown) | everything else, for example ready, serving, pending_approval, partial, no_show, waiting, seated, past_due |

`formatOrderType(type)` (`:85-98`): dine_in "Dine In", takeaway "Takeaway", delivery "Delivery", online "Online", qr_order "QR Order". Anything else is title-cased. The same labels are duplicated in `constants/domain.ts:60-66`. Many pages also keep their own local status-to-label switches (for example `team/+page.svelte:~170-210`). See [domain-constants.md](domain-constants.md).

## 6. UI language (en / hi)

| Piece | Reality |
|---|---|
| Runtime | `lib/i18n.svelte.ts`: `SUPPORTED_LOCALES` en ("English") and hi ("हिन्दी"), both ltr (`:40-43`). The initial locale comes from localStorage `app:locale`, then `navigator.language`, then `en` (`:75-88`). `setLocale` persists the choice and sets `<html lang dir>` (`:120-133`). `t(key, vars)` falls back to en and then to the key itself, with `{var}` interpolation (`:146-170`). |
| Catalogues | `lib/i18n/en.json` and `hi.json`, 259 keys each, full parity |
| Usage | **`t()` is never called anywhere in the app.** Only `locale-switcher.svelte` and `nav-user.svelte` import the module, to switch locale. Switching changes only the `lang` attribute, and every string stays hardcoded English. |
| Paraglide / inlang | `project.inlang/settings.json` declares en and hi with `pathPattern ./messages/{languageTag}.json`. **`messages/` doesn't exist and paraglide isn't installed.** The config is vestigial. |
| Number and date locale | Comes from the currency region (§1), not from the UI locale |

## 7. KDS sounds (`lib/utils/kds-sounds.ts`)

These are Web Audio tones on one shared `AudioContext`, and every function is a no-op without `AudioContext` (SSR).

| Function | Tone | Used by |
|---|---|---|
| `playNewOrderSound()` (`:46`) | sweep 440 → 880 Hz, 0.15 s | KDS orders, KDS hall |
| `playPriorityOrderSound()` (`:60`) | two 800 Hz square beeps | KDS orders |
| `playCancelledSound()` (`:75`) | falling 440 → 220 Hz | KDS orders |
| `playAllReadySound()` (`:89`) | rising C-E-G chime | KDS hall |

Each sound can be toggled per device (localStorage `kitchen-sound` and `hall-sound`). Browsers block audio until the first user gesture, and nothing unlocks the `AudioContext` explicitly.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-FORMATTING-MF-01` | P1 | An unknown currency falls back to the USD config and `$` | Format any ISO code with `Intl`; never substitute USD | `i18n.ts:209` |
| `GLOBAL-FORMATTING-MF-02` | P1 | Most dates format in the browser zone (81 direct `toLocale*` calls) | Always format in `business.timezone` | `formatting.ts:9-46` |
| `GLOBAL-FORMATTING-MF-03` | P1 | Client tax maths (`TaxCalculator`, `calculateOrderTotal`) exists | Delete it; totals come only from a server quote | `i18n.ts:386-425,629-651` |
| `GLOBAL-FORMATTING-MF-04` | P2 | i18n is unused: `t()` never called, en/hi catalogues and inlang config are vestigial, the switcher only sets `lang` | Either ship real translations or drop the switcher and catalogues | §6 |
| `GLOBAL-FORMATTING-MF-05` | P2 | `AudioContext` never unlocked | Unlock on first gesture; show "sound blocked" | `kds-sounds.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
