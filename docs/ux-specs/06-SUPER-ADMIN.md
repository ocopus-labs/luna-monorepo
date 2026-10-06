# Super Admin — UX Specification

**Role:** Super Admin (Platform Administrator)
**Primary device:** Desktop
**Session duration:** Standard (7 days)
**Landing page:** Platform Command Center

The super admin manages the entire SaaS platform. They care about platform growth, revenue, system health, and user/business management at scale.

---

## 1. Platform Command Center (Landing Page)

```
+--------------------------------------------------------------------+
| Platform Admin                                     [Admin: Rohit]  |
+--------------------------------------------------------------------+
|                                                                    |
|  +-----------+ +-----------+ +-----------+ +-----------+          |
|  | $42.8L    | |   2,847   | |   156     | |  98.2%    |          |
|  | Platform  | | Total     | | Active    | | Uptime    |          |
|  | MRR       | | Users     | | Biz       | | (30 days) |          |
|  | +22% MoM  | | +180 new  | | +12 new   | |           |          |
|  +-----------+ +-----------+ +-----------+ +-----------+          |
|                                                                    |
|  +- SYSTEM HEALTH -----------------------------------------+      |
|  | Database: [OK] 2ms   API: [OK] 45ms  Webhooks: [OK] 98%|      |
|  | Memory: 62%       Failed Jobs: 0     Queue: 3 pending   |      |
|  +----------------------------------------------------------+     |
|                                                                    |
|  +- REVENUE BY PLAN --------+ +- RECENT SIGNUPS -----------+     |
|  | Enterprise $18.2L (42%)  | | CloudKitchen  2h ago  Pro  |     |
|  | Pro        $15.4L (36%)  | | BiryaniHouse  5h ago  Free |     |
|  | Starter    $6.2L  (15%)  | | CafeBlue      1d ago  Pro  |     |
|  | Free       $3.0L  (7%)   | | TacoBell      1d ago  Ent  |     |
|  +---------------------------+ +-----------------------------+     |
|                                                                    |
|  +- CHURN & CONVERSION ------------------------------------+      |
|  | Trial -> Paid conversion: 34%   Churn rate: 4.2%/mo     |      |
|  | Avg time to first order: 2.3 days                        |      |
|  | Businesses at risk (no orders 7d): 8                     |      |
|  +----------------------------------------------------------+     |
+--------------------------------------------------------------------+
```

---

## 2. Super Admin Sidebar Navigation

```
PLATFORM
  [*] Overview            <-- Landing dashboard
  [ ] Businesses          <-- All businesses, status, drill-down
  [ ] Users               <-- All users, roles, sessions
  [ ] Analytics           <-- Platform growth, trends
  [ ] Subscriptions       <-- Active subs, churn, trials
  [ ] Plans               <-- CRUD subscription plans

SYSTEM
  [ ] Audit Logs          <-- Complete activity trail
  [ ] Webhooks            <-- Event monitoring, retry
  [ ] Monitoring          <-- Real-time health, errors
  [ ] Settings            <-- Platform config, maintenance

BACK
  [ ] Dashboard           <-- Return to user dashboard
```

---

## 3. User Management — Deep View

### User List

```
+------------------------------------------------------------+
| Users (2,847)           [+ Invite] [Export CSV]             |
| Search: [name, email, phone...                    ]        |
| Filter: [All] [Active] [Banned] [Unverified]               |
| Role:   [All] [Super Admin] [Franchise] [Owner] [Staff]    |
+------------------------------------------------------------+
|                                                            |
| [ ] NAME           EMAIL              ROLE     STATUS  ... |
| ---------------------------------------------------------- |
| [ ] Rohit K        rohit@...          Admin    Active      |
| [ ] Priya M        priya@...          Owner    Active      |
| [ ] Amit S         amit@...           Staff    Active      |
| [ ] Sunil R        sunil@...          Staff    Banned      |
|                                                            |
| Selected: 0  [Ban] [Unban] [Export Selected]               |
| Page 1 of 57  [< Prev] [Next >]                           |
+------------------------------------------------------------+
```

### User Detail Page (Deep Management)

When admin clicks on a user, they see a comprehensive profile with full management capabilities:

**Header:**
- User avatar, name, email, role badge, status badge (active/banned/unverified)
- Action buttons: Impersonate, Ban/Unban, Delete

**Quick Stats (4 cards):**
- Business memberships count
- Owned businesses count
- Total orders placed
- Active sessions count

**Tabbed Interface:**

| Tab | Content |
|-----|---------|
| **Admin Actions** | Change role dropdown, force verify email button, disable 2FA button, ban reason display |
| **Sessions** | List all active sessions (IP, device, time), revoke individual or all |
| **Businesses** | All business memberships with role and status, links to business detail |
| **Subscriptions** | All subscriptions with plan, status, period end date |

**Available Actions:**

| Action | Description |
|--------|-------------|
| Change Role | Dropdown: User, Franchise Owner, Super Admin |
| Force Verify Email | Mark email as verified without user confirmation |
| Disable 2FA | Remove 2FA for locked-out users |
| Ban / Unban | With optional reason, logged to audit |
| Impersonate | Login as user for debugging, with confirmation |
| View Sessions | See all active sessions with IP/UA/time |
| Revoke Session | Kill individual session |
| Revoke All Sessions | Force logout everywhere |
| Delete User | Permanent deletion with guards (no super admins, no business owners) |

