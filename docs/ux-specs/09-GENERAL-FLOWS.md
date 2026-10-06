# General Flows — UX Specification

End-to-end user journeys that span multiple roles and screens.

---

## Flow 1: Onboarding (Signup to First Order)

The goal: a new restaurant owner goes from zero to processing their first real order in under 30 minutes.

### Step-by-Step

```
1. LANDING PAGE
   User visits platform → sees pricing, features
   ↓
2. REGISTER
   Email + password (or Google OAuth)
   → Email verification sent
   ↓
3. VERIFY EMAIL
   Click link in email → email confirmed
   → Redirected to dashboard
   ↓
4. CREATE BUSINESS
   Dashboard shows: "No businesses yet. Create your first!"
   [Create Business] button
   ↓
5. SETUP WIZARD (5 steps, progress bar at top)

   Step 1: ESSENTIALS
   - Business name, type (restaurant/cafe/bar/retail)
   - Slug auto-generated from name
   - Logo upload (optional, can skip)
   [Next →]

   Step 2: DETAILS
   - Address, phone, email
   - Operating hours (quick presets: "Standard 10am-11pm")
   - Currency, timezone (auto-detected)
   [Next →]

   Step 3: YOUR MENU
   - Option A: "Start with a template" (Indian, Italian, Cafe, etc.)
   - Option B: "Import from CSV"
   - Option C: "I'll add items manually later"
   → If template: pre-populates 15-20 items with categories
   [Next →]

   Step 4: TABLES (skip for takeaway-only)
   - "How many tables?" slider: [4] [8] [12] [16] [20] [Custom]
   → Auto-generates table layout grid
   - "I don't have dine-in" → skip
   [Next →]

   Step 5: PAYMENT & TAX
   - Accept Cash? [Yes/No]
   - Accept UPI? [Yes/No] → Enter UPI ID
   - Accept Card? [Yes/No]
   - Tax regime: [GST India] [VAT] [No Tax]
   - GST rates: auto-configured for food (5%)
   [Finish Setup →]
   ↓
6. FIRST ORDER PROMPT
   "Your restaurant is ready! Try creating your first order."
   [Open POS →]
   ↓
7. GUIDED FIRST ORDER
   POS opens with a subtle overlay:
   "Tap a table to start a dine-in order"
   → User taps table
   "Add items from your menu"
   → User adds 2-3 items
   "Send to kitchen"
   → User taps Send KOT
   "Your first order is live!"
   ↓
8. DONE
   Confetti animation. Dashboard shows first order.
   "Invite your team to help manage orders" [Invite Staff]
```

### Timing Targets

| Step | Target Time |
|------|-------------|
| Register + verify | 2 minutes |
| Setup wizard | 10 minutes (with template) / 20 minutes (manual menu) |
| First order | 3 minutes |
| **Total** | **15-25 minutes** |

### Drop-Off Prevention

- Each wizard step saves progress (resume if browser closes)
- "Skip for now" on non-essential steps (logo, tables, tax details)
- Template menus reduce menu setup from 30 min to 2 min
- Show "X of 5 steps complete" progress at all times

---

## Flow 2: Customer Self-Ordering (QR Code)

Customer scans QR at table → browses menu on their phone → places order → kitchen prepares → served.

### Step-by-Step

