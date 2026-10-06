# Manager — UX Specification

**Role:** Manager
**Primary device:** Tablet + Desktop
**Session duration:** Standard (7 days)
**Landing page:** Today's Operations Dashboard

The manager's job is to keep today running smoothly. Everything on the landing page is real-time. They should never need to ask "what's happening right now?" — the dashboard answers that instantly.

---

## 1. Today's Operations Dashboard (Landing Page)

```
+----------------------------------------------------------------+
| RestaurantName              Tue, 30 Mar         [Mgr: Priya]  |
+----------------------------------------------------------------+
|                                                                |
|  +----------+ +----------+ +----------+ +----------+          |
|  | $28,400  | |   47     | |   12     | |  8/20    |          |
|  | Revenue  | | Orders   | | Active   | | Tables   |          |
|  | +12% vs  | | Today    | | Orders   | | Occupied |          |
|  | last Tue | |          | |          | |          |          |
|  +----------+ +----------+ +----------+ +----------+          |
|                                                                |
|  +- ALERTS (3) ------------------------------------------+    |
|  | [!] KOT #47 pending > 15 min (Table 7, Biryani x2)   |    |
|  | [w] Paneer stock low - 2 portions remaining           |    |
|  | [w] Table 3 occupied > 90 min, no new orders          |    |
|  +--------------------------------------------------------+   |
|                                                                |
|  +- KITCHEN STATUS ---------+ +- LIVE ORDERS ------------+    |
|  |                           | |                          |    |
|  | Pending    ====....  5    | | T2  $808  Preparing      |    |
|  | Preparing  ======..  8    | | T7  $1.2K KOT Sent       |    |
|  | Ready      ===.....  3    | | TK1 $340  Ready          |    |
|  |                           | | T5  $520  Served         |    |
|  | Avg Prep: 14 min         | | DL3 $680  Preparing      |    |
|  | Longest:  22 min (T7)    | | T9  $450  New            |    |
|  |                           | |                          |    |
|  | [Open Kitchen Display]    | | [View All Orders]        |    |
|  +---------------------------+ +--------------------------+    |
|                                                                |
|  +- HOURLY REVENUE ----------------------------------------+  |
|  |  $5K|    ##                                              |  |
|  |     | ## ## ##                                           |  |
|  |     | ## ## ## ##    ##                                  |  |
|  |  $0 |-##-##-##-##-  -##-  -  -  -  -  -  -             |  |
|  |     10  11  12   1   2   3   4   5   6   7   8          |  |
|  +----------------------------------------------------------+  |
|                                                                |
|  +- STAFF ON DUTY ----------------------------------------+   |
|  | Rahul (Captain)  12 orders  $8,200   Clock: 4h 20m     |   |
|  | Amit  (Captain)   9 orders  $6,100   Clock: 3h 45m     |   |
|  | Priti (Kitchen)  - preparing 3 items  Clock: 5h 10m    |   |
|  | Sunil (Kitchen)  - preparing 2 items  Clock: 4h 50m    |   |
|  +--------------------------------------------------------+   |
+----------------------------------------------------------------+
```

### Alert Types

| Priority | Trigger | Action |
|----------|---------|--------|
| Red | KOT pending > threshold (15m default) | Tap to open order, escalate to kitchen |
| Red | Payment void requested | Tap to approve/reject |
| Amber | Stock below reorder level | Tap to view inventory, create PO |
| Amber | Table occupied > 90m with no new orders | Tap to view table, maybe customer needs attention |
| Amber | QR self-order waiting > 5m for acceptance | Tap to accept/reject |
| Blue | Staff shift ending in 30m | Informational |
| Green | Daily revenue target hit | Celebration |

---

## 2. Manager Sidebar Navigation

```
[*] Today's Dashboard     <-- Landing page
[ ] Live Orders           <-- All active orders with filters
[ ] Kitchen Display       <-- Full-screen KDS
[ ] Table Map             <-- Visual floor plan
[ ] Order History         <-- Search past orders, reprint bills
[ ] Staff on Duty         <-- Who's working, performance
[ ] Daily Report          <-- End-of-day summary
[ ] Alerts & Inventory    <-- Stock alerts, low items
[ ] Cash Drawer           <-- Opening/closing, cash count
[ ] Expenses              <-- Log daily expenses
[ ] Discounts & Comps     <-- Approve/track discounts given
```

---

## 3. Live Order Management

Manager sees ALL orders across all staff. Can intervene on any order.

```
+------------------------------------------------------------+
| Live Orders          [All] [Dine-in] [Takeaway] [Delivery] |
|                      [New] [Preparing] [Ready] [Served]     |
+------------------------------------------------------------+
|                                                             |
| -- NEW (2) -----------------------------------------------  |
| TK-045  Takeaway  2 items  $340   Rahul   2m ago           |
| QR-012  Table 4   5 items  $890   Self    30s ago  [!]     |
|                                                             |
| -- PREPARING (5) -----------------------------------------  |
| T2-KOT3  Table 2   3 items  $808   Rahul  8m               |
| T7-KOT1  Table 7   4 items  $1.2K  Amit   18m  [!!]       |
| DL-003   Delivery  2 items  $680   Rahul  5m               |
| T9-KOT1  Table 9   3 items  $450   Amit   2m               |
| T5-KOT2  Table 5   1 item   $180   Rahul  12m              |
|                                                             |
| -- READY (3) ---------------------------------------------  |
| TK-043  Takeaway   3 items  $520   Amit   1m               |
| T1-KOT2 Table 1    2 items  $300   Rahul  3m               |
| DL-001  Delivery   4 items  $950   Rahul  5m               |
+------------------------------------------------------------+
```

### Manager-Only Order Actions

