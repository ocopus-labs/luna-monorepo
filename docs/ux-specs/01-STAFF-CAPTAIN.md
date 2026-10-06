# Staff & Captain — UX Specification

**Role:** Staff / Captain (Waiter)
**Primary device:** Tablet (portrait) + Phone
**Session duration:** Extended (12-hour shift)
**Landing page:** Full-screen POS home

This is the most critical screen in the entire app. If this is slow or confusing, the product fails. Every interaction must complete in under 2 seconds.

---

## 1. POS Home (Landing Page)

The staff's entire world is this screen. Left sidebar for order modes, main area shows table map.

```
+----------------------------------------------------------+
| [Logo] RestaurantName          [Staff: Rahul]  [Logout]  |
+----------+-----------------------------------------------+
|          |                                               |
|  DINE IN |   +-----+ +-----+ +-----+ +-----+           |
|          |   | T1  | | T2  | | T3  | | T4  |           |
| TAKEAWAY |   | Gr  | | Re  | | Yl  | | Gr  |           |
|          |   |Free | |$840 | |Wait | |Free |           |
| DELIVERY |   +-----+ +-----+ +-----+ +-----+           |
|          |   +-----+ +-----+ +-----+ +-----+           |
| QR ORDER |   | T5  | | T6  | | T7  | | T8  |           |
|          |   | Re  | | Gr  | | Re  | | Gr  |           |
| -------- |   |$520 | |Free | |$1.2K| |Free |           |
|          |   +-----+ +-----+ +-----+ +-----+           |
| RUNNING  |                                               |
| ORDERS   |   Legend: Green=Free  Red=Occupied            |
|  (12)    |           Yellow=Reserved                     |
|          |   [+ New Takeaway Order]  [+ New Delivery]    |
| KOT VIEW |                                               |
|          |                                               |
+----------+-----------------------------------------------+
| Today: 47 orders  $28,400 revenue  3 pending KOTs       |
+----------------------------------------------------------+
```

### Behaviors

