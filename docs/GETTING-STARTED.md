# Getting Started with RestaurantPro

A complete guide for restaurant owners, managers, and staff to create an account, set up a business, and start taking orders.

---

## Table of Contents

1. [Creating Your Account](#1-creating-your-account)
2. [Verifying Your Email](#2-verifying-your-email)
3. [Setting Up Two-Factor Authentication](#3-setting-up-two-factor-authentication-recommended)
4. [Creating Your First Business](#4-creating-your-first-business)
5. [Business Setup Wizard](#5-business-setup-wizard)
6. [Configuring Payment Gateways](#6-configuring-payment-gateways)
7. [Activating Online Ordering](#7-activating-online-ordering)
8. [Setting Up Your Menu](#8-setting-up-your-menu)
9. [Adding Your Team](#9-adding-your-team)
10. [Configuring Tables](#10-configuring-tables)
11. [Setting Up Inventory](#11-setting-up-inventory)
12. [Taking Your First Order](#12-taking-your-first-order)
13. [Sharing Your Store](#13-sharing-your-store)
14. [Next Steps](#14-next-steps)
15. [Troubleshooting](#troubleshooting)

---

## 1. Creating Your Account

1. Visit your RestaurantPro instance (e.g. `https://app.yourdomain.com`) or `http://localhost:5173` in development.
2. Click **Sign Up** on the landing page, or navigate directly to `/register`.
3. Fill in the registration form:
   - **Full Name** — your display name
   - **Email** — used for login, notifications, and receipts
   - **Password** — must be at least 12 characters; the strength meter will guide you toward a strong password
4. Click **Create Account**.

Alternatively, you can sign up with **Google OAuth** by clicking **Continue with Google**.

> **Tip:** Use a real email address you can access — you'll need to verify it before continuing.

---

## 2. Verifying Your Email

After signup, RestaurantPro sends a **6-digit verification code** to your email inbox.

1. Check your inbox for an email from `RestaurantPro <noreply@yourdomain.com>`
2. Copy the 6-digit code
3. Paste it into the verification page (`/verify-email`)
4. Click **Verify**

If you don't see the email within 2 minutes:
- Check your spam/junk folder
- Click **Resend Code** on the verification page
- If still not received, contact support

---

## 3. Setting Up Two-Factor Authentication (Recommended)

For security, we recommend enabling **Two-Factor Authentication (2FA)** immediately after signup.

1. Go to **Dashboard → Security**
2. Click **Enable Two-Factor Authentication**
3. Scan the QR code with an authenticator app (Google Authenticator, Authy, 1Password, etc.)
4. Enter the 6-digit code from your app to confirm
5. **Save your backup codes** in a safe place — you'll need them if you lose your authenticator

> **Important:** 2FA is required for all users who manage payment credentials or access financial reports.

---

## 4. Creating Your First Business

After verifying your email, you'll land on the dashboard. If you don't have any businesses yet, you'll be prompted to create one.

1. Click **Create Business** (or go to **Dashboard → Businesses → New Business**)
2. Enter basic business information:
   - **Business Name** — displayed to customers and on receipts
   - **Slug** — a short URL-friendly identifier (e.g. `bobs-burgers`). This becomes part of your online ordering URL: `/order-online/bobs-burgers`
   - **Business Type** — choose from: Restaurant, Salon, Gym, Cafe, Hotel, Clinic, Spa, or Retail. This affects terminology throughout the app (e.g. "orders" vs "appointments").
3. Click **Next** to continue to the setup wizard.

---

## 5. Business Setup Wizard

The setup wizard walks you through the essential configuration in 5 steps. You can skip steps and return later.

### Step 1: Business Essentials

- **Logo** — upload a square image (recommended 512×512 px). Appears on receipts, online ordering page, and throughout the UI.
- **Address** — street, city, state, zip, country
- **Contact** — phone number and public email
- **Description** — a short blurb about your business (shown on the online ordering page)
- **Tax ID / GSTIN** — for invoice compliance (India: GST Identification Number)

### Step 2: First Store

For multi-location businesses, configure your first location. Skip this step if you only have one store.

- **Store Name** (e.g. "Downtown Branch")
- **Operating Hours** per day of the week
- **Time Zone**
- **Currency** (e.g. USD, INR, EUR)

### Step 3: Menu Setup

You can either:
- **Import from CSV** — download the template, fill it in, and upload
- **Start from scratch** — add categories and items manually in the next step

Skip this step for now if you want to explore the menu editor first.

### Step 4: Payment & Tax

- **Tax Regime** — GST (India), VAT (EU), Sales Tax (US), HST (Canada), or custom
- **Tax Rates** — default rates for your region; item-level overrides are possible later
- **Accepted Payment Methods** — cash, card, UPI, online, etc.

> Payment gateway credentials (Stripe, Razorpay) are configured in a separate step — see [Configuring Payment Gateways](#6-configuring-payment-gateways) below.

### Step 5: Tables (Restaurants Only)

- **Number of Tables**
- Choose to skip for now and configure via the floor plan editor later

### Step 6: Review & Launch

Review your setup and click **Launch Business**. You'll be redirected to the business dashboard.

---

## 6. Configuring Payment Gateways

To accept online and in-store card payments, you need to configure at least one payment gateway. Each business uses its own credentials — secrets are encrypted at rest with AES-256-GCM.

### Which Gateway Should You Use?

| If you serve... | Recommended Gateway |
|---|---|
| Indian customers (UPI, domestic cards) | **Razorpay** — lowest fees, supports UPI, wallets, net banking |
| International customers (Visa, Mastercard, Apple Pay) | **Stripe** — global reach, 135+ currencies, Apple Pay & Google Pay |
| Both | **Enable both** — customers choose at checkout |

### Steps to Configure

1. Navigate to **Settings → Payments → Credentials**
2. Click on the provider card you want to configure (Stripe, Razorpay, or Dodo)
3. Toggle **Enable**
4. Choose **Mode**: `Test` for testing with test cards, or `Live` for real payments

#### For Stripe:

1. Go to your [Stripe Dashboard → API Keys](https://dashboard.stripe.com/apikeys)
2. Copy your **Publishable Key** (`pk_test_...` or `pk_live_...`) and paste into the form
3. Copy your **Secret Key** (`sk_test_...` or `sk_live_...`) and paste into the form
4. Go to [Stripe Dashboard → Webhooks](https://dashboard.stripe.com/webhooks)
5. Click **Add endpoint**
6. Paste the **Webhook URL** shown in RestaurantPro (e.g. `https://api.yourdomain.com/webhook/stripe/<your-business-id>`)
7. Select events: `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`
8. Copy the **Webhook Signing Secret** (`whsec_...`) and paste into RestaurantPro
9. Click **Save** in RestaurantPro
10. Click **Test Connection** — you should see a green checkmark

#### For Razorpay:

1. Go to your [Razorpay Dashboard → API Keys](https://dashboard.razorpay.com/app/keys)
2. Click **Generate Test Key** (or Live Key for production)
3. Copy the **Key ID** (`rzp_test_...` or `rzp_live_...`) and paste into RestaurantPro
4. Copy the **Key Secret** and paste into RestaurantPro
5. Go to [Razorpay Dashboard → Webhooks](https://dashboard.razorpay.com/app/webhooks)
6. Click **Add New Webhook**
7. Paste the **Webhook URL** from RestaurantPro
8. Select events: `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`
9. Set a webhook secret and paste the same secret into RestaurantPro
10. Click **Save**
11. Click **Test Connection**

### Security Notes

- Secret keys are **encrypted at rest** using AES-256-GCM
- After saving, secrets are never shown in the UI again (you'll see `••••4242` — just the last 4 characters)
- Only **Restaurant Owner** and **Franchise Owner** roles can modify credentials (Managers can view and test but not edit)
- Every credential change is logged in the audit trail

---

## 7. Activating Online Ordering

Once you have at least one payment gateway configured, you can activate online ordering.

1. Navigate to **Settings → Online Ordering**
2. Toggle **Enable Online Ordering** at the top
3. Configure order types:
   - **Accept Takeaway** — customers pick up at your location
   - **Accept Delivery** — requires delivery zones to be configured (see step below)
4. Set **Minimum Order Amount** (e.g. `₹200` or `$10`)
5. Set **Estimated Prep Time** in minutes
6. Select **Accepted Payment Methods**:
   - Cash (pay at pickup/delivery)
   - Online Payment (uses your configured gateways)
   - Card (manual recording)
7. Click **Save**

### Delivery Setup (Optional)

If you accept delivery, set up drivers and zones:

1. Navigate to **Delivery → Drivers**
2. Click **Add Driver** — enter name, phone, vehicle type
3. Navigate to **Delivery → Zones**
4. Click **Add Zone** — define area with polygon coordinates, set delivery fee, min order, estimated time

### Getting Your Shareable Link

Once online ordering is enabled, scroll to the bottom of the settings page:

- **Shareable URL** — copy the URL (e.g. `https://app.yourdomain.com/order-online/bobs-burgers`)
- **QR Code** — download the PNG and print it for:
  - Table tents
  - Takeaway counter
  - Window stickers
  - Business cards
  - Social media posts

> **Tip:** Share your online ordering link on your Google Business listing, Instagram bio, and WhatsApp status to drive traffic.

---

## 8. Setting Up Your Menu

1. Navigate to **Menu → Categories**
2. Click **Add Category** — create categories like "Starters", "Main Course", "Desserts", "Beverages"
3. Optional: reorder categories by dragging them
4. Navigate to **Menu → Items**
5. Click **Add Item**:
   - **Name** — e.g. "Margherita Pizza"
   - **Category** — pick from your categories
   - **Description** — shown to customers
   - **Price** — base price (before tax)
   - **Image** — optional, upload a photo
   - **Tax Code** — leave default or override per item
   - **Availability** — toggle off to temporarily hide an item
   - **Barcode** — optional, for scan-to-add at POS
   - **Dietary Tags** — Veg/Non-Veg, Vegan, Gluten-Free, Spicy, etc.
6. Optional: Add **Modifiers** (sizes, spice levels, add-ons) via **Menu → Modifiers**

### Combos

Navigate to **Menu → Groups** to create combo meals:
- Bundle multiple items at a discounted price
- Example: "Burger + Fries + Drink combo"

### Bulk Operations

- **Import**: CSV upload for bulk menu creation
- **Export**: Download your menu as CSV for offline editing

---

## 9. Adding Your Team

1. Navigate to **Team** from the main menu
2. Click **Invite Team Member**
3. Enter:
   - **Email** — they'll receive an invitation email
   - **Name**
   - **Role** — choose from:
     - **Restaurant Owner** — full access, can manage credentials and billing
     - **Manager** — manage orders, staff, inventory, view reports
     - **Staff** — take orders, process payments, no settings access
     - **Accountant** — reports, expenses, payments and refunds
4. Click **Send Invitation**

The invitee receives an email with a signup link. After they create an account, they'll automatically be added to your business with the assigned role.

### Granular Permissions

Beyond roles, you can grant/revoke specific permissions:
- Navigate to **Team → [Member] → Permissions**
- Toggle individual permissions (e.g. "Can issue refunds", "Can delete orders")

### Clock In/Out

Staff members can clock in and out from the dashboard:
- **Clock In** — start a shift
- **Clock Out** — end a shift
- Shift history shown in **Team → Shifts**

### Scheduling

For businesses with multiple staff members, use the weekly scheduler:
1. Navigate to **Team → Schedule**
2. Create **Shift Templates** (e.g. "Morning 9-5", "Evening 4-12")
3. Drag templates onto staff members and days to assign shifts
4. Approve/reject leave requests

---

## 10. Configuring Tables

If you run a dine-in restaurant, configure your floor plan:

1. Navigate to **Tables → Layout**
2. Click **Add Table**:
   - **Name** — e.g. "Table 1", "Patio A"
   - **Capacity** — number of seats
   - **Shape** — rectangle, circle, square
3. Drag tables to position them on the floor plan
4. Click **Save Layout**

### Reservations

1. Navigate to **Tables → Reservations**
2. Click **New Reservation**:
   - Customer name, phone, email
   - Date and time
   - Party size
   - Table (optional — can be assigned on arrival)
   - Special requests

### Walk-in Waitlist

For walk-in customers when tables are full:

1. Navigate to **Tables → Waitlist**
2. Click **Add to Waitlist** — name, phone, party size
3. When their table is ready, click **Notify** — sends them an SMS via Twilio (requires [SMS configured](#sms--push-notifications))
4. Click **Seat** to mark them as seated

---

## 11. Setting Up Inventory

For businesses that track ingredients or stock:

1. Navigate to **Inventory → Stock**
2. Click **Add Item**:
   - Name, category, unit (kg, liter, piece, etc.)
   - Current stock level
   - Minimum stock alert threshold
   - Expiry date (optional)
   - Barcode (for scan-to-receive)
3. Link inventory items to menu items so stock auto-decrements on order

### Suppliers

Navigate to **Inventory → Suppliers** to build your vendor database:
- Name, contact person, phone, email, address
- Payment terms (e.g. "Net 30")
- Notes

### Purchase Orders

1. Navigate to **Inventory → Purchase Orders**
2. Click **New PO**
3. Select supplier, order date, expected delivery date
4. Add inventory items with quantities and unit prices
5. Save as **Draft** or **Send**
6. When stock arrives, open the PO and click **Receive Items** — enter quantities received
7. Stock levels update automatically

### Auto-Reorder

Configure automatic reordering:
1. Go to **Inventory → Purchase Orders → Auto-Reorder Rules**
2. For each item, set:
   - **Reorder Point** — stock level that triggers a new PO
   - **Reorder Quantity** — how much to order
3. A cron job runs every 6 hours checking all rules and creating draft POs when needed

---

## 12. Taking Your First Order

### In-Store POS Order

1. Navigate to **POS → New Order**
2. Browse menu categories and click items to add to the order
3. For items with modifiers, a customization dialog appears — select size, spice level, add-ons, quantity
4. Optional: Click **Scan** to use barcode scanning
5. Review the order in the right panel
6. Click **Checkout**
7. Select payment method:
   - **Cash** — enter amount received, see change due
   - **Card** — manual recording (e.g. external terminal)
   - **Stripe** — enter card details via Stripe Elements
   - **Razorpay** — opens Razorpay Checkout popup
   - **UPI** — shows QR code for customer to scan
   - **Split Payment** — combine multiple methods
8. After payment, a receipt appears:
   - **Print** — browser print (thermal printer via WebUSB)
   - **Download PDF**
   - **Send Receipt** → Email or WhatsApp (requires Twilio configured)
9. Click **Close** to start a new order

### Online Order (Customer Perspective)

1. Customer visits `/order-online/your-slug`
2. Browses the menu, adds items to cart, customizes with modifiers
3. Clicks **Checkout** (desktop) or the floating cart bar (mobile)
4. **Step 1 — Details**: Enters name, phone, email, delivery address (if applicable)
5. **Step 2 — Confirm**: Reviews order items and total
6. **Step 3 — Payment**: Picks payment method
7. Enters card details via Stripe Elements or Razorpay popup
8. Receives order confirmation with a **tracking link**

The order appears in your **Orders → Pending** page with `orderChannel = 'online'` and status `pending_approval`. Staff can accept and send to the kitchen.

---

## 13. Sharing Your Store

Now that your store is live, promote it to customers:

### Direct Link

Copy the URL from **Settings → Online Ordering** and share it:
- WhatsApp business messages
- SMS campaigns
- Instagram bio link
- Facebook page
- Email signature
- Google Business listing

### QR Code

Download the QR code and print it for:
- **Table tents** (scan to order ahead)
- **Takeaway counter** (scan to order for pickup)
- **Delivery packaging** (scan to reorder)
- **Business cards**
- **Window stickers**
- **Menu cards**

### Social Media

Post the QR code on Instagram stories, Facebook, WhatsApp status.

### Embed on Your Website

Add a button linking to your ordering page on your existing website:

```html
<a href="https://app.yourdomain.com/order-online/your-slug" target="_blank">
  Order Online
</a>
```

---

## 14. Next Steps

Once the basics are running, explore these advanced features:

### Customer Management

- **Customer Database** — automatically created from orders
- **Segments** — group customers by rules (e.g. "VIP: >10 orders")
- **Marketing Campaigns** — send email/SMS to segments
- **Loyalty Program** — points + tiers + referral codes

### Analytics & Reports

- **Dashboard** — real-time revenue and order stats
- **Analytics** — revenue trends, top items, peak hours, staff performance
- **Predictive Analytics** — sales forecasts, demand prediction, reorder suggestions
- **Custom Report Builder** — create your own reports with custom metrics and dimensions
- **Accounting Export** — export to QuickBooks, Tally, Xero, Zoho Books, or generic CSV

### Multi-Location (Franchise)

If you have multiple locations:

1. Navigate to **Dashboard → Businesses → Create Franchise**
2. Add locations as child businesses
3. Configure franchise-level settings (menu template, shared credentials)
4. Set each location's `configSource`:
   - **Local** — location has its own settings
   - **Franchise** — inherits everything from franchise
   - **Hybrid** — location overrides franchise (recommended)
5. Use **Sync to Locations** to push franchise changes

### Kitchen Display System (KDS)

For busy restaurants:

1. Navigate to **Settings → Kitchen Stations**
2. Create stations (e.g. "Grill", "Fryer", "Cold Prep", "Bar")
3. Assign menu categories to stations
4. Open **Kitchen Display** on a tablet in the kitchen
5. Orders appear in real-time via WebSocket
6. Cooks mark items ready; POS is notified

### Customer-Facing Display

Set up a TV in your restaurant showing order status:

1. Open `/display/your-slug` on a full-screen browser on a TV
2. Shows two columns: **Preparing** and **Ready for Pickup**
3. Large token numbers, auto-refresh, optional sound chime when orders move to Ready
4. Customers can see when their order is ready without asking staff

### Notifications

Enable SMS and push notifications for customers and staff:

1. Have your admin configure Twilio (SMS) and Firebase (push) on the backend
2. Navigate to **Dashboard → Notifications** in your user dashboard
3. Toggle email, SMS, and push preferences per notification type

### E-Invoicing (India)

If you're in India and need GST-compliant e-invoices:

1. Navigate to **Settings → Tax**
2. Enable **GST Mode**
3. Enter your **GSTIN**
4. Toggle **Auto-Generate e-Invoice** for orders above ₹500 (B2C)
5. For each order, click **Generate E-Invoice** to get an IRN (Invoice Reference Number)
6. For delivery orders above ₹50,000, click **Generate E-Way Bill**

---

## Troubleshooting

### "Email verification code not received"

- Check spam/junk folder
- Click **Resend Code**
- Verify the email address is spelled correctly
- Check that your instance has `RESEND_API_KEY` configured (ask your admin)

### "Payment gateway test connection failed"

- Double-check the secret key was copied correctly (no trailing whitespace)
- Verify you're using the correct mode (test/live)
- For Stripe, ensure your account is activated (not in "Restricted" state)
- For Razorpay, ensure the account has completed KYC
- Check that `FIELD_ENCRYPTION_KEY` is set on the backend (ask your admin)

### "Online ordering page shows 'Business not found'"

- Verify the slug in the URL matches your business slug exactly (lowercase, no spaces)
- Go to **Settings → Online Ordering** and ensure **Enable Online Ordering** is on

### "Orders not syncing between staff devices"

- Check the Socket.io connection (offline indicator in bottom-right)
- Refresh the page
- Ensure all devices have a stable internet connection

### "Can't edit payment credentials"

- Your role must be **Restaurant Owner** or **Franchise Owner** (Managers can only view and test)
- Enable 2FA on your account — it may be required for credential changes

### "Forgot password"

1. Go to `/login`
2. Click **Forgot Password?**
3. Enter your email
4. Check your inbox for a reset link
5. Create a new password

### "Lost 2FA device"

- Use one of your backup codes to sign in
- Once signed in, go to **Security → Two-Factor Authentication** and reset your device
- If you don't have backup codes, contact your admin or support

---

## Support

- **Documentation**: See the `docs/` folder in the parent repo
- **Technical Reference**:
  - [Backend Setup](../apps/api/README.md) — for administrators and developers
  - [Frontend Setup](../frontend/README.md) — for developers
- **Parent Repo README**: [../README.md](../README.md) — full feature matrix and architecture

For bug reports and feature requests, contact your system administrator or the development team.

---

Welcome to RestaurantPro! Enjoy running your business.