```
1. QR SCAN
   Customer scans QR code on table tent/sticker
   → Opens: /order/[restaurant-slug]/[table-number]
   → No login required
   ↓
2. RESTAURANT LANDING
   +--------------------------------------------+
   | [Logo] Restaurant Name                     |
   | Table 5                                    |
   |                                            |
   | Welcome! Browse our menu and order         |
   | directly from your table.                  |
   |                                            |
   | [Browse Menu →]                            |
   +--------------------------------------------+
   ↓
3. MENU BROWSING (Mobile-optimized)
   +--------------------------------------------+
   | [Search...]                                |
   | [Popular] [Starters] [Main] [Drinks] ...  |
   +--------------------------------------------+
   | +------------------+ +------------------+  |
   | | [photo]          | | [photo]          |  |
   | | Butter Chicken   | | Paneer Tikka     |  |
   | | Creamy tomato... | | Grilled cottage..|  |
   | | $350    [ADD]    | | $280    [ADD]    |  |
   | +------------------+ +------------------+  |
   |                                            |
   | +--- CART (2 items) --- $630 ---[VIEW]--+ |
   +--------------------------------------------+
   ↓
4. CART REVIEW
   +--------------------------------------------+
   | Your Order - Table 5                       |
   |                                            |
   | 1x Butter Chicken          $350            |
   |    [- 1 +]  [Remove]                      |
   | 1x Paneer Tikka            $280            |
   |    [- 1 +]  [Remove]                      |
   |                                            |
   | Special requests:                          |
   | [Less spicy, no onion...............]      |
   |                                            |
   | Subtotal          $630                     |
   | Tax (5%)          $31.50                   |
   | Total             $661.50                  |
   |                                            |
   | [PLACE ORDER]                              |
   +--------------------------------------------+
   ↓
5. ORDER CONFIRMATION
   +--------------------------------------------+
   | Order Placed!                              |
   |                                            |
   | Order #ORD-K4F2-X8M1                      |
   | Table 5 | 2 items | $661.50              |
   |                                            |
   | Estimated time: ~15 minutes               |
   |                                            |
   | [Track Your Order]                         |
   | [Order More Items]                         |
   +--------------------------------------------+

   → Staff/Manager receives notification: "New QR order for Table 5"
   → Manager accepts → KOT sent to kitchen
   ↓
6. ORDER TRACKING
   +--------------------------------------------+
   | Order #ORD-K4F2-X8M1                      |
   |                                            |
   |  [*] Order Received        2:30 PM        |
   |  [*] Accepted by Staff     2:31 PM        |
   |  [*] Being Prepared        2:32 PM        |
   |  [ ] Ready to Serve                       |
   |  [ ] Served                               |
   |                                            |
   | Estimated: ~12 more minutes               |
   |                                            |
   | [Order More Items]  [Call Waiter]         |
   +--------------------------------------------+

   → Real-time updates via WebSocket
   → Customer can add more items to the same table
   ↓
7. PAYMENT
   Two options:
   a) Pay at table via UPI: Customer taps "Pay Now" → UPI QR shown → scans → paid
   b) Pay at counter: Customer goes to counter, staff settles bill normally

8. DONE
   "Thank you for dining with us! Rate your experience: [1-5 stars]"
```

### Key UX Decisions

| Decision | Choice | Reason |
|----------|--------|--------|
| Login required? | No | Friction kills conversion. Anonymous ordering. |
| Add customer info? | Optional (name/phone for loyalty) | Don't block ordering |
| Payment mandatory? | No | Many restaurants prefer counter payment |
| Multiple orders per table? | Yes | Customer can add items throughout the meal |
| Manager approval needed? | Yes (configurable) | Prevents fake/spam orders |

---

## Flow 3: Order Lifecycle

Complete lifecycle from creation to completion with all possible states and branches.

```
                    +------------------+
                    |   ORDER CREATED  |
                    |   status: active |
                    +--------+---------+
                             |
              +--------------+--------------+
              |                             |
        [Send KOT]                   [Cancel Order]
              |                             |
              v                             v
     +-----------------+          +------------------+
     | KOT SENT TO     |          |    CANCELLED     |
     | KITCHEN         |          | (terminal state) |
     | status: active  |          +------------------+
     +---------+-------+          Reasons:
               |                  - Customer left
        [Kitchen starts]          - Customer changed mind
               |                  - Out of stock
               v                  - Wrong order
     +-----------------+
     |   PREPARING     |     [Add more items]
     |                 | <-- Staff can add items,
     +---------+-------+     creating new KOT batches
               |
        [All items done]
               |
               v
     +-----------------+
     |     READY       |
     | Kitchen marks   |
     | ALL READY       |
     +---------+-------+
               |
        [Staff serves]
               |
               v
     +-----------------+
     |    SERVING      |
     | Food delivered  |
     | to table        |
     +---------+-------+
               |
        [Settle bill]
               |
               v
     +-----------------+
     |   COMPLETED     |
     | Payment done    |
     | (terminal state)|
     +-----------------+
               |
        [Post-completion]
               |
        +------+-------+
        |              |
   [Inventory     [Loyalty pts
    deducted]      awarded]
```

### Order States

| State | Who Moves It | Next States | UI Color |
|-------|-------------|-------------|----------|
| active | Auto (on creation) | preparing, cancelled | Blue |
| preparing | Kitchen (tap START) | ready, cancelled | Yellow |
| ready | Kitchen (ALL READY) | serving, cancelled | Green |
| serving | Staff (marks served) | completed, cancelled | Purple |
| completed | Staff (settles bill) | (terminal) | Grey |
| cancelled | Staff/Manager | (terminal) | Red |

### Payment States (Independent)

| State | Meaning |
|-------|---------|
| pending | No payment received yet |
| partial | Some payment received, balance remaining |
| paid | Full payment received |
| refunded | Payment reversed (partial or full) |

### KOT Batches

An order can have multiple KOT batches:
- KOT #1: Starters (sent at 2:30 PM)
- KOT #2: Main course (sent at 2:50 PM)
- KOT #3: Desserts (sent at 3:15 PM)

Each KOT is independently tracked in the kitchen. The order status reflects the overall state (worst-case of all KOTs).