---

## 4. Business Management — Deep View

### Business List

```
+------------------------------------------------------------+
| Businesses (156)        [Export CSV]                        |
| Search: [name, slug...                            ]        |
| Filter: [All] [Active] [Suspended] [Inactive]              |
| Type:   [All] [Restaurant] [Cafe] [Bar] [Retail]          |
+------------------------------------------------------------+
|                                                            |
| [ ] NAME           TYPE        OWNER      STATUS  ORDERS  |
| ---------------------------------------------------------- |
| [ ] MyRestaurant   Restaurant  Rohit K    Active  1,247   |
| [ ] CafeBlue       Cafe        Priya M    Active    342   |
| [ ] TacoBell       Restaurant  John D     Susp.     890   |
|                                                            |
| Selected: 0  [Suspend] [Activate] [Export]                 |
| Page 1 of 7  [< Prev] [Next >]                            |
+------------------------------------------------------------+
```

### Business Detail Page (Deep Management)

**Header:**
- Business logo/icon, name, slug, type badge, status badge
- Action buttons: Transfer Ownership, Suspend/Activate

**Quick Stats (6 cards):**
- Total orders, Revenue, Payments, Team size, Menu items, Inventory items

**Tabbed Interface:**

| Tab | Content |
|-----|---------|
| **Team** | All members with role, email, link to user detail |
| **Orders** | Full paginated order history (not just last 10), with status and payment filters |
| **Payments** | Full paginated payment history with method, amount, status |
| **Audit Log** | Per-business audit trail with user, action, timestamp |

**Available Actions:**

| Action | Description |
|--------|-------------|
| Suspend / Activate | Change business status, logged to audit |
| Transfer Ownership | Enter new owner user ID, previous owner downgraded to manager |

---

## 5. Plan Management

Full CRUD for subscription plans with feature configuration.

```
+------------------------------------------------------------+
| Subscription Plans        [+ Create Plan]                   |
+------------------------------------------------------------+
|                                                            |
| NAME          MONTHLY  YEARLY   SUBS   STATUS  ACTIONS     |
| ---------------------------------------------------------- |
| Free          $0       -         89    Active  [Edit]       |
| Starter       $999     $9,999    42    Active  [Edit]       |
| Pro           $1,999   $19,999   18    Active  [Edit]       |
| Enterprise    $4,999   $49,999    7    Active  [Edit]       |
| Legacy Basic  $499     -          3    Archived[Restore]   |
+------------------------------------------------------------+
```

### Create/Edit Plan Form

| Field | Description |
|-------|-------------|
| Name, Slug, Display Name | Identifiers |
| Monthly Price, Yearly Price | Pricing (yearly optional) |
| Max Locations | Per plan, -1 for unlimited |
| Max Team Members | Per business, -1 for unlimited |
| Max Orders/Month | Per business, -1 for unlimited |
| Features: Kitchen Display | Toggle |
| Features: Analytics | Toggle |
| Features: Inventory | Toggle |
| Features: Expenses | Toggle |
| Features: API Access | Toggle |
| Features: White Label | Toggle |
| Public | Whether shown on pricing page |
| Sort Order | Display order on pricing page |

---

## 6. Monitoring — Live Dashboard

Auto-refreshes every 10 seconds. Pause/resume control.

```
+------------------------------------------------------------+
| Monitoring        [Live] [Paused]  [Refresh]               |
+------------------------------------------------------------+
|                                                            |
| +----------+ +----------+ +----------+ +----------+       |
| | Orders   | | Payments | | Active   | | New Users|       |
| | Today    | | Today    | | Biz      | | Today    |       |
| | 342      | | $1.8L    | | 89       | | 12       |       |
| +----------+ +----------+ +----------+ +----------+       |
|                                                            |
| ORDERS PER HOUR (bar chart, last 24h)                      |
| REVENUE PER HOUR (bar chart, last 24h)                     |
|                                                            |
| WEBHOOK HEALTH                                             |
| Processed: 98%  ========================..                 |
| Failed:     1%  =.............................             |
| Pending:    1%  =.............................             |
|                                                            |
| RECENT ERRORS (last 5)                                     |
| Webhook failed: subscription.active  2m ago                |
| Webhook failed: payment.succeeded    15m ago               |
|                                                            |
| ACTIVITY STREAM (last 20 actions)                          |
| Rohit changed plan pricing           5m ago                |
| New business "ChaiPoint" registered  12m ago               |
| User amit@... banned by admin        1h ago                |
+------------------------------------------------------------+
```

---

## 7. Platform Settings

Key-value configuration for platform-wide settings.

| Setting | Type | Description |
|---------|------|-------------|
| Platform Name | Text | Display name for the platform |
| Support Email | Email | Shown in UI and emails |
| Maintenance Mode | Toggle | When on, only admins can access |
| Registration Enabled | Toggle | Allow new user signups |
| Email Verification Required | Toggle | Require email verification |
| Default Plan Slug | Text | Plan assigned to new users |
| Max Free Businesses | Number | Per user on free plan |

All setting changes are audit-logged with admin ID and timestamp.
