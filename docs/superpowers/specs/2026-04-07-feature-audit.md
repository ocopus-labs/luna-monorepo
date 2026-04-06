# Feature Audit — POS & Billing Platform

Snapshot of what exists vs what's missing for a complete POS system. Taken 2026-04-07.

## Current State

### Already Strong

| Area | Completion | Notes |
|------|------------|-------|
| Orders & POS | ~85% | Full lifecycle, split/merge, KOT, offline support, skip-kitchen |
| Menu Management | ~80% | Categories, modifiers, bulk ops, combos (spec'd) |
| Cash Drawer | ~90% | Open/close, denominations, variance tracking |
| Expenses | ~80% | Categories, approval workflow, CSV export |
| Tables & Reservations | ~75% | Full table + reservation system |
| SaaS Billing | ~75% | Dodo payments, plans, feature gating, usage tracking |
| Inventory | ~70% | Stock tracking, alerts, linked menu items |
| Analytics/Reports | ~65% | Dashboard, trends, top items, hourly breakdown |
| Multi-tenant / Franchise | ~60% | Franchise structure, menu sync, aggregated analytics |
| QR Ordering | ~55% | Table QR scan, order, track |
| Tax (GST) | ~55% | Tax regimes, per-order breakdown, GST export |
| Loyalty | ~50% | Points earn/redeem, leaderboard |
| Customer Management | ~50% | Database, tags, insights, order linking |
| Staff Management | ~40% | Roles, permissions, clock-in/out, shift history |

### What Exists in Detail

**Payments:** Cash, Card, UPI, Net Banking, Wallet. Razorpay integration. Split payments. Refunds. QR for UPI. Payment analytics. CSV export.

**Invoicing:** Invoice number generation. Receipt data stored as JSON. CSV export of orders. No PDF or print.

**Inventory:** Items, SKUs, categories, stock levels, min stock alerts, expiry tracking. Stock transactions (add, remove, waste, adjust). Linked menu items. Transaction history with audit trail. CSV export.

**Customers:** Full database with phone/email/address/notes/tags. Customer insights (frequency, spending). Order history per customer. CSV export.

**Reports:** Real-time dashboard. Sales summary. Payment method breakdown. Top selling items. Peak hours. Revenue trends. Hourly breakdown. Staff performance. Period-based reports. Analytics export.

**Franchise:** Franchise owner role. Multi-location management. Menu template sync. Settings sync. Aggregated analytics. Location comparison. Staff invitations.

**Staff:** Team member invite/add. Role-based access (Manager, Staff, Viewer). Granular permissions. Shift clock-in/out. Shift history. Team stats. CSV export.

**Loyalty:** Points-based system. Earn/redeem. Settings (points per rupee, redemption rate). Manual adjustment with audit. Transaction history. Leaderboard.

**QR Ordering:** QR code per table. Customer scan → browse menu → place order. Order acceptance/rejection workflow. Order tracking with token.

**Tables:** Table CRUD. Capacity, position, shape. Status tracking (available, occupied, reserved, maintenance). Table sessions. Bulk creation.

**Reservations:** Full lifecycle (pending, confirmed, seated, completed, cancelled, no-show). Date/time scheduling. Party size. Special requests. Source tracking. Stats.

**Kitchen Display:** Multiple stations. Station-to-category assignment. Active orders per station. Real-time WebSocket updates.

**Tax:** Tax settings per business. Multiple regimes. Per-order tax breakdown. GST summary export.

**Notifications:** Email infrastructure (mail service, templates system). Notification preferences per user. No SMS or push yet.

**Expenses:** Categories. CRUD with status (pending, approved, rejected, paid). Approval workflow. Summary. Date/category filtering. CSV export. Vendor/payment method tracking.

**Audit:** Comprehensive audit trail for all operations. IP and user agent tracking.

**API Keys:** Per-business API key generation and rotation.

## Key Gaps

### Critical for Launch

1. **PDF invoices / receipts** — No way to print or email bills. Receipt data exists as JSON but no PDF generation, no print layout, no email delivery. This is a blocker for any real-world deployment.

2. **Notifications** — Only email infrastructure exists. No SMS (Twilio/SNS), no push notifications (Firebase), no actual email templates. Order confirmations, payment receipts, low stock alerts — none are sent.

3. **More payment gateways** — Only Razorpay. Need Stripe for international, additional UPI options for India. No Apple Pay / Google Pay.

4. **Customer-facing receipt** — No digital receipt for customers. No way to WhatsApp/email a bill to a customer after payment.

### Important for Operations

5. **Staff scheduling & attendance** — Only basic clock-in/out. No shift scheduling, no roster management, no payroll, no overtime tracking, no leave management.

6. **Delivery management** — Order type supports delivery but no driver management, no tracking, no delivery zones, no distance/cost calculation, no delivery partner integration.

7. **Supplier / purchase orders** — Inventory tracking exists but no supplier database, no purchase orders, no vendor management, no automated reorder.

8. **Waiting list** — Reservations exist but no walk-in queue management, no estimated wait time, no customer notification when table is ready.

### Important for Growth

9. **Accounting integration** — No QuickBooks, Tally, Xero, or Zoho Books export. No chart of accounts. No journal entries. Manual bookkeeping required.

10. **Customer segmentation & marketing** — CRM exists but no customer groups/segments, no email/SMS campaigns, no automated outreach, no birthday/anniversary reminders.

11. **Advanced loyalty** — No tiers (Silver/Gold/Platinum), no point expiry, no referral bonuses, no promotional campaigns, no gamification.

12. **Online ordering website** — QR ordering works for dine-in but no standalone ordering page for takeaway/delivery. No customer mobile app.

### Nice-to-Have

13. **Barcode scanning** — Inventory has SKUs but no barcode scan integration for stock intake or POS checkout.

14. **Predictive analytics** — No sales forecasting, demand prediction, or inventory auto-reorder suggestions.

15. **Multi-language** — No i18n. All UI is English-only.

16. **Custom report builder** — Fixed report templates. No drag-and-drop report creator.

17. **Waiting display** — No customer-facing display showing order status (like fast food restaurants).

18. **E-invoicing compliance** — No e-way bill generation, no IRN (Invoice Reference Number) for India's e-invoicing mandate.

## Priority Recommendation

| Priority | Feature | Impact |
|----------|---------|--------|
| P0 | PDF invoices + print | Can't operate without bills |
| P0 | Notifications (SMS + email templates) | Customer communication |
| P1 | Customer-facing receipt (WhatsApp/email) | Customer experience |
| P1 | Staff scheduling | Operational efficiency |
| P1 | Delivery management | Revenue channel |
| P1 | Supplier / purchase orders | Inventory completeness |
| P2 | Accounting integration | Financial management |
| P2 | Advanced loyalty (tiers) | Customer retention |
| P2 | Online ordering website | Revenue channel |
| P2 | Waiting list | Walk-in management |
| P3 | Barcode scanning | Operational speed |
| P3 | Multi-language | Market expansion |
| P3 | Custom reports | Power users |