| Action | When Available | Requires |
|--------|---------------|----------|
| Accept/Reject QR order | New QR self-orders | Tap to accept or reject with reason |
| Reassign order | Any active order | Select new staff member from dropdown |
| Override price | Any active order item | Enter new price + reason (audit logged) |
| Comp item | Any active order item | Select reason: customer complaint, quality issue, promotion |
| Priority escalate | Any preparing order | Bumps to front of kitchen queue |
| Cancel order | Any active order | Select reason, confirm. Cancelled items removed from KOT. |
| Void payment | Completed payment | Manager PIN required. Full audit trail. |
| Reopen order | Recently completed | Adds items back, recalculates balance |

---

## 4. Cash Drawer Management

Manager opens/closes the cash drawer each shift.

```
+--------------------------------------------+
| Cash Drawer - Shift: Morning (10am-6pm)    |
+--------------------------------------------+
|                                            |
| Opening Balance:        $5,000             |
| Cash Sales Today:       $12,400            |
| Cash Refunds:           -$340              |
| Petty Cash Out:         -$800              |
| --------------------------------           |
| Expected in Drawer:     $16,260            |
|                                            |
| DENOMINATION COUNT                         |
| $500 x [  ] = $                            |
| $200 x [  ] = $                            |
| $100 x [  ] = $                            |
|  $50 x [  ] = $                            |
|  $20 x [  ] = $                            |
|  $10 x [  ] = $                            |
| Coins       [  ] = $                       |
| --------------------------------           |
| Actual Count:           $_______           |
| Difference:             $____              |
|                                            |
| [Close Shift & Submit Count]               |
+--------------------------------------------+
```

- Difference is highlighted: green (exact/over), red (short)
- All counts logged with timestamp and manager name
- Cash drawer report available in daily summary

---

## 5. Daily Report (End of Day)

Generated at shift end or day end. Exportable as PDF.

```
+-----------------------------------------------------+
| Daily Report - 30 Mar 2026           [Export PDF]    |
+-----------------------------------------------------+
|                                                      |
| SALES SUMMARY                                        |
| Total Orders:          47                            |
| Dine-in:               28    $18,200                 |
| Takeaway:              12    $6,400                  |
| Delivery:               5    $3,200                  |
| QR Self-Order:          2    $600                    |
| ------                                               |
| Gross Revenue:                $28,400                |
| Discounts Given:              -$1,200                |
| Refunds:                      -$340                  |
| Net Revenue:                  $26,860                |
|                                                      |
| PAYMENT BREAKDOWN                                    |
| Cash:         $12,400  (46%)  ========....           |
| UPI:          $9,800   (37%)  =======.....           |
| Card:         $4,660   (17%)  ===.........           |
|                                                      |
| TAX COLLECTED                                        |
| CGST:         $670.50                                |
| SGST:         $670.50                                |
| Total Tax:    $1,341.00                              |
|                                                      |
| STAFF PERFORMANCE                                    |
| Rahul:  18 orders  $11,200  Avg $622                |
| Amit:   14 orders  $9,600   Avg $686                |
| Priti:  15 orders  $7,600   Avg $507                |
|                                                      |
| TOP SELLING ITEMS                                    |
| 1. Butter Chicken      22 portions   $7,700         |
| 2. Naan                45 pieces     $1,350         |
| 3. Biryani (Chicken)   18 portions   $5,760         |
|                                                      |
| CANCELLED ORDERS: 3                                  |
| - T4 -- Customer left (Rahul)                       |
| - TK-031 -- Wrong order (Amit)                      |
| - DL-002 -- Out of delivery range (System)          |
|                                                      |
| INVENTORY ALERTS                                     |
| - Paneer: 2 portions left (reorder needed)          |
| - Chicken: 5 kg left (normal)                       |
| - Cooking Oil: 2L left (LOW)                        |
+-----------------------------------------------------+
```

---

## 6. Discount & Comp Approval

When staff applies a discount above the auto-approve threshold, manager receives a push notification:

```
+------------------------------------------+
| Discount Approval Request                |
|                                          |
| Staff: Rahul                             |
| Table: 5                                 |
| Bill Amount: $2,400                      |
| Discount: 20% ($480)                     |
| Reason: "Regular customer, birthday"     |
|                                          |
| [Reject]                [Approve]        |
+------------------------------------------+
```

### Discount Tracking Dashboard

Manager can see all discounts given today:

| Time | Staff | Table | Bill | Discount | Reason | Approved By |
|------|-------|-------|------|----------|--------|-------------|
| 12:30 | Rahul | T5 | $2,400 | 20% ($480) | Birthday | Priya |
| 1:15 | Amit | T3 | $800 | 10% ($80) | Auto | - |
| 2:00 | Rahul | TK | $340 | 5% ($17) | Auto | - |

Total discounts today: $577 (2.1% of revenue)

---

## 7. Staff Performance View

```
+----------------------------------------------------------+
| Staff on Duty                           [Print Roster]    |
+----------------------------------------------------------+
|                                                          |
| NAME      ROLE      ORDERS  REVENUE  AVG    CLOCK       |
| -------------------------------------------------------- |
| Rahul     Captain   18      $11,200  $622   4h 20m      |
| Amit      Captain   14      $9,600   $686   3h 45m      |
| Priti     Kitchen   -       -        -      5h 10m      |
| Sunil     Kitchen   -       -        -      4h 50m      |
| Neha      Captain   0       $0       -      0h 15m      |
|                                                          |
| Off Duty Today:                                          |
| Ravi (Captain) - Day off                                 |
| Meera (Kitchen) - Sick leave                             |
+----------------------------------------------------------+
```

Manager can:
- See who's on duty and their performance
- Reassign staff roles for the shift
- Clock in/out staff manually if they forgot
- View attendance history
