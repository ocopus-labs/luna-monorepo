# Brand seed: a complete clothing brand for an existing account

`apps/api/scripts/seed-brand.ts` builds **Neelvastra Clothing Co.**, a
fictional Indian ethnic + western clothing brand, and gives it to an account
that already exists (default `technicalrohit06@gmail.com`). It is the RX-15
retail demo seed (`docs/runbooks/retail-demo-seed.md`) with an owner/brand
spec: same generators, same time shift, same books rebuild, one code path
(`apps/api/scripts/retail-demo/`).

- **Target.** `pos_test` by default. The dev database `pos` only with BOTH
  `--target=pos` and `--i-have-a-backup`, and only when `DATABASE_URL`
  names a database called exactly `pos`. Anything else is refused before
  it connects. The URL and keys are never printed.
- **The owner is never created.** Looked up by email; the seed stops with
  a clear message when there is no such account.
- **Purely additive.** Every row it writes is under its own fixed ids
  (UUID v5 of `brand-seed:neelvastra:*`), slugs `neelvastra-*`, staff emails
  `staff+neelvastra-<role>-<n>@example.test`, and `settings.seededBy =
  brand-seed:neelvastra` on the franchise and every outlet. It refuses to
  start if any of those slugs or emails belongs to a row it didn't make. It
  never updates or deletes anything else: your other businesses are not
  read or written.
- **Idempotent.** A complete seed of the same version is a no-op. A seed
  that stopped half way is found (`demoSeed.complete = false`), removed and
  built again.
- **Dates** are relative to the day you run it, on the Asia/Kolkata clock.
  Run it again after a `--purge` to move the history forward.
- **Run time** on pos_test with other agents on the box: about 4–5 minutes
  for the seed, ~20 s for the purge, ~30 s for the verify.
- **Customer search key.** The API that reads the database must hash
  customer phones with the same `BLIND_INDEX_KEY` the seed used. The CLI
  takes it from the environment, else from `~/.ocopus-dev-blind-index-key`
  (what `tmp-inv/serve/start-api.sh` gives the preview API), and says
  whether one is set. `FIELD_ENCRYPTION_KEY` comes from `apps/api/.env`
  (`RETAIL_DEMO_ENV=<file>` from a worktree without its own `.env`).

## What it builds

