# Business Owner — UX Specification

**Role:** Business Owner / Restaurant Owner
**Primary device:** Desktop + Tablet
**Session duration:** Standard (7 days)
**Landing page:** Business Health Dashboard

The owner cares about trends, money, and growth. They don't need to see individual KOTs or manage live orders (that's the manager's job). They need to answer: "Is my business growing? Where am I losing money? What should I change?"

---

## 1. Business Health Dashboard (Landing Page)

```
+--------------------------------------------------------------------+
| MyRestaurant                    [Today] [This Week] [Month]        |
+--------------------------------------------------------------------+
|                                                                    |
|  +------------+ +------------+ +------------+ +------------+      |
|  | $4.2L      | |  1,247     | | $336       | |  89%       |      |
|  | Revenue    | | Orders     | | Avg Order  | | Order      |      |
|  | +8% vs     | | +12% vs   | | +3% vs     | | Completion |      |
|  | last month | | last month | | last month | | Rate       |      |
|  +------------+ +------------+ +------------+ +------------+      |
|                                                                    |
|  +- REVENUE TREND (30 days) --------------------------------+     |
|  |  $20K|         /\                                        |     |
|  |      |    /\  /  \    /\     /\                          |     |
|  |  $10K|/\/  \/    \/ \/  \ /\  \/\                       |     |
|  |      |                        \/                         |     |
|  |   $0 |----------------------------------------          |     |
|  |       1    5    10   15   20   25   30                   |     |
|  +----------------------------------------------------------+     |
|                                                                    |
|  +- TOP SELLERS -----------+ +- REVENUE BY TYPE ----------+       |
|  | 1. Butter Chicken  $62K | |                            |       |
|  | 2. Biryani         $48K | | Dine-in   58%  =========  |       |
|  | 3. Paneer Tikka    $35K | | Takeaway  26%  ====       |       |
|  | 4. Naan            $18K | | Delivery  12%  ==         |       |
|  | 5. Dal Makhani     $15K | | QR Order   4%  =          |       |
|  +-------------------------+ +----------------------------+       |
|                                                                    |
|  +- ALERTS ------------------------------------------------+     |
|  | [!] Subscription renews in 5 days -- $1,999/month       |     |
|  | [w] 3 inventory items below reorder level               |     |
|  | [w] Staff "Sunil" hasn't logged in for 7 days           |     |
|  | [i] GST filing due: April 20 -- $12,400 collected       |     |
|  +----------------------------------------------------------+     |
|                                                                    |
|  +- PAYMENT SPLIT --------+ +- PEAK HOURS ----------------+      |
|  |                         | |                              |      |
|  | Cash  38%               | | Lunch:  12-2pm  $8,400/day  |      |
|  | UPI   42%               | | Dinner: 7-10pm  $12,200/day |      |
|  | Card  20%               | | Snacks: 4-6pm   $3,100/day  |      |
|  |                         | |                              |      |
|  |                         | | Busiest: Friday 7-9pm       |      |
|  |                         | | Slowest: Tuesday 2-4pm      |      |
|  +-------------------------+ +------------------------------+      |
+--------------------------------------------------------------------+
```

---

## 2. Owner Sidebar Navigation

```
[*] Dashboard              <-- Business health overview

[>] Analytics
    |-- Revenue Analysis
    |-- Item Performance
    |-- Customer Insights
    |-- Staff Performance

[>] Menu Management
    |-- Items & Pricing
    |-- Categories
    |-- Modifiers
    |-- Availability

[ ] Orders                 <-- Order history & search
[ ] Tables & Floor Plan    <-- Layout designer
[ ] Customers              <-- CRM, loyalty, order history

[>] Inventory
    |-- Stock Levels
    |-- Suppliers
    |-- Stock Take
    |-- Wastage Log

[>] Expenses
    |-- Daily Log
    |-- Monthly Reports
    |-- Categories

[ ] Team                   <-- Staff, roles, invitations

[>] Settings
    |-- Business Profile
    |-- Tax Configuration
    |-- Payment Methods
    |-- Loyalty Program
    |-- QR / Self-Ordering
    |-- KDS Stations
    |-- Receipt Template
    |-- Notifications
    |-- API Keys

[ ] Subscription           <-- Plan, billing, usage
```

---

## 3. Analytics — Revenue Analysis

