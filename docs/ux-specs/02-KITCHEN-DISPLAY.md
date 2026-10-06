# Kitchen Display System (KDS) — UX Specification

**Role:** Kitchen Staff
**Primary device:** Wall-mounted screen (landscape) or dedicated tablet
**Session duration:** Always-on during operating hours
**Landing page:** KOT queue (full-screen, no navigation)

The KDS is a single-purpose display. No sidebars, no navigation, no settings. Just orders that need to be cooked.

---

## 1. Single Kitchen Mode (Default)

Full-screen grid of active KOTs. New orders appear on the right, completed ones slide off the left.

```
+----------------------------------------------------------------+
| KITCHEN                    Pending: 5  Preparing: 8            |
| Avg Prep: 12m              [Sound ON]  [Fullscreen]            |
+---------------+---------------+---------------+----------------+
| KOT #47       | KOT #48       | KOT #49       | KOT #50       |
| T7 - Dine-in  | TK - Takeaway | T2 - Dine-in  | DL - Delivery |
| 18m RED       | 8m YELLOW     | 3m GREEN      | 1m GREEN      |
| Capt: Amit    | Capt: Rahul   | Capt: Rahul   | Capt: Amit    |
|---------------|---------------|---------------|----------------|
| 2x Biryani    | 1x Paneer     | 1x Butter     | 2x Dal        |
|   (Chicken)   |   Tikka       |   Chicken     |   Makhani     |
|   [DONE]      |   [START]     |   +Spicy      |   [START]     |
|               |               |   [START]     |               |
| 1x Dal Fry    | 2x Naan       |               | 1x Biryani    |
|   [PREPARING] |   [START]     | 2x Naan       |   (Veg)       |
|               |               |   [START]     |   [START]     |
| 1x Raita      | 1x Coke       |               |               |
|   [START]     |   [DONE]      | 1x Raita      | 3x Naan       |
|               |               |   [START]     |   [START]     |
|---------------|---------------|---------------|----------------|
| [ALL READY]   | [ALL READY]   | [ALL READY]   | [ALL READY]   |
+---------------+---------------+---------------+----------------+
```

### Color Coding (by time elapsed)

| Color | Time | Meaning |
|-------|------|---------|
| Green | < 5 min | Fresh, on time |
| Yellow | 5-15 min | Getting old, prioritize |
| Red | > 15 min | Overdue, immediate attention |

### Item Status Flow

```
[START] --> [PREPARING] --> [DONE]
```

- **Tap item** to advance to next status
- **Tap "ALL READY"** to mark entire KOT as complete and notify the captain/waiter
- **Completed KOTs** slide off screen after 5 seconds

### KOT Card Information

Each KOT card shows:
- **KOT number** — sequential per day
- **Source** — table number, takeaway token, or delivery ID
- **Order type** — Dine-in, Takeaway, Delivery, QR (color-coded strip at top)
- **Time elapsed** — minutes since KOT was sent
- **Captain name** — who placed the order
- **Items** — name, quantity, modifiers, special instructions
- **Priority flag** — if manager escalated, card has pulsing border

### Special Displays

| Scenario | Display |
|----------|---------|
| Special instructions | Yellow highlight below item: "No onion, less oil" |
| Cancelled item | Strikethrough text + red "CANCELLED" badge |
| Priority order | Pulsing amber border on entire card |
| Reprint | "REPRINT" watermark across card |
| Modified order | "MODIFIED" badge + changed items highlighted |

### Sound Alerts

| Event | Sound |
|-------|-------|
| New KOT arrives | Short bell chime |
| Priority order | Urgent double-beep |
| Item cancelled | Low tone |
| All items done on KOT | Success chime |

---

## 2. Multi-Station KDS (Pro / Enterprise)

Each station only sees items that belong to it. Item-to-station mapping is configured by the owner in settings (each menu category maps to a station).

### Station Configuration Example

| Station | Categories |
|---------|-----------|
| Grill & Stove | Main Course, Starters (non-veg) |
| Tandoor | Breads, Tandoori items |
| Desserts | Desserts, Ice Cream |
| Drinks | Beverages (hot & cold) |
| Salads & Cold | Salads, Raita, Chutneys |

### Station Screen

Each station screen shows only its relevant items:

```
+----------------------------------------------+
| STATION: TANDOOR            Pending: 4       |
| Avg Prep: 6m               [Sound ON]        |
+----------------------+-----------------------+
| KOT #47 (T7)        | KOT #49 (T2)         |
| 3m GREEN             | 1m GREEN              |
|----------------------|-----------------------|
| (no tandoor items)   | 2x Naan    [START]    |
|                      |                       |
| KOT #48 (TK)        | KOT #50 (DL)         |
| 8m YELLOW            | 1m GREEN              |
|----------------------|-----------------------|
| 2x Naan    [START]   | 3x Naan    [START]    |
| 1x Paneer  [START]   |                       |
|   Tikka              |                       |
+----------------------+-----------------------+
```

### Cross-Station Coordination

- A KOT only appears on a station if it has items for that station
- "ALL READY" button appears per-station — marks that station's items as done
- The captain/waiter is notified only when ALL stations have completed their items for a KOT
- Each station sees a small indicator: "Waiting on: Grill (2 items)" to know what's blocking

### Station Setup (Owner Settings)

```
KDS Station Setup
+--------------------------------------------------+
| Station Name: [Tandoor          ]                 |
| Display Color: [Orange dropdown ]                 |
|                                                   |
| Assigned Categories:                              |
| [x] Breads                                       |
| [x] Tandoori Starters                            |
| [ ] Main Course                                  |
| [ ] Desserts                                     |
| [ ] Beverages                                    |
|                                                   |
| [Save Station]  [Delete Station]                 |
+--------------------------------------------------+
```

---

## 3. Hall / Customer Display

Optional screen placed at the counter for takeaway/delivery customers to see their order status.

```
+--------------------------------------------+
|         YOUR ORDER STATUS                  |
|                                            |
|  READY FOR PICKUP                          |
|  Token 43                                  |
|  Token 41                                  |
|                                            |
|  PREPARING                                 |
|  Token 45   ~8 min                         |
|  Delivery DL-003   ~12 min                 |
|                                            |
|  RECEIVED                                  |
|  Token 46   ~15 min                        |
|                                            |
+--------------------------------------------+
```

- Auto-refreshes every 5 seconds
- Large font, readable from 3 meters away
- Ready orders move to top with green highlight
- Sound plays when an order moves to "Ready"
- Configurable: show or hide estimated times

---

## 4. KDS Configuration Options

| Setting | Default | Options |
|---------|---------|---------|
| Alert sound | Bell chime | Bell, Buzzer, Beep, None |
| Overdue threshold | 15 minutes | 5, 10, 15, 20, 30 min |
| Auto-clear completed | 5 seconds | 3, 5, 10, 15 sec, Manual |
| Columns | 4 | 2, 3, 4, 5, 6 |
| Font size | Large | Medium, Large, Extra Large |
| Show captain name | Yes | Yes, No |
| Show elapsed time | Yes | Yes, No |
| Sort order | Oldest first | Oldest first, Priority first, By type |
| Fullscreen on load | No | Yes, No |
| Screen timeout | Never | Never, 30m, 1h, 2h |