| | |
|---|---|
| Brand | Neelvastra Clothing Co. (franchise `neelvastra-clothing`), legal name Neelvastra Apparel Private Limited, made-up PAN `AAACN9999N`, brand colour `#1F3A5F`/`#C8A24A`, prices include GST, FY from April, e-invoicing on (AATO ₹10 crore+). To rename: `BRAND` in `scripts/retail-demo/brand-data.ts` (the key drives ids, slugs and emails). |
| GSTINs | `27AAACN9999N1Z?` Maharashtra, `29…` Karnataka, `24…` Gujarat (valid check character). |
| Outlets | DC Bhiwandi (warehouse, `NVDC`), Lower Parel Mumbai (`NVLP`), Koregaon Park Pune (`NVKP`), Indiranagar and Jayanagar Bengaluru (`NVIN`, `NVJN`), Bodakdev Ahmedabad (`NVAH`); real-looking addresses, pin codes and city-centre map pins; opening hours 10:30–21:30; no printers. Features: POS, orders, customers, catalog, inventory, purchasing, stock transfers, books, GST/e-invoice, team, expenses, analytics; stores also schemes, alterations, loyalty. Every outlet a company outlet on Enterprise coverage (pilot comp grant). |
| People | You: brand owner (franchise owner) and owner of every outlet. Per outlet a manager and an accountant; per store two salespeople (1 % commission); one area manager for all outlets. 23 staff accounts in total, one random password per seed in `tmp-inv/brand-seed/logins.txt` (never in the log). |
| Catalog | A CAT-8 **brand catalog**: 49 styles (Men / Women / Kids / Accessories, kurtas, sarees, lehengas, sherwanis, juttis next to shirts, jeans and hoodies), 400 variants (S–XXL, waist and chest sizes, kids' ages, baby months, footwear sizes, free size), SKUs `{style}-{colour}-{size}`, internal EAN-13s, HSN with the slab rules (apparel and footwear 5 % up to ₹2,500 a piece, 18 % above; silk/cotton saree fabric 5 %, leather 18 %, imitation jewellery 3 %), MRP. Published to every outlet (stock items + recipes). A ±15 % branch price band; Koregaon Park marks two styles down 10 % (branch overrides). |
| Buying | 5 suppliers (Tiruppur TN, Jaipur RJ, Surat GJ, Bhiwandi MH, Kanpur UP: intra and inter-state ITC) with GSTINs, payment terms and (sealed) bank details; opening POs (owner-approved above ₹1.5 lakh) received at the DC with supplier invoices and freight, one part received, a re-order still open, a direct GRN; purchase bills for every GRN but the newest (GRNI has a balance), vendor payments (paid, part paid, one supplier still owed), a debit note for defective pieces. |
| Central buying | A festive re-order at the DC 40 days ago, allocated to all five stores (RX-51), received, turned into transfers, dispatched and received; billed. |
| Transfers | Opening stock DC → each store (challans in Maharashtra, branch transfer invoices to Karnataka and Gujarat), a DC top-up of every store every 12 days (what each is short of, by size curve), a received transfer with a damaged and a short line, store to store, one DC → Indiranagar **in transit today**, one Koregaon Park request awaiting the DC. |
| Customers | 60 per store (300, encrypted, phones in the `+91 90001 0xxxx` test range) + 5 business buyers with GSTINs and credit limits (one in Tamil Nadu buying at Jayanagar: an IGST B2B sale). |
| Sales | 75 days + today: ~4,000+ bills, more at weekends, around the 1st and in festive windows; UPI-heavy tenders (UPI / card / cash / split), line discounts, the `NVFEST10` manual scheme, a brand scheme that ran (10 % off women's ethnic wear, 24–15 days ago) and one running (5 % off bills over ₹5,000), salesperson on most bills, returns (cash refunds and size exchanges with return credit), gift vouchers sold and redeemed, store credit topped up and spent, loyalty points on customers' bills, on-account B2B bills with receipts against them (some still owed), alteration tickets (received → in progress → ready → collected), a cash drawer per store per day (today's left open), rent, salaries and power as expenses. |
| Books | Re-projected from the final documents; the last full month is **closed** (period lock) at every outlet after its checklist is clean. |

Measured on pos_test (2026-10-30, other agents on the box): 6 outlets, 23
staff, 1 franchise, 49 styles / 400 variants (2,400 stock items), 5
suppliers, 11 POs, 11 GRNs, 10 purchase bills, 5 vendor payments, 1 debit
note, 50 transfers (22 challans, 28 branch transfer invoices; 1 in transit,
1 requested), 305 customers, ~5,000 bills (UPI 2.6k, card 1.3k, cash 1.3k,
129 gift-voucher, 90 store-credit, 45 return-credit, 44 on-account
tenders), 108 returns, 79 gift vouchers, 37 customer receipts, 114
alteration tickets, 30 expenses, 2 brand schemes, 18 branch price
overrides, ~1,460 loyalty rows, 380 drawer sessions, ~16,000 journal
entries, September closed at all 6 outlets; 7–12 % of each store's
variants sold out at the end, none below zero.

Not seeded: product images (no safe placeholder), printers, a logo file.

**Time of day.** Today's bills are sold live and spread over opening hours
*so far*; seeded before about 11:00 IST they all sit at the time of the run
(the store "opened early"). Seed after 11:00 for a natural today.

## Commands for `pos` (the user's dev database)

Run from a checkout of the merged branch. Never on a database you don't own.

### 1. Backup

```bash
set -euo pipefail
PG="/c/Program Files/PostgreSQL/18/bin"
export DATABASE_URL="$(grep -E '^DATABASE_URL=' /d/ocopus/backend/apps/api/.env | head -1 | cut -d= -f2- | tr -d '"')"
case "$DATABASE_URL" in */pos|*/pos\?*) ;; *) echo "not pos"; exit 1;; esac
U="${DATABASE_URL%%\?*}"
TS=$(date +%Y%m%d-%H%M)
mkdir -p /d/ocopus/backups
"$PG/pg_dump" -Fc -d "$U" -f /d/ocopus/backups/pos-$TS-brand-seed.dump
"$PG/pg_restore" --list /d/ocopus/backups/pos-$TS-brand-seed.dump | wc -l   # > 0
```

### 2. Dry run (reads only: finds the owner, checks for clashes, prints counts)

```bash
cd /d/ocopus/backend/apps/api        # or the worktree of the merged branch (then RETAIL_DEMO_ENV=/d/ocopus/backend/apps/api/.env)
export DATABASE_URL="$(grep -E '^DATABASE_URL=' .env | head -1 | cut -d= -f2- | tr -d '"')"
pnpm seed:brand --target=pos --i-have-a-backup --dry-run
```

It must say `owner found; customer search index key set` and `existing.outlets: 0`.

### 3. Seed

```bash
pnpm seed:brand --target=pos --i-have-a-backup
```

The preview API on :3000 can stay up: the seed rebuilds the brand's books at
the end, so anything its outbox poller posts mid-seed is replaced. The
staff logins land in `/d/ocopus/tmp-inv/brand-seed/logins.txt`.

### 4. Verify

```bash
pnpm seed:brand --target=pos --i-have-a-backup --verify
```

Prints `ok: true` when every outlet's month-close checklist is clean for
every month of the history (rebuild: Stock in hand = stock ledger, nothing to
re-post, balanced; outbox empty), the closed month is locked, and GSTR-1
(validated against the GSTN save schema v4.1) and GSTR-3B compute for this
month and the last, per GSTIN. Then sign in as yourself: the switcher shows
the six Neelvastra outlets and Brand HQ.

### 5. Purge

```bash
pnpm seed:brand --target=pos --i-have-a-backup --purge
```

Deletes the six outlets (every row any table holds for them, the journal and
audit rows under the maintenance switches), the franchise (brand catalog,
schemes, members) and the 23 seeded staff accounts, then prints what is left
for those ids (`Left behind: {"clean":true,…}`). Your account, your other
businesses and your memberships stay. Kept on purpose: the coverage grants'
`platform_audit_logs` rows (ids only), because that table is one hash chain
for the whole platform and deleting a row would break Admin › Verify
integrity.

Restore instead, if anything looks wrong: `pg_restore --clean --if-exists -d "$U" /d/ocopus/backups/pos-<TS>-brand-seed.dump` with every API stopped.

## pos_test

```bash
. /d/ocopus/tmp-inv/testdb/use-test-db.sh
export RETAIL_DEMO_ENV=/d/ocopus/backend/apps/api/.env
pnpm --filter api seed:brand --owner-email=<a pos_test account> --dry-run
pnpm --filter api seed:brand --owner-email=<a pos_test account>
pnpm --filter api seed:brand --owner-email=<a pos_test account> --verify
pnpm --filter api seed:brand --owner-email=<a pos_test account> --purge
```

Tests: `pnpm --filter api exec jest --config ./test/jest-e2e.json
test/brand-seed.e2e-spec.ts --forceExit` (the guard cases always run; on
pos_test it seeds a small copy under its own key, re-runs it, purges it and
checks nothing is left).
