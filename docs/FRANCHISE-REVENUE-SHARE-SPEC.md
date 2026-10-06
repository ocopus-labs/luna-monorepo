# Franchise Revenue Share — Design Spec

**Status:** Proposed · **Date:** 2026-07-19 · **Depends on:** `docs/FRANCHISE-STATUS.md`

This is the missing commercial core of the franchise feature: how a franchisor charges its franchisees. Nothing here is built. This spec exists so the schema gets designed once, correctly — money features are expensive to migrate after they have real data.

---

## 1. What we're building

A franchisor takes a cut of each location's sales. Concretely, per location per period:

```
royalty        = royaltyRate        × royaltyBase
marketingFee   = marketingFeeRate   × royaltyBase
fixedFees      = Σ (recurring flat charges)
adjustments    = Σ (credits / late-arriving corrections)
──────────────────────────────────────────────────
amountDue      = royalty + marketingFee + fixedFees + adjustments
```

Rolled into an immutable **royalty statement** the franchisee can see and the franchisor can reconcile against payment.

---

## 2. Hard prerequisite — a trustworthy revenue number

**This blocks everything else.**

`getAggregatedAnalytics` computes revenue by loading every `Order` row and summing `order.pricing.total` — a JSON field — in JavaScript. It treats a missing or malformed `total` as `0`, and it ignores refunds, taxes, tips, and cancelled/voided statuses.

That is acceptable for a dashboard tile. It is **not** acceptable as the basis of an invoice. Before any of this ships:

1. Denormalize order money into real indexed columns (`netAmount`, `taxAmount`, `tipAmount`, `refundedAmount`, all integer minor units) written inside the order-creation transaction, per the money-path rule in `CLAUDE.md`.
2. Replace the in-memory sum with a SQL `groupBy` over those columns.
3. Only then compute royalties from them.

Everything below assumes those columns exist.

---

## 3. The royalty base

The single most disputed number in any franchise agreement. It must be explicit in the schema, not implied by code.

**Default: `NET_SALES`** = gross sales − refunds − taxes − tips.

Rationale: taxes are collected on behalf of the government and tips belong to staff — charging royalty on either is indefensible and, in some jurisdictions, unlawful. Refunded sales never became revenue.

Store the choice per fee schedule (`royaltyBaseKind`), because real agreements vary:

| Kind                     | Formula                         | Note                                        |
| ------------------------ | ------------------------------- | ------------------------------------------- |
| `NET_SALES`              | gross − refunds − tax − tips    | default                                     |
| `GROSS_SALES`            | gross − refunds                 | some agreements; still must exclude refunds |
| `NET_SALES_EX_DISCOUNTS` | net sales, discounts added back | charges royalty on the pre-discount price   |

Persist the resolved base **and its components** on the statement line. When a franchisee disputes a number, "here are the four inputs" ends the conversation; a single total does not.

---

## 4. Schema

All money is **integer minor units** (paise/cents). No floats anywhere in this path. All rates are **basis points** (`500` = 5.00%) — never a float percentage.

