# Franchise Owner — UX Specification

**Role:** Franchise Owner
**Primary device:** Desktop
**Session duration:** Standard (7 days)
**Landing page:** Multi-Location Command Center

The franchise owner manages multiple locations. Their primary concern is comparative performance — which location is doing well, which needs attention, and how to standardize operations across all outlets.

---

## 1. Multi-Location Command Center (Landing Page)

```
+--------------------------------------------------------------------+
| FranchiseName                      [This Month]      [Owner]      |
+--------------------------------------------------------------------+
|                                                                    |
|  +------------+ +------------+ +------------+ +------------+      |
|  | $18.6L     | |   4,820    | |  5         | |  $3.72L    |      |
|  | Total Rev  | | Total      | | Locations  | | Avg Rev /  |      |
|  | +14% YoY   | | Orders     | | 5 Active   | | Location   |      |
|  +------------+ +------------+ +------------+ +------------+      |
|                                                                    |
|  +- LOCATION COMPARISON ---------------------------------+        |
|  |                                                        |        |
|  | LOCATION      REVENUE    ORDERS  AVG ORD  TREND       |        |
|  | ------------------------------------------------      |        |
|  | Koramangala   $5.2L      1,340   $388     ^ Best      |        |
|  | Indiranagar   $4.8L      1,180   $407     ^ Growing   |        |
|  | HSR Layout    $3.9L        980   $398     - Stable    |        |
|  | Whitefield    $2.8L        720   $389     v Declining |        |
|  | JP Nagar      $1.9L        600   $317     ^ New (2mo) |        |
|  |                                                        |        |
|  | [View Details]                                        |        |
|  +--------------------------------------------------------+       |
|                                                                    |
|  +- REVENUE TREND ----------+ +- ALERTS -----------------+       |
|  |  $6L| # Koramangala      | |                          |       |
|  |     | # Indiranagar      | | [!] Whitefield revenue   |       |
|  |  $3L| # HSR Layout       | |     down 22% vs last mo  |       |
|  |     | # Whitefield       | | [w] JP Nagar needs 2     |       |
|  |  $0 | # JP Nagar         | |     more staff members   |       |
|  |     Jan Feb Mar Apr      | | [i] Koramangala hit      |       |
|  +---------------------------+ |     monthly target $5L   |       |
|                                +----------------------------+      |
|                                                                    |
|  +- MENU CONSISTENCY ------------------------------------+        |
|  | Items across all locations: 38/45 (84% consistent)    |        |
|  | Price variance: Butter Chicken $320-$380 across locs  |        |
|  | [Sync Menu Across Locations]  [View Differences]      |        |
|  +--------------------------------------------------------+       |
+--------------------------------------------------------------------+
```

---

## 2. Franchise Sidebar Navigation

```
[*] Overview               <-- Multi-location dashboard
[ ] Locations              <-- List all, compare, add new
[ ] Comparative Analytics  <-- Side-by-side metrics
[ ] Menu Standardization   <-- Sync menus, enforce pricing
[ ] Team                   <-- Staff across locations
[ ] Revenue & P&L          <-- Consolidated financials
[ ] Central Inventory      <-- Shared supplier management
[ ] Franchise Settings     <-- Brand, policies, defaults
[ ] Audit Trail            <-- Cross-location activity
```

---

## 3. Location Comparison

Side-by-side metrics for all locations on one screen.

```
+--------------------------------------------------------------------+
| Location Comparison           [This Month] [Custom Range]          |
+--------------------------------------------------------------------+
|                                                                    |
| METRIC         | Kora.  | Indira.| HSR    | Whitef.| JP Nag.|     |
| ---------------+---------+--------+--------+--------+--------|     |
| Revenue        | $5.2L  | $4.8L  | $3.9L  | $2.8L  | $1.9L  |     |
| Orders         | 1,340  | 1,180  | 980    | 720    | 600    |     |
| Avg Order      | $388   | $407   | $398   | $389   | $317   |     |
| Completion %   | 94%    | 91%    | 89%    | 82%    | 93%    |     |
| Avg Prep Time  | 12m    | 14m    | 11m    | 18m    | 10m    |     |
| Staff Count    | 8      | 7      | 6      | 5      | 4      |     |
| Rev/Staff      | $65K   | $69K   | $65K   | $56K   | $48K   |     |
| Top Item       | B.Chk  | Birya  | B.Chk  | P.Tik  | Naan   |     |
| Customer Rtng  | 4.5    | 4.3    | 4.4    | 3.8    | 4.6    |     |
| Discount %     | 3.2%   | 4.1%   | 2.8%   | 6.2%   | 1.5%   |     |
| Wastage %      | 1.8%   | 2.1%   | 1.5%   | 3.4%   | 0.8%   |     |
|                                                                    |
| Color key: Green = Best  Yellow = Average  Red = Needs Attention  |
+--------------------------------------------------------------------+
```

