---
name: currency-and-time
description: Get money and dates right across tenants — per-currency buckets instead of blind summing, currency stamped at write time, and timezone-aware business-day ranges from the outlet's own timezone. Use when building dashboards, analytics, reports, exports, or any aggregate that sums amounts or groups by day.
---

# Currency and time correctness

Cross-tenant aggregates are the place this platform gets money and dates wrong. Both
have a defined contract in the schema — follow it rather than inventing one.

## Currency: per-currency buckets, never FX

**Source of truth**: `Restaurant.currency` and `Restaurant.timezone` are real columns,
promoted out of the `settings` JSON so aggregation can read them in a query.
`settings.currency`/`settings.timezone` are still written for backward compatibility
but **are not authoritative**.

One outlet = one currency + one business day. That is what makes international
franchises work: each `Restaurant` under a `Franchise` carries its own.

**Stamped at write time.** `Order.currency` and `Payment.currency` are denormalized
from the restaurant when the row is created. They must be set on create — an order's
currency cannot be recovered later if the outlet ever changes it.

**FX is deliberately not wired up.** `fxRate` and `baseAmount` exist on `Order` and
`Payment` but stay `NULL`; there is no rate provider. `NULL` means *"never converted"*,
not `1.0` — do not treat it as 1. When a provider lands, stamping begins from that day
forward, because converting historical rows at today's rate would make last quarter's
revenue move on every page load.

**So: every rollup is per-currency.** Never `SUM(total)` across restaurants that may
differ. Use `src/lib/common/utils/money.util.ts`:

```ts
type MoneyByCurrency = Record<string, number>;

moneyByCurrency(rows, …)  // bucket rows into { INR: 120000, USD: 340 }
mergeMoney(...parts)      // combine buckets without cross-currency addition
isMoneyEmpty(totals)      // all-zero check
soleCurrency(totals)      // the single currency, or null if mixed
```

`soleCurrency()` is how a UI decides between showing one formatted total and showing a
per-currency breakdown. A mixed-currency aggregate rendered with one symbol is a bug.

## Time: the outlet's business day, not the server's

`Restaurant.timezone` (IANA, default `UTC`) defines the business day. A "today"
computed from server local time or naive UTC is wrong for every outlet not in that
zone — and wrong in a way that shifts revenue between days at the boundary.

Use `src/lib/common/utils/date.util.ts`, never hand-rolled date math:

```ts
isValidTimeZone(tz)
zonedWallClockToUtc(...)            // a wall-clock time in a zone → UTC instant
startOfDayInTz(instant, tz)
dayRangeInTz(instant, tz)           // → InstantRange { start, end }
rangeForPeriod(period, instant, tz) // DayPeriod → InstantRange
addDaysInTz / addMonthsInTz(…, tz)
startOfDayOffsetInTz / startOfMonthOffsetInTz(…, tz)
formatDateOnlyInTz / dateOnlyKeyInTz / parseDateOnlyInTz(…, tz)
rangeForDateStrings(from, to, tz)
```

Rules:
- Store instants in UTC; convert **at the boundary** using the outlet's timezone.
- Query with a half-open instant range (`gte: start, lt: end`) from `dayRangeInTz` /
  `rangeForPeriod` — not with a date string compared against a timestamp column.
- Group by `dateOnlyKeyInTz`, so a "day" bucket is the outlet's day.
- Filters arriving as `YYYY-MM-DD` go through `parseDateOnlyInTz` /
  `rangeForDateStrings`, not `new Date(str)`.

## Money representation

Amounts are `Decimal(10,2)`; `fxRate` is `Decimal(18,8)`. Do not round-trip through
JavaScript `Number` for arithmetic — `0.1 + 0.2` in a total is real money. Keep
Decimal math on the server and convert only for display.

Rounding position matters: per line item, per tax component, or on the grand total
give different invoices. Do not move it silently.

## Checklist for any new aggregate

- [ ] Reads `Restaurant.currency` / `Restaurant.timezone` columns, not `settings` JSON
- [ ] Buckets per currency via `money.util`; no cross-currency `SUM`
- [ ] Treats `fxRate === null` as "not converted", never as `1.0`
- [ ] New order/payment rows stamp `currency` on create
- [ ] Day/period ranges come from `date.util` with the outlet's timezone
- [ ] UI shows a per-currency breakdown when `soleCurrency()` returns `null`
- [ ] Decimal arithmetic stays out of JS floats