- **Tap occupied table** — opens that table's running order (add items, print KOT, settle bill)
- **Tap free table** — starts new dine-in order for that table
- **Takeaway / Delivery** buttons — skip table selection, go straight to menu
- **Running Orders** — shows all active orders across all types in a scrollable list
- **KOT View** — shows only kitchen-pending items (what's been sent but not ready)
- **QR Order** — incoming self-orders needing staff acceptance
- **Bottom bar** — today's summary so staff can see their performance

### Table Colors

| Color | Meaning |
|-------|---------|
| Green | Free / Available |
| Red | Occupied (active order) |
| Yellow | Reserved (upcoming reservation) |
| Blue | Order ready (food at pass, needs serving) |
| Grey | Disabled / Out of service |

Table tiles show: table number, status color, and current bill amount if occupied.

---

## 2. Order Taking Screen

The core workflow. Staff must be able to add 5 items in under 30 seconds.

```
+--------------+-----------------------------------------+
| CATEGORIES   |  MENU ITEMS                    CART (3) |
|              |                                         |
| * Popular    |  +-----------+ +-----------+  +--------+|
| Starters     |  |Paneer     | |Butter     |  |1x Pan  ||
| Main Course  |  |Tikka      | |Chicken    |  | Tikka  ||
| Rice & Biryani| |$280   [+] | |$350   [+] |  | $280   ||
| Breads       |  +-----------+ +-----------+  |        ||
| Drinks       |  +-----------+ +-----------+  |1x But  ||
| Desserts     |  |Dal        | |Biryani    |  | Chkn   ||
|              |  |Makhani    | |(Chicken)  |  | +Spicy ||
|              |  |$220   [+] | |$320   [+] |  | $370   ||
| ------------ |  +-----------+ +-----------+  |        ||
| [Search...] |                                |2x Naan ||
|              |  [VEG ONLY toggle]            | $60    ||
|              |                               +--------+|
|              |                               |Sub $770 ||
|              |                               |Tax $38  ||
|              |                               |Tot $808 ||
|              |                               +--------+|
|              |                               |SEND KOT||
|              |                               |SAVE    ||
|              |                               +--------+|
+--------------+-----------------------------------------+
```

### Speed Features

| Gesture / Action | Result |
|-----------------|--------|
| **Single tap** on menu item | Add to cart (qty = 1), no confirmation |
| **Long press** on menu item | Open modifier popup (size, spice, add-ons) |
| **Swipe right** on cart item | Increase quantity by 1 |
| **Swipe left** on cart item | Decrease quantity (remove at 0) |
| **Tap cart item** | Edit modifiers / special instructions |
| **Search bar** | Instant filter — type "pan" to find "Paneer Tikka" |
| **VEG toggle** | Instantly filter to vegetarian items only |
| **Category tap** | Filter items to that category |

### Menu Item States

| State | Display |
|-------|---------|
| Available | Normal card with price and [+] button |
| Low stock | Normal card + amber "3 left" badge |
| Out of stock | Greyed out, "Unavailable" badge, tap disabled |
| New item | Green "NEW" badge for first 7 days |

### Cart Behaviors

- Cart persists if staff navigates away (stored in sessionStorage per table)
- **Guest count** selector at top — used for per-person billing and analytics
- **Send KOT** immediately sends to kitchen — order stays open for more items
- **Multiple KOTs per order** — customer orders appetizers first, main course later. Each KOT is a batch.
- **Save Draft** — preserves order if staff needs to step away. Draft icon appears on table tile.

---

## 3. Modifier / Customization Popup

Triggered by long-press on a menu item, or tapping a cart item to edit.

```
+----------------------------------+
|  Butter Chicken - $350           |
|                                  |
|  SIZE                            |
|  [Half $200] [Full $350*]       |
|                                  |
|  SPICE LEVEL                     |
|  [Mild] [Medium*] [Spicy] [XX]  |
|                                  |
|  ADD-ONS                         |
|  [ ] Extra Gravy +$30           |
|  [ ] Boneless +$50              |
|  [ ] Extra Butter +$20          |
|                                  |
|  SPECIAL INSTRUCTIONS            |
|  [No onion, less oil............]|
|                                  |
|  QTY: [-] 1 [+]                 |
|                                  |
|  [Cancel]            [Add $350]  |
+----------------------------------+
```

### Modifier Rules

- **Size** — single select, required if item has sizes configured
- **Spice Level** — single select, optional, defaults to "Medium"
- **Add-ons** — multi-select, each has its own price
- **Preparation** — multi-select tags (e.g., "Well done", "No garlic")
- **Removals** — ingredients to remove (e.g., "No onion", "No cilantro")
- **Special instructions** — free-text, max 200 characters, visible on KOT
- **Quantity** — defaults to 1, range 1-99

---

## 4. Settlement / Payment

Triggered by tapping "Settle" on a table's order. Full bill summary with payment options.

```
+----------------------------------------------+
|  Bill - Table 2                  [Print Bill] |
+----------------------------------------------+
|  1x Paneer Tikka              $280           |
|  1x Butter Chicken (+Spicy)   $370           |
|  2x Naan                      $60            |
|  ------------------------------------        |
|  Subtotal                     $710           |
|  CGST (2.5%)                  $17.75         |
|  SGST (2.5%)                  $17.75         |
|  ------------------------------------        |
|  TOTAL                        $745.50        |
|                                              |
|  DISCOUNT                                    |
|  [None] [5%] [10%] [15%] [Custom]           |
|                                              |
|  PAYMENT METHOD                              |
|  +------+ +------+ +------+ +------+       |
|  | CASH | | CARD | | UPI  | |SPLIT |       |
|  +------+ +------+ +------+ +------+       |
|                                              |
|  Cash Received: [$800      ]                 |
|  Change: $54.50                              |
|                                              |
|  [Apply Loyalty: 120 pts = $60 off]         |
|                                              |
|  [SETTLE BILL $745.50]                       |
+----------------------------------------------+
```

### Payment Flows

**Cash:**
1. Staff selects CASH
2. Enters amount received (quick buttons: exact, round up)
3. System calculates change
4. Staff taps "Settle" — receipt prints, table freed

**Card / UPI:**
1. Staff selects CARD or UPI
2. Optional: enter transaction reference number
3. Staff taps "Settle" — receipt prints, table freed

**Split Payment:**
1. Staff taps SPLIT
2. Choose mode: **Split Equally** (by guest count), **Split by Items** (assign items to each person), **Custom Amounts**
3. Each split becomes a separate payment — one can be Cash, another UPI
4. All splits must total the bill amount
5. Table freed only when all splits are settled

### Discount Rules

- Staff can apply up to a threshold (e.g., 10%) without approval
- Discounts above threshold require manager approval (push notification sent)
- All discounts logged with reason for audit trail
- Discount types: percentage, fixed amount, or coupon code

### After Settlement

- Receipt auto-prints (if printer configured)
- Table status changes to "Free"
- Order moves to "Completed" in history
- Inventory auto-deducted based on ingredients
- Loyalty points awarded to customer (if linked)
- Staff's daily stats updated

---

## 5. Running Orders View

List of all active orders for the logged-in staff member (or all, for managers).

```
+----------------------------------------------------------+
| Running Orders (12)     [My Orders] [All Orders]          |
| [Dine-in] [Takeaway] [Delivery] [QR Self-Order]         |
+----------------------------------------------------------+
|                                                          |
| T2   Dine-in   3 items  $808   KOT Sent   8m ago       |
| T7   Dine-in   4 items  $1.2K  Preparing  18m ago [!]  |
| TK1  Takeaway  2 items  $340   Ready      1m ago  [*]  |
| T5   Dine-in   2 items  $520   Served     25m ago      |
| DL3  Delivery  3 items  $680   Preparing  5m ago       |
| T9   Dine-in   3 items  $450   New        2m ago       |
|                                                          |
+----------------------------------------------------------+
```

Tapping any order opens the order detail with full item list and actions.

---

## 6. Staff-Specific Features

### Table Transfer
Move a running order from one table to another (customer wants to move):
1. Open order → Actions menu → "Transfer Table"
2. Select destination table (must be free)
3. Confirm — order moves, original table freed

### Merge Tables
Combine two tables into one bill (party joins together):
1. Open order → Actions menu → "Merge Tables"
2. Select other table(s) to merge
3. Confirm — items combined into one order, other tables freed

### Reprint KOT
If printer failed or kitchen lost the ticket:
1. Open order → Actions menu → "Reprint KOT"
2. Select which KOT batch to reprint (or "All")
3. KOT reprints with "REPRINT" watermark

### Cancel Item
Requires reason selection (for audit trail):
1. Tap item in cart → "Cancel"
2. Select reason: Customer changed mind, Out of stock, Wrong item, Other
3. If item already sent to kitchen, KOT cancellation notification sent to kitchen display

### Shift Summary
At shift end, staff can see:
- Total orders taken
- Total revenue generated
- Average order value
- Items sold (top 5)
- Tips received (if tracked)
- Shift duration

---

## 7. Mobile (Phone) Adaptations

On phone screens, the 3-column layout collapses:

1. **Home** — table grid becomes a scrollable list with status pills
2. **Order taking** — full-screen menu items, cart slides up as bottom sheet
3. **Cart** — full-screen view when opened, swipe down to minimize
4. **Payment** — full-screen payment form
5. **Search** — overlay search with keyboard auto-focus