Each cell is color-coded: green (top quartile), yellow (middle), red (bottom/concerning). Tapping a location name drills down to that location's full dashboard (same as Business Owner view).

---

## 4. Menu Standardization

Franchise owner controls which items must be consistent and which can vary per location.

```
+------------------------------------------------------------+
| Menu Standardization                                       |
| [All Items] [Mandatory] [Optional] [Location-Specific]     |
+------------------------------------------------------------+
|                                                            |
| ITEM             | POLICY     | PRICE RANGE | LOCATIONS    |
| -----------------+------------+-------------+------------- |
| Butter Chicken   | Mandatory  | $320-$380   | 5/5          |
| Biryani (Chk)    | Mandatory  | $300-$360   | 5/5          |
| Paneer Tikka     | Mandatory  | $250-$300   | 5/5          |
| Naan             | Mandatory  | $25-$35     | 5/5          |
| Fish Tikka       | Optional   | $350-$450   | 3/5          |
| Local Special    | Per-Loc    | Any         | Varies       |
|                                                            |
| MENU POLICIES                                              |
| [x] All mandatory items must be available at all locations |
| [x] Price deviations beyond range require HQ approval      |
| [ ] New items at any location require HQ approval          |
| [x] Item photos must match brand guidelines                |
|                                                            |
| [Push Menu Update to All Locations]                        |
| [View Per-Location Differences]                            |
+------------------------------------------------------------+
```

### Push Menu Flow

1. Franchise owner edits item (price, description, photo) at HQ level
2. Selects "Push to All" or picks specific locations
3. Each location's menu is updated atomically
4. Location managers get notification of menu change

---

## 5. Consolidated P&L

```
+------------------------------------------------------------+
| Profit & Loss           [This Month] [Export PDF]           |
+------------------------------------------------------------+
|                                                            |
|                  | Total   | Kora. | Indira.| HSR  | ...  |
|                  |         |       |        |      |      |
| REVENUE          |         |       |        |      |      |
| Gross Revenue    | $18.6L  | $5.2L | $4.8L  | $3.9L|      |
| Discounts        | -$0.8L  | -$0.2L| -$0.2L | -$0.1L|     |
| Refunds          | -$0.1L  | -$0.0L| -$0.0L | -$0.0L|     |
| Net Revenue      | $17.7L  | $5.0L | $4.6L  | $3.8L|      |
|                  |         |       |        |      |      |
| COSTS            |         |       |        |      |      |
| Food Cost        | $5.8L   | $1.6L | $1.5L  | $1.2L|      |
| Staff Cost       | $4.2L   | $1.2L | $1.1L  | $0.9L|      |
| Rent             | $2.4L   | $0.6L | $0.5L  | $0.5L|      |
| Utilities        | $0.6L   | $0.1L | $0.1L  | $0.1L|      |
| Other Expenses   | $0.8L   | $0.2L | $0.2L  | $0.2L|      |
| Total Costs      | $13.8L  | $3.7L | $3.4L  | $2.9L|      |
|                  |         |       |        |      |      |
| NET PROFIT       | $3.9L   | $1.3L | $1.2L  | $0.9L|      |
| Margin           | 22%     | 26%   | 26%    | 24%  |      |
+------------------------------------------------------------+
```

---

## 6. Cross-Location Team

```
+------------------------------------------------------------+
| Team Across Locations     [+ Invite Staff]                  |
+------------------------------------------------------------+
|                                                            |
| LOCATION       TOTAL   CAPTAINS  KITCHEN  MANAGERS         |
| ---------------------------------------------------------- |
| Koramangala     8       4         3        1               |
| Indiranagar     7       3         3        1               |
| HSR Layout      6       3         2        1               |
| Whitefield      5       2         2        1               |
| JP Nagar        4       2         1        1               |
| ------                                                     |
| TOTAL          30      14        11        5               |
|                                                            |
| ACTIONS                                                    |
| [Transfer Staff Between Locations]                         |
| [View Staff Performance Comparison]                        |
| [Download Full Roster]                                     |
+------------------------------------------------------------+
```

### Staff Transfer Flow

1. Select staff member from source location
2. Select destination location
3. Choose: Permanent Transfer or Temporary (with end date)
4. Both location managers notified
5. Staff's business membership updated

---

## 7. Key Franchise Features

| Feature | Description |
|---------|-------------|
| **Location drill-down** | Click any location to enter that business's full dashboard as owner |
| **Menu sync** | Push menu changes from HQ to all locations, or allow per-location overrides |
| **Price enforcement** | Set min/max price ranges per item across locations |
| **Consolidated P&L** | Revenue, expenses, margins per location side-by-side |
| **Staff transfer** | Move staff between locations with role preservation |
| **Central procurement** | Shared supplier list, bulk purchase orders across locations |
| **Brand compliance** | Monitor which locations deviate from brand standards |
| **New location setup** | Clone existing location's menu, settings, and floor plan |