```prisma
enum RoyaltyBaseKind { NET_SALES GROSS_SALES NET_SALES_EX_DISCOUNTS }
enum FeeCadence      { WEEKLY MONTHLY }
enum StatementStatus { DRAFT ISSUED PAID VOID }
enum AdjustmentKind  { LATE_ORDER REFUND_CORRECTION CREDIT MANUAL }

/// Effective-dated commercial terms. Never mutated — supersede by inserting a
/// new row with a later effectiveFrom, so past statements stay reproducible.
model FranchiseFeeSchedule {
  id                String           @id @default(uuid())
  franchiseId       String           @map("franchise_id")
  /// Null = the franchise default. Set = an override for one location.
  businessId        String?          @map("business_id")

  royaltyBaseKind   RoyaltyBaseKind  @default(NET_SALES) @map("royalty_base_kind")
  royaltyRateBps    Int              @default(0) @map("royalty_rate_bps")
  marketingRateBps  Int              @default(0) @map("marketing_rate_bps")
  /// Flat charge per period, in minor units.
  fixedFeeAmount    Int              @default(0) @map("fixed_fee_amount")
  /// Floor on royalty regardless of sales. Minor units.
  minimumRoyalty    Int              @default(0) @map("minimum_royalty")
  cadence           FeeCadence       @default(MONTHLY)
  currency          String           @db.VarChar(3)

  effectiveFrom     DateTime         @map("effective_from")
  effectiveTo       DateTime?        @map("effective_to")
  createdAt         DateTime         @default(now()) @map("created_at")
  createdById       String           @map("created_by_id")

  franchise         Franchise        @relation(fields: [franchiseId], references: [id], onDelete: Cascade)
  business          Restaurant?      @relation(fields: [businessId], references: [id], onDelete: Cascade)

  @@index([franchiseId, effectiveFrom])
  @@index([businessId, effectiveFrom])
  @@map("franchise_fee_schedules")
}

/// One statement per franchise per period. Immutable once ISSUED.
model RoyaltyStatement {
  id            String           @id @default(uuid())
  franchiseId   String           @map("franchise_id")
  periodStart   DateTime         @map("period_start")
  /// Exclusive. Half-open [start, end) — no boundary double-counting.
  periodEnd     DateTime         @map("period_end")
  currency      String           @db.VarChar(3)
  status        StatementStatus  @default(DRAFT)

  totalBase     Int              @default(0) @map("total_base")
  totalRoyalty  Int              @default(0) @map("total_royalty")
  totalMarketing Int             @default(0) @map("total_marketing")
  totalFixed    Int              @default(0) @map("total_fixed")
  totalAdjustments Int           @default(0) @map("total_adjustments")
  amountDue     Int              @default(0) @map("amount_due")

  issuedAt      DateTime?        @map("issued_at")
  paidAt        DateTime?        @map("paid_at")
  createdAt     DateTime         @default(now()) @map("created_at")

  franchise     Franchise        @relation(fields: [franchiseId], references: [id])
  lines         RoyaltyLine[]

  @@unique([franchiseId, periodStart, currency])
  @@index([franchiseId, status])
  @@map("royalty_statements")
}

/// Per-location line. Stores the inputs, not just the result.
model RoyaltyLine {
  id             String   @id @default(uuid())
  statementId    String   @map("statement_id")
  businessId     String   @map("business_id")

  grossSales     Int      @map("gross_sales")
  refunds        Int
  taxAmount      Int      @map("tax_amount")
  tipAmount      Int      @map("tip_amount")
  discountAmount Int      @map("discount_amount")
  orderCount     Int      @map("order_count")

  /// The resolved base, and the rates actually applied — copied, not joined,
  /// so a later schedule edit can never restate an issued line.
  royaltyBase      Int    @map("royalty_base")
  royaltyRateBps   Int    @map("royalty_rate_bps")
  marketingRateBps Int    @map("marketing_rate_bps")
  royaltyAmount    Int    @map("royalty_amount")
  marketingAmount  Int    @map("marketing_amount")
  fixedFeeAmount   Int    @map("fixed_fee_amount")
  minimumApplied   Boolean @default(false) @map("minimum_applied")

  statement      RoyaltyStatement @relation(fields: [statementId], references: [id], onDelete: Cascade)
  business       Restaurant       @relation(fields: [businessId], references: [id])

  @@unique([statementId, businessId])
  @@map("royalty_lines")
}

/// Corrections. Never edit an issued statement — carry the delta forward.
model RoyaltyAdjustment {
  id                 String         @id @default(uuid())
  franchiseId        String         @map("franchise_id")
  businessId         String         @map("business_id")
  kind               AdjustmentKind
  amount             Int            // signed; negative = credit to franchisee
  reason             String
  /// The period this corrects.
  originPeriodStart  DateTime       @map("origin_period_start")
  /// The statement it was applied to. Null until absorbed.
  appliedStatementId String?        @map("applied_statement_id")
  createdAt          DateTime       @default(now()) @map("created_at")
  createdById        String         @map("created_by_id")

  @@index([franchiseId, appliedStatementId])
  @@map("royalty_adjustments")
}
```

Also add `AuditLog.franchiseId` — franchise-level actions are currently unaudited, and fee-schedule changes absolutely must be.

---

## 5. Calculation rules

**Period boundaries.** Half-open `[periodStart, periodEnd)`, resolved in **each location's own timezone** (`settings.timezone`), not the server's. A franchise spanning timezones will otherwise double-count or drop orders at the boundary.

**Which orders count.** Only settled, non-voided, non-deleted orders whose settlement timestamp falls in the period. Use settlement time, not creation time — an order opened at 23:50 and paid at 00:10 belongs to the day it was paid.

**Rate resolution.** For each location, pick the fee schedule where `effectiveFrom <= periodStart` and (`effectiveTo` is null or `> periodStart`), preferring a location-specific row over the franchise default. Copy the resolved rates onto the line. **A schedule edit never restates an issued statement.**

