# Golden flows

One happy path per vertical, end to end over real services and the real
`pos_test` database. Run them with `tools/golden/run-golden.sh [api|web|all]`
(see the script header for the environment it needs).

| Golden | API spec | Web spec | Status |
|---|---|---|---|
| restaurant | `apps/api/test/golden-restaurant.e2e-spec.ts` | `apps/web/tests/golden/restaurant.spec.ts` | live |
| counter | `apps/api/test/golden-counter.e2e-spec.ts` | — | live |
| tables | `apps/api/test/golden-tables.e2e-spec.ts` | — | live |
| salon | `apps/api/test/golden-salon.e2e-spec.ts` | `apps/web/tests/golden/salon.spec.ts` | live |
| retail | `apps/api/test/golden-retail.e2e-spec.ts` | `apps/web/tests/golden/retail.spec.ts`, `apps/web/tests/golden/stock-count.spec.ts`, `apps/web/tests/golden/salespeople.spec.ts` | live; till PRs (lane T) extend it; RX-33 adds the rollup dimensions (the day's `sales_daily_items` carry variant + salesperson and equal the orders, a rebuild changes nothing, Reports › Salespeople shows the sale at its net line value with its commission netted by the return); RX-12 adds a scan stock audit (cycle count by style, scans in two zones merged, variance at WAC, owner approval above the threshold, post with reasons, one `stock_adjustment` outbox row) |
| erp | `apps/api/test/golden-erp.e2e-spec.ts` | `apps/web/tests/golden/books.spec.ts` | live (RX-30 web: a paid sale is in Finance › Books' day book with its lines and order link, the trial balance says Balanced with equal totals and its CSV export is audited, P&L shows the sale's taxable value; RX-04: PO → approve → GRN by scan with landed cost → stock + WAC; direct GRN; RX-05: purchase bill matched 3 ways → posted with ITC + revaluation + outbox row, duplicate invoice refused, held bill released by the owner; RX-06: goods back on the bill with a debit note (heads + ITC reversed, stock at landed cost + the bill's revaluation share, WAC of what stays), more than is left refused without a number, a return without a bill at the moving average); RX-07 extends it; RX-32: the whole flow exported to Tally from the journal (one voucher per entry, every voucher balances, supplier party with GSTIN and state, walk-in sales, Σ vouchers = the trial balance per head, a second file identical, audited), and in the browser Books › Export to Tally downloads the XML and lists it |
| hq | `apps/api/test/golden-hq.e2e-spec.ts` | `apps/web/tests/golden/hq.spec.ts`, `apps/web/tests/golden/transfers.spec.ts` | live (RX-09: same-GSTIN challan transfer warehouse → store; RX-10 web: transfer created by scan, dispatched on a challan, received by scan with one line short, stock and in transit checked; RX-47: low at a store → suggestion → transfer request from the warehouse, low at the warehouse → draft PO, HQ replenishment view); lanes B, D and S extend it |

## Planned (retail-erp-plan §5)

- **golden-erp** (lane A created it in RX-04: PO above the approval
  threshold → owner approves → GRN by variant EAN-13 scan with supplier
  invoice, freight and other charges by value, damaged and partial → the
  rest on a second GRN → a direct GRN; stock value = Σ landed value; GRNs
  write no `accounting_outbox` row; RX-05: the supplier's bill for two GRNs
  and their charges posts at once (CGST + SGST, ITC, due date, WAC
  revalued, one `purchase_bill` outbox row), a repeat invoice number is
  refused, a bill above a direct GRN's price is held until the owner
  releases it; RX-06: debit notes against both bills and one without a bill,
  gap-free `D` series, payable = bills − debit notes, one `debit_note`
  outbox row each). Lanes A, D and E extend it: → vendor payment;
  then the trial balance balances and payables for the supplier are zero.
  Every money document in the flow must have enqueued its
  `accounting_outbox` row (`enqueueAccounting`, `apps/api/src/lib/accounting`).
- **golden-hq** (lane S created it in RX-09; lanes B, D and S extend it):
  two outlets on one GSTIN transfer stock by delivery challan (live: request
  by variant, dispatch at the warehouse WAC, the challan series and the
  RX-23 guard, partial receive with damaged and short valued, WAC at the
  store, ledger nets to zero, refusals); still to come: an
  inter-GSTIN transfer invoice whose destination books the purchase bill with
  ITC; HQ "today" matches each outlet's own figures; GSTR-1 per GSTIN
  aggregates both outlets.

Name a new golden `golden-<name>.e2e-spec.ts`, add it to the spec list in
`run-golden.sh` (the `api` mode names each spec),
refuse any database but `pos_test`, and add its row above.