Deep-dive into where money comes from and where it's going.

```
+------------------------------------------------------------+
| Revenue Analysis          [This Month] [Custom Range]       |
+------------------------------------------------------------+
|                                                            |
| REVENUE SUMMARY                                            |
| Gross Revenue:        $4,20,000                            |
| Discounts:            -$18,400  (4.4%)                     |
| Refunds:              -$3,200   (0.8%)                     |
| Net Revenue:          $3,98,400                            |
| Tax Collected:        $19,920                              |
|                                                            |
| REVENUE BY DAY OF WEEK                                     |
| Mon  ======......  $48,000                                 |
| Tue  =====.......  $42,000                                 |
| Wed  ======......  $52,000                                 |
| Thu  =======.....  $58,000                                 |
| Fri  =========...  $72,000                                 |
| Sat  ==========..  $82,000                                 |
| Sun  ========....  $66,000                                 |
|                                                            |
| REVENUE BY HOUR (Heatmap)                                  |
|     10  11  12   1   2   3   4   5   6   7   8   9  10    |
| Mon  .   .  ##  ##   .   .   .   .  ##  ##  ##   #   .    |
| Tue  .   .  ##  ##   .   .   .   .  ##  ##   #   .   .    |
| ...                                                        |
|                                                            |
| Legend: . = Low  # = Medium  ## = Peak                     |
+------------------------------------------------------------+
```

---

## 4. Analytics — Item Performance

Which items make money, which don't.

```
+------------------------------------------------------------+
| Item Performance          [This Month] [Sort: Revenue]     |
+------------------------------------------------------------+
|                                                            |
| ITEM              SOLD   REVENUE   COST   MARGIN  TREND   |
| ---------------------------------------------------------- |
| Butter Chicken    342    $1.2L     $33K   72%     ^+8%    |
| Biryani (Chk)     278    $89K      $28K   68%     ^+12%   |
| Paneer Tikka      256    $72K      $17K   77%     -3%     |
| Naan              890    $27K      $4K    85%     ^+2%    |
| Dal Makhani       198    $44K      $8K    82%     ^+5%    |
| ...                                                        |
|                                                            |
| UNDERPERFORMERS (sold < 10 this month)                     |
| Gulab Jamun        4     $720      $180   75%     v-40%   |
| Fish Tikka         6     $2,400    $1,080 55%     v-25%   |
| Mushroom Soup      3     $450      $120   73%     v-60%   |
|                                                            |
| [Consider disabling these items or adjusting pricing]     |
|                                                            |
| CATEGORY BREAKDOWN                                         |
| Main Course   $2.8L  (66%)  ==================             |
| Starters      $62K   (15%)  =====                          |
| Breads        $38K   (9%)   ===                            |
| Drinks        $28K   (7%)   ==                             |
| Desserts      $14K   (3%)   =                              |
+------------------------------------------------------------+
```

---

## 5. Menu Management

Full CRUD with business intelligence baked in.

```
+------------------------------------------------------------+
| Menu Management       [+ Add Item]  [+ Category]           |
|                       [Bulk Price Update]  [Import CSV]     |
+--------------+-----------------------------------------+---+
| CATEGORIES   |  ITEMS                                      |
|              |                                             |
| All (45)     |  +--------------------------------------+   |
| Starters (8) |  | [ON] Butter Chicken                  |   |
| Main (12)    |  | $350 - Main Course - Non-Veg         |   |
| Rice (5)     |  | Food Cost: $98 (28%)  Margin: 72%    |   |
| Breads (6)   |  | Sold: 342 this month  Rev: $1.2L     |   |
| Drinks (8)   |  | [Edit] [Disable] [Duplicate]          |   |
| Desserts (6) |  +--------------------------------------+   |
|              |                                             |
| ------------ |  +--------------------------------------+   |
|              |  | [ON] Paneer Tikka                    |   |
| Active: 42   |  | $280 - Starters - Veg               |   |
| Disabled: 3  |  | Food Cost: $65 (23%)  Margin: 77%   |   |
|              |  | Sold: 278 this month  Rev: $77.8K    |   |
|  [Reorder]   |  | [Edit] [Disable] [Duplicate]          |   |
|              |  +--------------------------------------+   |
|              |                                             |
|              |  Sort: [Best Selling] [Name] [Price] [Margin]|
+--------------+---------------------------------------------+
```