**Rounding.** Compute per line, round half-up to the minor unit at each of `royaltyAmount` and `marketingAmount`, then sum. Never round the total after summing unrounded parts — that's how totals stop matching the lines they're made of.

**Minimum royalty.** `royaltyAmount = max(rate × base, minimumRoyalty)`. Set `minimumApplied` when the floor bites, so it's visible in the UI rather than looking like a calculation error.

**Late-arriving data.** An issued statement is immutable. An order or refund that lands after issuance creates a `RoyaltyAdjustment` with `originPeriodStart` pointing at the period it _should_ have hit, absorbed into the next statement. This is the single most important rule here — it is what makes the numbers defensible.

**Multi-currency.** Statements are per `(franchise, period, currency)`. Locations in different currencies produce separate statements. **No FX conversion** — inventing an exchange rate inside a billing calculation is a liability.

**Zero-sales locations.** Still get a line (zeros, plus any fixed fee and minimum). Omitting them makes the statement look incomplete and hides the minimum.

---

## 6. Endpoints

All franchise-scoped, all gated on `validateFranchiseAccess`. Reads: `MEMBER`. Writes: `OWNER`.

| Method | Path                                   | Role   | Notes                                                            |
| ------ | -------------------------------------- | ------ | ---------------------------------------------------------------- |
| `GET`  | `/franchise/:id/fee-schedules`         | MEMBER | current + history                                                |
| `POST` | `/franchise/:id/fee-schedules`         | OWNER  | inserts a new effective-dated row; never updates                 |
| `GET`  | `/franchise/:id/statements`            | MEMBER | paginated                                                        |
| `GET`  | `/franchise/:id/statements/:sid`       | MEMBER | with lines                                                       |
| `POST` | `/franchise/:id/statements/preview`    | OWNER  | compute a period **without** persisting — dry run before issuing |
| `POST` | `/franchise/:id/statements/:sid/issue` | OWNER  | DRAFT → ISSUED; freezes it                                       |
| `POST` | `/franchise/:id/statements/:sid/void`  | OWNER  | requires a reason; never delete                                  |
| `POST` | `/franchise/:id/adjustments`           | OWNER  | manual credit/charge                                             |

Statement generation runs as a **scheduled job** per franchise cadence, producing a `DRAFT`. A human issues it. Do not auto-issue — the first wrong invoice costs more trust than a day of delay.

Idempotency: the `@@unique([franchiseId, periodStart, currency])` makes regeneration safe; a re-run replaces a `DRAFT` and refuses to touch an `ISSUED` one.

---

## 7. Deliberately out of scope for v1

- **Collecting the money.** v1 records what is owed and lets the franchisor mark it paid. Auto-debiting franchisees is a separate problem with its own mandate/consent requirements.
- **Tiered / sliding-scale royalty rates** (rate varies by sales band). The schema supports adding it later as a `RoyaltyTier` child of the fee schedule.
- **Ad-fund accounting** — tracking how marketing fees are actually spent.
- **FX conversion.**
- **Franchisee-initiated disputes.** For now, disputes are handled by the franchisor issuing an adjustment.

---

## 8. Phasing

1. **Prerequisite** — denormalized order money columns + SQL aggregate (§2). Nothing starts before this.
2. **Terms** — `FranchiseFeeSchedule` + CRUD + UI. Franchisors can record terms; nothing is billed yet.
3. **Calculation** — the engine + `POST /statements/preview`. Ship dry-run only and reconcile against real franchise data before persisting anything.
4. **Statements** — persistence, the scheduled job, issue/void, franchisee-facing view.
5. **Adjustments** — late-order handling and manual credits.

Steps 1–3 are the ones that must be right. 4–5 are mechanical once the numbers are trusted.

## 9. Testing bar

This is a money path — per `CLAUDE.md` it ships with unit tests. Minimum:

- Rounding: rates that produce half-minor-unit results; verify lines sum to the total exactly.
- Effective dating: a rate change mid-period does not restate the prior issued statement.
- Boundaries: an order at `periodEnd` exactly lands in the next period, not both.
- Timezones: two locations in different zones bucket by their own local day.
- Refund after issuance produces an adjustment, not a mutation.
- Minimum royalty applies and sets `minimumApplied`.
- Zero-sales location still produces a line.
- Tenant isolation: statement generation never reads orders outside the franchise.
