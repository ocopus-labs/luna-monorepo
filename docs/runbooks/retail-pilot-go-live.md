# Retail pilot go-live checklist (RX-41)

What has to happen before the clothing-chain pilot (retail-erp-plan §6 RX-41, M1 exit test in §7) runs on a real environment. Written 2026-10-27 at `origin/dev` `55c14184` (#362, RX-31). Owner-facing help for the same features is in `docs/help/` (purchasing, transfers, books, GST, receivables, offers; since RX-52 also Brand HQ, gift vouchers and store credit, retail reports). The 20k-variant load test is `docs/benchmarks/2026-10-27-retail-pilot-load.md`.

Tick a box only when it is done on **the environment the pilot uses** (staging first, then prod).

## 1. Blockers and pending user inputs

- [ ] **Vasy export rehearsal.** RX-16 (Vasy import) is not built: the chain's real exports (items, stock, customers, suppliers, opening balances) have not arrived (plan §8 Q6). Until they do, the pilot starts from the generic import template or hand entry. Ask the chain for the files.
- [ ] **Real IRP result file.** The e-invoice importer reads the portal's bulk result CSV/XLSX by column name, but NIC doesn't publish the column titles (#320). Import one real result file on staging before the first live day. NIC signatures on imported QRs are not verified (consistency check only).
- [ ] **Real EWB result file.** Same for the e-way bill portal's bulk result and the Part-B (vehicle) update result (#325; Part-B format inferred from the API response).
- [ ] **TallyPrime import check.** The Tally XML has only been checked against a hand-written sample (#356). The CA imports one month into a scratch Tally company and checks: alter-in-place by REMOTEID, a cancelled voucher, Stock-in-Hand ledgers, "prevent duplicates" with a cancelled and re-posted voucher. Luna creates its own ledger names (no mapping to the CA's existing ledgers yet, RX-32b). INR only, one file per business.
- [ ] **Label printers.** No print yet on a real TSC (the pilot's TE244) or Zebra (#336). Print a sheet of tags on the store's printer (*Print tags* on an item's variants in the catalog, or on a goods receipt; tag lines in *Settings › Price tags*): TSPL `BITMAP` polarity follows the manual only; check barcode scan-back, MRP line and "Rs." (printer fonts have no ₹). Also check the A4 sticker-sheet fallback on the office printer.
- [ ] **IRP and EWB portal access.** For each GSTIN (default assumption: one per state, MH + GJ): the owner or CA has an e-invoice portal login (einvoice1.gst.gov.in) with bulk upload enabled, and an e-way bill portal login (ewaybillgst.gov.in). 2FA is likely mandatory above ₹20 crore AATO. Note: in Luna only owners and managers can open *GST › E-invoice* and *GST › E-way bills*; the accountant can't (see §8).
- [ ] **AATO and GSTINs** of the chain confirmed (plan §8 Q1): decides whether e-invoicing is mandatory and the 30-day IRP reporting limit (the deadline list in *GST › E-invoice* assumes ₹10 crore+).
- [ ] **Coverage grants.** The pilot franchise id and the number of franchises on the environment, for `franchise:coverage-grants` (§4).
- [ ] **CA / legal sign-off** on the open questions in §7.
- [ ] **hi/mr native review** (§9).

## 2. E-invoice and e-way bill: the manual upload routine

No GSP is integrated (user decision 2026-10-25). Daily or per batch, per GSTIN, by the owner or a manager:

1. *GST › E-invoice*: check the documents list (B2B invoices, credit notes, debit notes, inter-GSTIN transfer invoices) for problems; fix any held back (`totals_mismatch`, missing HSN, bad GSTIN).
2. *Export*: one JSON file of up to 100 ready documents (NIC INV-01 schema v1.1), oldest first.
3. On einvoice1.gst.gov.in › *e-Invoice › Bulk Upload*, upload the file and download the result file.
4. Back in Luna, *Import* the result file. Each matched invoice gets its IRN, acknowledgement and signed QR; reprints carry the QR.
5. Watch the deadline list: invoices must reach the IRP within 30 days (AATO ₹10 crore+).
6. Cancel within 24 h only: mark it in Luna, download the cancel list, cancel on the portal, import the cancellation.
7. E-way bills: *GST › E-way bills*, add transport details, export the EWB bulk JSON (v1.0.0621), upload on ewaybillgst.gov.in › *Bulk generation*, import the result (EWB numbers). Vehicle change (Part-B): edit and re-export.

Details: `docs/tax/einvoice-bulk.md`, `docs/tax/eway-bill-bulk.md`, owner help `docs/help/gst.md`.

## 3. Database migrations for staging and prod

**Baseline.** No document records a staging or prod migration deploy from this repository, and every migration from `20261005000000` on says "not applied to staging/prod" (`docs/api-audit/PRE-DEPLOY-CHECKS.md` §1 and each file's header). So the list below assumes the environment is at `20260804100000_add_resources` and needs **126 migrations** (appendix A). Confirm with `SELECT migration_name FROM _prisma_migrations ORDER BY migration_name DESC LIMIT 5` on the environment before planning the window; drop the rows already applied.

How to apply:

1. `pg_dump` the database (custom format) and keep it until the pilot's first week is over.
2. Run the PRE-DEPLOY-CHECKS §3b duplicate checks (unique indexes in the loyalty batch fail on duplicates).
3. On a populated database, build these indexes `CONCURRENTLY` by hand first (outside a transaction, same definition as in the file), so the migration's own `CREATE INDEX IF NOT EXISTS` becomes a no-op: `20261018100000_analytics_indexes` (`refunds`), `20261026100000_order_tracking_token` (`orders`), `20261103100000_admin_list_indexes`, `20261124100000_outbox_pending_index`, `20261210100000_order_end_customer`, `20261221300000_rx20_salesperson_commission` (`orders.sales_staff_id`). Drop the indexes of `20261202100000_drop_unused_order_indexes` with `DROP INDEX CONCURRENTLY` by hand first.
4. Plan an **off-peak window with every API process stopped** for `20261212100000_physical_business_rename` (old API builds break the moment it commits; runbook `docs/runbooks/fnd-1b-physical-rename.md`). In the same window: `20261216100000_cat7a_retire_menu_json` (ACCESS EXCLUSIVE on `menu_items`) and `20261221700200_rx33_rollup_dimensions` (rebuilds the `sales_daily_items` primary key).
5. `DIRECT_DATABASE_URL=<postgres, not PgBouncer> pnpm --filter api exec prisma7 migrate deploy`.
6. For the stop-the-world window, take `scripts/db-parity.ts` fingerprints before and after the rename and compare them (runbook fnd-1b §4): the rename must not change a row.
7. **Restart every API process** (prepared statements are on by default; a cached plan fails once after a column change) and `RECONNECT` PgBouncer if used.
8. Run the backfills in §4.

Four timestamps are shared by two folders each (`20261024100000`, `20261106120000`, `20261218100000`, `20261219100000`); Prisma applies them in folder-name order and they don't touch each other's tables. Folders with a `rollback.sql`: physical rename, catalog rows, LOC-1, CAT-8b, CAT-9, RX-07b, RX-17b, RX-33.

## 4. Backfills and one-off scripts, in order

All dry run by default; run with the API's env and `DIRECT_DATABASE_URL`. Dump first.

| # | When | Command | Notes |
|---:|---|---|---|
| 1 | after `20261023100000_business_billing` | `pnpm --filter api exec ts-node -r tsconfig-paths/register scripts/migrate-business-billing.ts` then `--apply` | Older billing batch (Dodo metadata, MRR, owner notices). Check `docs/api-audit/FIX-LOG.md` for the other pre-retail scripts of that era (plans v2/v3, guest copies `pii:backfill-guest-copies`, reviews `reviews:backfill`). |
| 2 | before the RX-36 HQ write gate serves traffic | `pnpm --filter api franchise:coverage-grants` then `--apply --pilot-franchise-ids=<id> [--pilot-months=6]` | Pilot chain: Enterprise comp; design partners and everyone else per #324. Count franchises first. |
| 3 | after RX-28 + RX-29 migrations, **before any Tally export** | `pnpm --filter api ledger:rebuild` then `--apply --verify` | Projects the journal from existing documents. `--verify`: second pass is a no-op, trial balance zero per currency, Stock in hand = Σ stock ledger. Without it, old periods export empty. |
| 4 | after RX-33 migration | `pnpm --filter api exec ts-node -r tsconfig-paths/register scripts/rebuild-sales-daily.ts` then `--apply --verify` | Upgrades past days to the variant/salesperson dimensions (no package alias). Until then those reports read old days live. Idempotent. |
| 5 | before the pilot, read-only | `TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec ts-node -r tsconfig-paths/register --transpile-only scripts/report-gstin-series.ts` | Lists invoice-series clashes between outlets on one GSTIN (#315). Fix prefixes before the first bill. |
| 6 | once, if suppliers were saved without `FIELD_ENCRYPTION_KEY` | re-save them | Supplier bank details are encrypted only when the key is set (#317). |

Dev `pos` has per-PR wrappers in `tmp-inv/rxNN/pos-apply.sh` / `pos-backfill.sh` (none run yet; the user runs them).

## 5. Environment

**API**

| Variable | Set to | Why |
|---|---|---|
| `FIELD_ENCRYPTION_KEY`, `BLIND_INDEX_KEY` | real keys | Required in production; supplier bank details, e-invoice payloads, customer data. |
| `FRANCHISE_CODE_KEY` | a random secret (≥ 32 chars) | HMAC for join, transfer and invite codes (#321). Falls back to a subkey of `BLIND_INDEX_KEY`; production refuses to boot without one of them. Not yet in `.env.example`. |
| `CATALOG_NARROW_WRITES` | unset (on) | Kill switch for item-narrowed catalog writes (#345): `off` only if a catalog write misbehaves. |
| `BILLING_FEATURE_GRACE_DAYS` | unset (7) | HQ coverage grace window (#324). |
| `RETENTION_ENABLE` | unset (off) until the policy is signed off | Compliance PR-3. |
| `MAIL_DELIVERY` | unset in prod (sends) | Join codes and HQ invites are shared by hand anyway (#321, #338). |
| `REDIS_URL`, `TRUST_PROXY` | as PRE-DEPLOY-CHECKS §2 | Throttles, caches and sockets across instances. |

**Web**

| Variable | Set to | Why |
|---|---|---|
| `PUBLIC_LAUNCH_RETAIL` | `on` (default since RX-41) | Offers *Retail* in onboarding and the type switch. `off` is the kill switch: new sign-ups can't pick it, existing retail businesses keep working. Set it explicitly per environment. |

**Per business (Settings, not env):** e-invoicing on with AATO, tax inclusive (MRP), apparel slab, invoice prefix per outlet, PO approval threshold, receipt cost tolerance (2 %), bill quantity/price tolerance (0 % / 2 %), count approval threshold, staff return limit, transfer invoice value (WAC default), price-tag legal lines, customer credit limits and days.

## 6. Pilot-day smoke test (per store, first morning)

- [ ] Owner signs in; the store's till opens the counter layout with the catalog (20k variants loads in seconds; see the load-test doc).
- [ ] Scan a tag, sell it on UPI; a size exchange with return credit; a line discount by the manager; the Kids/festive scheme applies.
- [ ] On-account bill for a credit customer; receive a payment against it in *Receivables*.
- [ ] Open and close the cash drawer.
- [ ] DC: direct GRN with freight, then a transfer to a store; the store receives it with one short line.
- [ ] Print a price tag and a bill (thermal) with the e-invoice QR after an import.
- [ ] *Books › Trial balance* is zero; *GST › GSTR-1* downloads for the GSTIN and "matches the GST summary to the paisa".
- [ ] HQ: *Brand HQ › Today* matches the sum of the stores' dashboards.

## 7. Open CA / legal / GST questions (from the merged RX PRs)

| PR | Question | What Luna does today |
|---|---|---|
| #349 | Value of an inter-GSTIN transfer invoice (Rule 28 second proviso vs cost + 10 %) | WAC; Settings › Inventory › Transfer invoice value switches |
| #349 | Transfer between two registrations of one PAN in the same state (s.25(2)) | Intra-state: CGST + SGST |
| #349, #355 | Damaged transfer pieces: ITC kept or reversed (s.17(5)(h))? | ITC kept |
| #329, #355 | B2C inter-state place of supply (Luna doesn't record the guest's state) | Shown as a **blocking** problem in GSTR-1 and 3B Table 3.2 where it applies |
| #329 | GSTR-1 Table 13: numbering gaps as cancelled; issue-date basis; 14(b) value only | Gaps counted separately; by issue date; value only |
| #348 | Buyer-issued purchase-return debit notes in Table 13 (nature 4), and whether they need an IRN | Listed by debit-note date; no IRN |
| #355 | Debit notes in 3B 4B(2) vs netted in 4A(5); `other` ITC blocks; which month a bill counts in; rate-0 sales in 3.1(c) | 4B(2) with a warning; 4A(5) + 4B(2); later of invoice date and posting day; 3.1(c) |
| #333, #355 | Reverse charge on purchases from unregistered suppliers | Not modelled (no GST, no ITC; 3.1(d) = 0 with a note) |
| #336 | Legal-metrology tag lines (rule 26(f) loose garments, rule 6(1) pre-packed) | Implemented from G.S.R. 648(E) + 2023 amendment; PR asks for sign-off before the pilot |
| #356 | Tally ledger mapping; per-HSN split in the export | Luna-named ledgers; SAC 996331 only (per-HSN deferred) |
| #320, #325, #329 | Schema versions: e-invoice INV-01 v1.1, EWB bulk v1.0.0621, GSTR-1 offline tool v4.1 | Pinned; re-check before the pilot that the portals haven't moved |
| #325 | Intra-state e-way bill thresholds by state | Table as published 2026-10-25; Rajasthan within-city ₹2 L not modelled (₹1 L applies) |
| #332, #357 | Return under a bill-tier threshold; one unit of a BOGO pair returned; open orders when a scheme is paused | No claw-back; pro-rata refund (CBIC 92/11/2019); open orders keep their rules |
| plan §8 Q10 | Commission basis (% of net taxable, reversed on returns); whether alterations are charged | As default; alterations are M2 (RX-49) |

Product sign-offs asked for in PRs: HQ stock is a current snapshot, not clipped at an outlet's join date (#331); a newly published size starts at 0 pcs and shows out of stock until stock arrives, brand edits go live at once, HQ never writes stock into a console-only franchisee (#340, #344).

## 8. Known gaps that matter on day one

- Accountants can't open *GST › E-invoice* / *E-way bills* (API allows owners and managers only), though the plan has the accountant uploading. Change the roles or have a manager upload.
- Receivables: closed by QA-F11 (statement PDF/email) and RX-31b (receipts list and detail, receipt PDF, void with reason, backdated receipts in open months, keep as an advance and apply it later). Still open: an advance can only be applied oldest-bill-first from the web (the API takes named bills), and a cash receipt whose drawer session has closed can't be voided (record the cash going back instead).
- No commission screens (API only, #327). A split-off order loses its salesperson.
- Brand-wide catalog edits make every member outlet resync its whole menu (`changes = NULL`, #341/#358).
- Transfer output tax / ITC isn't in GSTR-3B or the GST summary yet (#349); transfer loaders cap at 2,000 documents per outlet per month without a warning.
- Debit notes can't be cancelled or amended (#348). Credit notes print no IRN QR (#320). E-way bills: no B2C (`URP`) above the threshold, no bill-to/ship-to (#325).
- Promotions apply on the till only (not QR/online), the offers report is gross (#332, #357).
- Opening stock without a purchase posts to a suspense head (#353): load opening stock through the import so the rebuild projects it.
- The Windows app has no camera scan fallback (CSP): use a USB scanner there (#319).
- Load test findings: see the benchmark doc (recompute-availability at 20k variants fixed in this PR).

## 9. Translations

Every RX PR that added screens flagged its hi/mr text as drafts. Before a Hindi or Marathi speaking store uses those screens, a native reviewer goes through the keys of: HQ (`hq_*`, #334, #338, #344), price tags (#336), transfers (#339, #349), GST (#329, #355), books (#352, #353, #356), schemes (#332, #357; Marathi gender of "ऑफर"), receivables (#362), purchasing (#317, #323, #328, #333, #348, #351, #360), counts (#342), retail till (#319, #327), plus this PR's two auth leads. Statutory tag words stay English on purpose (#336).

## Appendix A. Migrations to apply (oldest first)

Assumes the environment is at `20260804100000_add_resources` (see §3). Bold notes need a lock plan.

| # | Migration | Deploy note |
|---:|---|---|
| 1 | `20261005000000_add_user_ban_expires` |  |
| 2 | `20261005100000_loyalty_coupon_idempotency` | Unique indexes: run PRE-DEPLOY-CHECKS §3b duplicate check first |
| 3 | `20261005200000_gateway_refunds` |  |
| 4 | `20261005300000_loyalty_reversal_claimed_and_refund_cursor` | After `gateway_refunds` (same batch) |
| 5 | `20261006100000_order_idempotency_key` |  |
| 6 | `20261006110000_refund_client_idempotency_key` |  |
| 7 | `20261006115000_backfill_out_of_band_schema` | `IF NOT EXISTS`: existing databases already have these objects |
| 8 | `20261006120000_one_delivery_per_order` |  |
| 9 | `20261006130000_delivery_location` |  |
| 10 | `20261006140000_manager_pin_approvals` |  |
| 11 | `20261006150000_better_auth_1_7_schema` |  |
| 12 | `20261007100000_order_completion_time_index` |  |
| 13 | `20261007120000_remove_viewer_role` |  |
| 14 | `20261007130000_table_qr_token_waitlist_table` |  |
| 15 | `20261007140000_floor_areas_fixtures` |  |
| 16 | `20261007200000_pending_gateway_attempts` |  |
| 17 | `20261008100000_order_daily_number` |  |
| 18 | `20261009100000_qr_anti_abuse` |  |
| 19 | `20261010100000_team_invitations_clock` |  |
| 20 | `20261011100000_cash_drawer_one_open` |  |
| 21 | `20261012100000_expense_recurrence_dates` |  |
| 22 | `20261012110000_expense_business_currency` |  |
| 23 | `20261012120000_expense_pending_approver` |  |
| 24 | `20261013100000_order_invoiced_at` |  |
| 25 | `20261014100000_inventory_core` |  |
| 26 | `20261015100000_inventory_counts` |  |
| 27 | `20261016100000_inventory_purchasing` |  |
| 28 | `20261016110000_inventory_purchasing_precision` |  |
| 29 | `20261017100000_customers_core` |  |
| 30 | `20261017100100_customers_permissions` |  |
| 31 | `20261018100000_analytics_indexes` | **Off-peak / CONCURRENTLY**: plain index on `refunds`; build it CONCURRENTLY by hand first on a big table |
| 32 | `20261019100000_loyalty_coupons` |  |
| 33 | `20261020100000_campaigns_dispatch` |  |
| 34 | `20261022100000_analytics_rollup` |  |
| 35 | `20261023100000_business_billing` | Then `scripts/migrate-business-billing.ts` (dry run first): Dodo metadata, MRR, owner notices |
| 36 | `20261023110000_subscription_refunds` |  |
| 37 | `20261023120000_subscription_refunds_table` |  |
| 38 | `20261024100000_align_names_with_schema` | Brief ACCESS EXCLUSIVE renames (no rewrite); shares its timestamp with another folder (applied in name order) |
| 39 | `20261024100000_business_billing_not_null` | shares its timestamp with another folder (applied in name order) |
| 40 | `20261025100000_outbox_retry_dead_letter` |  |
| 41 | `20261026100000_order_tracking_token` | **CONCURRENTLY**: index on `orders`; create it by hand first (deploy notes in the file) |
| 42 | `20261027100000_platform_admin_console` |  |
| 43 | `20261028100000_billing_drift` |  |
| 44 | `20261029100000_agent_consent` |  |
| 45 | `20261030100000_api_key_hardening` |  |
| 46 | `20261031100000_assistant_allowance` |  |
| 47 | `20261031110000_agent_tool_call_restaurant_fk` |  |
| 48 | `20261101100000_plans_v2` |  |
| 49 | `20261102100000_platform_invoices` |  |
| 50 | `20261103100000_admin_list_indexes` | **CONCURRENTLY**: build by hand first on large tables |
| 51 | `20261104100000_billing_razorpay` |  |
| 52 | `20261105100000_gst_credit_notes` |  |
| 53 | `20261106120000_aggregator_orders` | shares its timestamp with another folder (applied in name order) |
| 54 | `20261106120000_service_requests` | shares its timestamp with another folder (applied in name order) |
| 55 | `20261107100000_daily_summary` |  |
| 56 | `20261107120000_devices` |  |
| 57 | `20261108100000_daily_summary_self_verify` |  |
| 58 | `20261113100000_push_subscriptions` |  |
| 59 | `20261114100000_manager_approval_requests` |  |
| 60 | `20261114110000_manager_approval_max_amount` |  |
| 61 | `20261115100000_menu_revision` |  |
| 62 | `20261116100000_change_feed` |  |
| 63 | `20261117100000_offline_grant` |  |
| 64 | `20261118100000_offline_sync` |  |
| 65 | `20261119100000_offline_review` |  |
| 66 | `20261119110000_offline_utc_timestamps` |  |
| 67 | `20261120100000_offline_invoice_at_sync` |  |
| 68 | `20261121100000_offline_tenders` |  |
| 69 | `20261122100000_offline_approvals` |  |
| 70 | `20261122110000_offline_approvals_previous_role` |  |
| 71 | `20261123100000_lan_hub` |  |
| 72 | `20261124100000_outbox_pending_index` | **CONCURRENTLY**: create by hand first on a large `outbox_events` |
| 73 | `20261125100000_compliance_stop_leaks` |  |
| 74 | `20261126100000_breach_readiness` |  |
| 75 | `20261127100000_encrypt_guest_copies` |  |
| 76 | `20261128100000_notices_consent` |  |
| 77 | `20261129100000_retention_offboarding` |  |
| 78 | `20261130100000_dsr_ledger` |  |
| 79 | `20261201100000_table_short_code` |  |
| 80 | `20261202100000_drop_unused_order_indexes` | **CONCURRENTLY**: `DROP INDEX CONCURRENTLY` by hand first |
| 81 | `20261203100000_payment_tips` |  |
| 82 | `20261204100000_manager_approval_item` |  |
| 83 | `20261205100000_delivery_core` |  |
| 84 | `20261206100000_reviews_core` |  |
| 85 | `20261207100000_guest_notifications` |  |
| 86 | `20261208100000_online_bookings` |  |
| 87 | `20261209100000_delivery_resolution` |  |
| 88 | `20261210100000_order_end_customer` | **CONCURRENTLY**: build the index by hand first |
| 89 | `20261211100000_plans_v3_limits` |  |
| 90 | `20261211110000_business_feature_grants` |  |
| 91 | `20261212100000_physical_business_rename` | **Stop the world**: stop every API, apply, `RECONNECT` PgBouncer, start the new build. Runbook `docs/runbooks/fnd-1b-physical-rename.md`; `rollback.sql` |
| 92 | `20261213100000_catalog_rows` | `lock_timeout` 15 s; indexes may be built CONCURRENTLY first; `rollback.sql` |
| 93 | `20261214100000_loc1_branch_dimension` | `rollback.sql` |
| 94 | `20261215100000_cat8b_item_aliases` | `rollback.sql` |
| 95 | `20261216100000_cat7a_retire_menu_json` | **Off-peak**: `LOCK TABLE menu_items IN ACCESS EXCLUSIVE MODE`; restart the API after |
| 96 | `20261217100000_ord4_sales_returns` |  |
| 97 | `20261217110000_ord4_refund_credit_note_split` |  |
| 98 | `20261218100000_cat9_variants` | `rollback.sql`; shares its timestamp with another folder (applied in name order) |
| 99 | `20261218100000_ord5_return_credit` | shares its timestamp with another folder (applied in name order) |
| 100 | `20261219100000_cat7b_drop_categories_retired` | Drops a retired column: irreversible, dump first; shares its timestamp with another folder (applied in name order) |
| 101 | `20261219100000_order_round_idempotency` | shares its timestamp with another folder (applied in name order) |
| 102 | `20261220100000_rx01_accounting_outbox` |  |
| 103 | `20261221100000_rx34_franchise_hq_core` | Re-runs the LOC-1 backfill (idempotent); `franchise_audit_logs` hash chain |
| 104 | `20261221100100_rx35_outlet_lifecycle` |  |
| 105 | `20261221200000_rx02_supplier_v2` |  |
| 106 | `20261221201000_rx03_po_v2` | Backfill: check PO count and Σ total unchanged |
| 107 | `20261221202000_rx04_grn_v2` | Backfills GRN numbers |
| 108 | `20261221203000_rx05_purchase_bills` |  |
| 109 | `20261221204000_rx06_purchase_returns` |  |
| 110 | `20261221205000_rx07_vendor_payments` |  |
| 111 | `20261221206000_rx07b_void_vendor_payments` | `rollback.sql` |
| 112 | `20261221300000_rx20_salesperson_commission` | **CONCURRENTLY**: partial index on `orders.sales_staff_id`; build it by hand first on a big `orders` |
| 113 | `20261221300100_rx21_promotions` |  |
| 114 | `20261221300200_rx31_receivables` | `orders.due_date` under `lock_timeout 5s`: retry off-peak if it times out |
| 115 | `20261221400000_rx24_einvoice_documents` |  |
| 116 | `20261221400100_rx25_eway_bill_documents` |  |
| 117 | `20261221500000_rx08_business_kind` | Restart the API (new cache key) |
| 118 | `20261221501000_rx09_stock_transfers` |  |
| 119 | `20261221502000_rx12_stock_count_scans` |  |
| 120 | `20261221503000_rx47_replenishment` |  |
| 121 | `20261221504000_rx11_transfer_invoices` | Replaces CHECKs (NOT VALID, then VALIDATE) |
| 122 | `20261221600000_rx17_menu_revision_changes` |  |
| 123 | `20261221600100_rx17b_delta_price_book` | `rollback.sql` (turns deltas back into full books) |
| 124 | `20261221700000_rx28_ledger` | Then `ledger:rebuild` (after RX-29) |
| 125 | `20261221700100_rx29_ledger_doc_types` | Then `ledger:rebuild --apply --verify` |
| 126 | `20261221700200_rx33_rollup_dimensions` | **Off-peak**: rebuilds the `sales_daily_items` primary key (one index build over the table); `rollback.sql`; then `rebuild-sales-daily.ts --apply --verify` |