### Add / Edit Item Form

```
+--------------------------------------------------+
| Add Menu Item                                    |
|                                                  |
| BASIC INFO                                       |
| Name:        [Butter Chicken           ]         |
| Description: [Creamy tomato-based curry ]        |
| Category:    [Main Course dropdown     ]         |
| Price:       [$350                     ]         |
| Image:       [Upload / Crop]                     |
|                                                  |
| DIETARY                                          |
| [x] Non-Vegetarian  [ ] Vegan  [ ] Gluten-Free  |
|                                                  |
| MODIFIERS                                        |
| Sizes:       [Half $200] [Full $350]             |
| Spice:       [Mild] [Medium] [Spicy] [XX]        |
| Add-ons:     [+ Add option]                      |
|                                                  |
| INGREDIENTS (for inventory tracking)             |
| Chicken      500g    $125/kg   = $62.50          |
| Cream        100ml   $200/L    = $20.00          |
| Tomato       200g    $40/kg    = $8.00           |
| Spices       -       -         = $7.50           |
| ------                                           |
| Food Cost:   $98.00  (28% of price)              |
|                                                  |
| TAX                                              |
| GST Rate:    [5% dropdown]                       |
| HSN Code:    [21069099    ]                      |
|                                                  |
| [Cancel]                    [Save Item]          |
+--------------------------------------------------+
```

### Bulk Price Update

Owner can increase/decrease all prices by percentage:

```
+------------------------------------------+
| Bulk Price Update                        |
|                                          |
| Apply to: [All Items] [Category: Main]   |
| Action:   [Increase] / [Decrease]        |
| By:       [10] %                         |
|                                          |
| Preview:                                 |
| Butter Chicken   $350 --> $385           |
| Biryani          $320 --> $352           |
| Paneer Tikka     $280 --> $308           |
| ...                                      |
|                                          |
| [Cancel]          [Apply to 12 items]    |
+------------------------------------------+
```

---

## 6. Inventory Management

```
+------------------------------------------------------------+
| Inventory            [+ Add Item] [Stock Take] [Export]     |
| [All] [Low Stock: 3] [Out of Stock: 1] [Expiring: 2]      |
+------------------------------------------------------------+
|                                                            |
| ITEM           STOCK    MIN   STATUS     COST    VALUE     |
| ---------------------------------------------------------- |
| Chicken        12 kg    5 kg  OK         $250/kg $3,000    |
| Paneer          2 kg    3 kg  LOW        $320/kg $640      |
| Cooking Oil     2 L     5 L   LOW        $180/L  $360      |
| Rice           25 kg   10 kg  OK         $60/kg  $1,500    |
| Tomatoes        0 kg    2 kg  OUT        $40/kg  $0        |
| Cream           3 L     2 L   EXPIRING   $120/L  $360      |
|                                          (2 days left)     |
|                                                            |
| TOTAL INVENTORY VALUE: $42,800                             |
| WASTAGE THIS MONTH: $3,200 (2.1% of usage)                |
|                                                            |
| +- REORDER SUGGESTIONS ----------------------------+       |
| | Paneer:     Order 10 kg from Fresh Dairy ($3,200)|       |
| | Cooking Oil: Order 20 L from Metro ($3,600)      |       |
| | Tomatoes:   Order 5 kg from Sabzi Mandi ($200)   |       |
| |                           [Create PO for all]    |       |
| +--------------------------------------------------+       |
+------------------------------------------------------------+
```

---

## 7. Customer CRM

```
+------------------------------------------------------------+
| Customers (847)       [+ Add Customer] [Export] [Import]    |
| Search by name, phone, email...                             |
| [All] [Regulars] [New This Month] [Inactive]               |
+------------------------------------------------------------+
|                                                            |
| +------------------------------------------------------+  |
| | Rohit Sharma            +91 98765 43210              |  |
| | Regular - 34 orders - $28,400 lifetime - 120 pts     |  |
| | Last visit: 2 days ago - Avg order: $835             |  |
| | Favorites: Butter Chicken, Biryani, Naan             |  |
| | Notes: "Prefers window seat, allergic to nuts"       |  |
| | [View Profile] [Send Offer] [Add Note]               |  |
| +------------------------------------------------------+  |
|                                                            |
| +- CUSTOMER INSIGHTS ---------------------------------+   |
| | New customers this month:     42  (+18%)             |   |
| | Returning customers:          156 (+5%)              |   |
| | Customer retention rate:      72%                    |   |
| | Avg customer lifetime value:  $4,200                 |   |
| +------------------------------------------------------+   |
+------------------------------------------------------------+
```

