# Next domain: account area (`/dashboard/*`)

This is the signed-in user's own space. The business list exists already; this domain covers what's left.

## Scope
- **PRD 01**, the remaining account FRs:
  - `AUTH-FR-16..29`, `-31..36`
  - profile and photo
  - preferences (BE-36)
  - security: password change, 2FA enable/disable with backup codes, sessions and devices with revoke, "sign out everywhere"
  - notifications preferences
  - data export, account deletion (blocked while the user owns businesses, BE-12)
  - consent management
- **PRD 18 §5.6 Billing (`BIL-FR-*`)**:
  - current plan and status (past_due, cancel at period end, grace)
  - usage against limits (`0` = not included, `null` = unlimited)
  - plan cards built from the plan rows (`BIL-FR-17`)
  - upgrade/checkout via Dodo, cancel at period end and resume (IDT-06 is done in #45)
  - invoices stay with the provider (portal link)
  - subscription result/success pages
- **Old pages:** `docs/frontend/current/pages/(protected)/dashboard/{settings,security,notifications,billing,billing/invoices,billing/usage,subscriptions/result,subscriptions/success}`.

## Backend still needed (one batch, in parallel)
- **BE-12:** `deletionRequestedAt` on the profile; an owned-business rule with a code (including the founding owner of an active franchise); creating a business cancels a pending deletion; correct 202 copy.
- **BE-CAT-02:** image upload endpoint returning a URL (5 MB), for the profile photo.
- **BE-36:** preferences fields.
- **BE-39:** allowlist `CreateCheckoutDto.returnUrl`.
- **BE-40:** validate currency ids (INR).
- **Sessions list/revoke and 2FA endpoints:** check the Better Auth endpoints work after the 1.7 schema fix (in #45).
- **Typed responses:** for the account, profile, subscription and usage endpoints, so the contract types them.

## Design direction (inherit everything from auth/onboarding)
- Ledger palette by default, with the per-business palette only inside a business.
- Inset frame, Solar icons, minimal cards.
- One accent panel per screen at most: the plan summary on Billing.

## Refero references (researched 2026-10-06)

### Security page
Password, 2FA and sessions as stacked sections with right-aligned actions; current-session badge.
- Fernand: https://refero.design/pages/db44c74a-4a25-46bf-b878-89eae98aa039
- Grammarly devices: https://refero.design/pages/09384467-8938-4c95-acee-23da5c175351
- Cartesia security rows: https://refero.design/pages/960495ee-4129-44f4-aa3e-c2f22e1ff2af

### 2FA setup
QR code on the left, secret and code entry on the right; success screen with downloadable recovery codes.
- Kitchen.co: https://refero.design/pages/74a5c36d-3be1-4397-bddd-803b8226475d
- Krisp: https://refero.design/pages/ea67f039-7059-4aa1-aa86-a58ecad5e915
- Krisp recovery codes: https://refero.design/pages/74369ae9-89f6-486a-9dfd-c65fb0116a23
- Chargetrip 2FA flow: https://refero.design/flows/9285

### Billing
Summary panel (plan, cost, renewal), usage meters against limits, plan comparison, payment and history.
- Rox: https://refero.design/pages/8fd2d66e-8f16-4fab-a966-cb91a241b81f
- Rox history: https://refero.design/pages/332bb354-d2fc-459d-b563-5388e5a65222
- Slite free-plan usage: https://refero.design/pages/6982f829-e99b-413f-ac4f-d460b54605b6
- Linear billing: https://refero.design/pages/5ae078a0-9dea-4497-8a59-036d7f3d53b5
- Jace cancel flow: https://refero.design/flows/10226

### Account deletion
List the consequences, offer export first, then a typed confirmation, and block when businesses must be transferred first.
- Playbook (reassign first): https://refero.design/pages/3a0d9bb5-eb9d-452d-bc18-1c783d6e071e
- Clearful (consequences, export, type DELETE): https://refero.design/pages/d2ece26a-10e3-4ece-a5f5-09d7377e8628
- Mapbox deletion flow: https://refero.design/flows/9793

## Quality bar
Same as auth/onboarding:
- Screenshots of every screen and state at 375, 768 and 1280 px, in light and dark.
- e2e and axe tests.
- Keyboard-only flows.
- Design brief: `docs/frontend/design/account-area.md`.
