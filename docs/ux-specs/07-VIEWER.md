# Viewer — UX Specification

> **Superseded (decision 2026-10-07):** the business VIEWER role was removed; existing viewers became staff. Kept for history; the accountant parts are covered by PRD 13/14.

**Role:** Viewer / Accountant / Auditor
**Primary device:** Desktop
**Session duration:** Standard (7 days)
**Landing page:** Read-Only Business Dashboard

Viewers have complete visibility into business data but cannot modify anything. This role is designed for investors, accountants, auditors, or business partners who need to review performance and financials without the risk of accidental changes.

---

## 1. What Viewers See

The viewer's interface is identical to the Business Owner dashboard but with all action buttons removed. Every page shows a "Read Only" indicator.

```
+------------------------------------------------------------+
| MyRestaurant               READ ONLY          [Viewer]     |
+------------------------------------------------------------+
```

---

## 2. Viewer Sidebar Navigation

```
[ ] Dashboard         <-- Revenue, orders, trends (read-only)
[ ] Analytics         <-- All charts and metrics
[ ] Order History     <-- Browse, search orders (no edit)
[ ] Payment History   <-- All payments and refunds
[ ] Expense Reports   <-- Monthly expense summaries
[ ] Inventory Status  <-- Current stock levels
[ ] Menu              <-- View menu items and pricing

NO ACCESS TO:
 x  POS / order taking
 x  Menu editing
 x  Settings
 x  Team management
 x  Table management
 x  Any write operations
```

---

## 3. Dashboard (Read-Only)

Same layout as Business Owner dashboard (Section 1 in 04-BUSINESS-OWNER.md) with these differences:

| Element | Owner | Viewer |
|---------|-------|--------|
| KPI cards | Shown | Shown |
| Revenue trend | Shown | Shown |
| Top sellers | Shown | Shown |
| Revenue by type | Shown | Shown |
| Alerts | Shown (actionable) | Hidden (not relevant) |
| Payment split | Shown | Shown |
| Peak hours | Shown | Shown |
| Period selector | Shown | Shown |

---

## 4. Available Reports

Viewers can access all historical data and export it. This is their primary value.

### Financial Reports

| Report | Contents | Export |
|--------|----------|--------|
| Revenue Summary | Gross, discounts, refunds, net, tax | PDF, CSV |
| Payment Breakdown | By method (cash/UPI/card), by date | CSV |
| Tax Report | CGST, SGST, total by period | PDF, CSV |
| Expense Summary | By category, by date, by vendor | PDF, CSV |
| P&L Statement | Revenue - costs = profit, by period | PDF |

### Operational Reports

| Report | Contents | Export |
|--------|----------|--------|
| Order History | All orders with status, items, amounts | CSV |
| Item Performance | Sales by item, revenue, cost, margin | CSV |
| Customer Report | Customer list, lifetime value, frequency | CSV |
| Inventory Valuation | Current stock, value, cost per unit | CSV |
| Staff Performance | Orders per staff, revenue per staff | CSV |

### Export Capabilities

Every data table the viewer sees has an export button:
- **CSV** — raw data for spreadsheet analysis
- **PDF** — formatted report with charts (where applicable)
- Date range filtering on all exports
- Exports include the viewer's name and timestamp as metadata

---

## 5. What Viewers Cannot Do

The following elements are completely hidden (not greyed out — hidden):

- All "Add", "Edit", "Delete", "Create" buttons
- POS/order taking interface
- Menu management actions
- Settings pages
- Team management
- Table layout editor
- Inventory adjustments (can view stock, not modify)
- Expense creation (can view reports, not add entries)
- Any form submissions
- Discount/comp approvals
- Payment processing

---

## 6. Accountant-Specific Views

If the viewer's role is specifically "Accountant" (a sub-type of viewer), they additionally see:

### GST Filing Summary

```
+------------------------------------------------------------+
| GST Summary — March 2026          [Export for Filing]       |
+------------------------------------------------------------+
|                                                            |
| OUTWARD SUPPLIES                                           |
| Taxable Value:     $3,98,400                               |
| CGST Collected:    $9,960                                  |
| SGST Collected:    $9,960                                  |
| Total Tax:         $19,920                                 |
|                                                            |
| BY TAX RATE                                                |
| 5% Items:   $2,40,000 taxable  -> $12,000 tax             |
| 12% Items:  $1,20,000 taxable  -> $14,400 tax             |
| 18% Items:  $38,400 taxable    -> $6,912 tax              |
|                                                            |
| INVOICE SUMMARY                                            |
| Total Invoices:    1,247                                   |
| First Invoice:     INV-2026-001 (01 Mar)                   |
| Last Invoice:      INV-2026-1247 (31 Mar)                  |
|                                                            |
| [Download GSTR-1 Format]  [Download HSN Summary]           |
+------------------------------------------------------------+
```

### Expense Categorization

```
+------------------------------------------------------------+
| Expense Report — March 2026       [Export]                  |
+------------------------------------------------------------+
|                                                            |
| CATEGORY          AMOUNT     % OF TOTAL   VS LAST MONTH   |
| ---------------------------------------------------------- |
| Food/Ingredients  $5,80,000   42%         +5%             |
| Staff Salaries    $4,20,000   30%         0%              |
| Rent              $2,40,000   17%         0%              |
| Utilities         $60,000     4%          +12%            |
| Marketing         $45,000     3%          -20%            |
| Maintenance       $30,000     2%          +50%            |
| Other             $25,000     2%          -10%            |
| ------                                                     |
| TOTAL EXPENSES    $14,00,000                               |
|                                                            |
| NET PROFIT: $3,98,400 - $14,00,000 = ... (see P&L)       |
+------------------------------------------------------------+
```