### Customer Profile Detail

```
+------------------------------------------------------------+
| Rohit Sharma                                               |
| +91 98765 43210 | rohit@email.com                          |
+------------------------------------------------------------+
|                                                            |
| LOYALTY                                                    |
| Points: 120 (=$60 value)   Tier: Gold                     |
| Next tier: Platinum at 200 pts                             |
|                                                            |
| ORDER HISTORY                                              |
| 28 Mar  T5  $1,200  Butter Chicken, Biryani, Naan x3     |
| 22 Mar  TK  $450    Paneer Tikka, Dal, Roti x2           |
| 15 Mar  T2  $890    Biryani x2, Raita, Drinks            |
| ...                                                        |
|                                                            |
| PREFERENCES (auto-detected)                                |
| Prefers: Non-veg, Spicy, Dine-in                          |
| Usual spend: $700-1,200                                    |
| Visit frequency: 2-3x per month                           |
|                                                            |
| NOTES                                                      |
| - Allergic to nuts (added by Rahul, 15 Jan)               |
| - Prefers window seat (added by Priya, 20 Dec)            |
+------------------------------------------------------------+
```

---

## 8. Team Management

```
+------------------------------------------------------------+
| Team (8 members)            [+ Invite Member]               |
+------------------------------------------------------------+
|                                                            |
| NAME         ROLE              STATUS   JOINED   ACTIONS   |
| ---------------------------------------------------------- |
| Rahul K      Captain/Staff     Active   Jan 15   [Edit]    |
| Amit S       Captain/Staff     Active   Feb 01   [Edit]    |
| Priti M      Kitchen Staff     Active   Dec 10   [Edit]    |
| Sunil R      Kitchen Staff     Active   Mar 01   [Edit]    |
| Priya D      Manager           Active   Nov 20   [Edit]    |
| Neha P       Captain/Staff     Active   Mar 25   [Edit]    |
| Ravi K       Captain/Staff     Inactive Mar 28   [Edit]    |
| Meera T      Kitchen Staff     On Leave Mar 29   [Edit]    |
|                                                            |
| PENDING INVITATIONS                                        |
| deepak@email.com   Staff   Sent 2 days ago   [Resend]     |
+------------------------------------------------------------+
```

### Invite Flow

1. Owner enters email + selects role
2. System sends invitation email
3. Invitee registers/logs in → automatically added to business with assigned role
4. Owner can revoke invitation before acceptance

### Role Assignment

| Role | Can Do |
|------|--------|
| Manager | Everything except: edit menu pricing, change settings, manage team |
| Staff/Captain | Take orders, process payments, view tables |
| Kitchen | View KDS only |
| Viewer | Read-only dashboards and reports |

---

## 9. Settings — Business Profile

```
+------------------------------------------------------------+
| Business Settings                                          |
+------------------------------------------------------------+
|                                                            |
| BASIC INFO                                                 |
| Business Name:  [MyRestaurant              ]               |
| Business Type:  [Restaurant dropdown       ]               |
| Description:    [Fine dining Indian cuisine ]              |
| Logo:           [Upload / Change]                          |
|                                                            |
| CONTACT                                                    |
| Phone:          [+91 80 12345678           ]               |
| Email:          [info@myrestaurant.com     ]               |
| Website:        [myrestaurant.com          ]               |
|                                                            |
| ADDRESS                                                    |
| Street:         [123 MG Road               ]               |
| City:           [Bangalore                 ]               |
| State:          [Karnataka                 ]               |
| PIN:            [560001                    ]               |
|                                                            |
| OPERATIONS                                                 |
| Currency:       [INR dropdown              ]               |
| Timezone:       [Asia/Kolkata dropdown     ]               |
| Operating Hours:                                           |
| Mon-Fri:  [10:00 AM] to [11:00 PM]                       |
| Sat-Sun:  [09:00 AM] to [11:30 PM]                       |
|                                                            |
| [Save Changes]                                             |
+------------------------------------------------------------+
```