---

## Flow 4: Subscription Lifecycle

From free trial to paid customer to renewal/churn.

```
1. SIGNUP
   New user registers → auto-assigned to Free plan
   Free plan limits: 1 business, 2 team members, 100 orders/month
   ↓
2. HIT LIMIT
   User hits order limit or wants premium features
   → Banner: "You've used 95 of 100 orders. Upgrade for unlimited."
   → Or: "Kitchen Display requires Pro plan. [Upgrade]"
   ↓
3. PRICING PAGE
   Shows plans: Starter ($999/mo), Pro ($1,999/mo), Enterprise ($4,999/mo)
   Each with feature comparison, yearly discount (2 months free)
   [Choose Plan] button
   ↓
4. CHECKOUT
   Handled by Dodo Payments:
   - User selects plan + billing cycle (monthly/yearly)
   - Enters payment details
   - Completes payment
   ↓
5. ACTIVATION
   Webhook: subscription.active received
   → Subscription record created/updated
   → Feature limits unlocked immediately
   → Owner sees: "Welcome to Pro! Here's what's new: [list]"
   ↓
6. ACTIVE SUBSCRIPTION
   Monthly cycle:
   - Auto-renewal via Dodo
   - Webhook: payment.succeeded → period extended
   - Usage tracked: orders/month, team members, businesses
   ↓
7. APPROACHING LIMIT
   If user is at 90%+ of any limit:
   → Dashboard warning: "You've used 90 of 100 orders this period"
   → Email notification at 80% and 95%
   ↓
8a. RENEWAL SUCCESS
    Dodo charges card → payment.succeeded webhook
    → Period extended, counters reset
    → No user action needed

8b. PAYMENT FAILURE
    Card declined → subscription.past_due webhook
    → Email: "Payment failed. Update card to avoid service interruption."
    → Grace period: 7 days
    → If still unpaid: subscription.cancelled → downgrade to Free

8c. VOLUNTARY CANCELLATION
    Owner goes to Subscription settings → [Cancel Plan]
    → Confirmation: "Your plan stays active until [period end date]"
    → After period end: features locked, downgraded to Free
    → Win-back email: "We miss you! Come back with 20% off"

8d. UPGRADE/DOWNGRADE
    Owner goes to Subscription settings → [Change Plan]
    → Immediate upgrade (prorated charge)
    → Downgrade effective at period end
```

### Feature Gating UX

When a free user tries to access a paid feature:

```
+--------------------------------------------+
|                                            |
|  [Lock icon]                               |
|                                            |
|  Kitchen Display is a Pro feature          |
|                                            |
|  Real-time order tracking for your         |
|  kitchen staff. Reduce wait times          |
|  by 40%.                                   |
|                                            |
|  [Upgrade to Pro - $1,999/mo]              |
|  [Learn More]                              |
|                                            |
+--------------------------------------------+
```

Not a hard block — show what the feature looks like (blurred preview) with an upgrade overlay.

---

## Flow 5: Authentication & Session Management

### Login Flow

```
1. EMAIL + PASSWORD
   /login page
   → Enter email + password
   → If 2FA enabled: prompt for TOTP code
   → Success: redirect to last page (or dashboard)
   → Failure: "Invalid email or password" (no hint which is wrong)

2. GOOGLE OAUTH
   [Sign in with Google] button
   → Google consent screen
   → Account linked/created automatically
   → Redirect to dashboard

3. FORGOT PASSWORD
   /forgot-password → Enter email
   → "If this email exists, we've sent a reset link"
   → Email with reset link (expires in 1 hour)
   → /reset-password?token=xxx → New password form
   → Success: redirect to login
```

### Session Rules

| Rule | Value |
|------|-------|
| Session duration | 7 days |
| Session refresh | On every request (sliding window) |
| Max concurrent sessions | Unlimited (can revoke individually) |
| Staff session | 12 hours (shift-oriented) |
| Remember me | Cookie persists across browser close |
| Session storage | Server-side (database) |
| Cookie settings | HttpOnly, Secure (prod), SameSite=Lax |

### 2FA Flow

```
1. ENABLE 2FA
   Settings → Security → Enable 2FA
   → Show QR code for authenticator app
   → User scans QR, enters 6-digit code to verify
   → Backup codes generated (8 codes, show once)
   → 2FA active

2. LOGIN WITH 2FA
   Enter email + password → Success
   → "Enter your 2FA code" screen
   → 6-digit TOTP code from authenticator app
   → Or: "Use backup code" link
   → Success: logged in

3. ADMIN DISABLE 2FA
   If user locked out:
   → Super Admin opens user detail → "Disable 2FA"
   → User can login without 2FA
   → User should re-enable 2FA after
```
