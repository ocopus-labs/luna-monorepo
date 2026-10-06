# Design brief: the account area (`/dashboard/*`)

- **Scope:** the signed-in user's own space, outside any business: Businesses (the list, already built), Profile, Security, Notifications, Privacy and data, Plan and billing, and the subscription result page. Old paths redirect: `/dashboard/subscriptions` (308 → billing), `/dashboard/subscriptions/success|cancelled` (307 → result, query kept), `/dashboard/billing/invoices|usage` (308 → the billing sections).
- **Behaviour** comes from PRD 01 (`AUTH-FR-16..29`, `-31..36`) and PRD 18 §5.6 (`BIL-FR-*`). This brief decides how it looks, moves and reads. Where they disagree, the PRD wins.
- **Inherits everything** from [auth-onboarding.md](auth-onboarding.md): type, space, Ledger palette, §5a minimal cards, §5b non-generic checklist, copy voice, validation timing, motion. Only what is new or different is written down here.
- **Screens:** `docs/frontend/design/screens/account-area/` (375 / 768 / 1280 px, light and dark), produced by `apps/web/tests/screens/account-area.shots.ts`.
- **API:** built on the account-area batch (PR #48: BE-12, BE-36, BE-39, BE-40, BE-CAT-02, typed responses) and Better Auth's own endpoints for sessions, password and 2FA. No invented routes.

## 1. What we looked at, and what we took

Researched on Refero on 2026-10-06 (the screens were opened and studied, not just listed).

| Source | Took | Left |
|---|---|---|
| Fernand security ([page](https://refero.design/pages/db44c74a-4a25-46bf-b878-89eae98aa039)) | Password, 2FA and sessions as stacked sections with one right-aligned action each; "Current session" on the row | Every section in its own bordered box (we use hairlines, §5a) |
| Cartesia security rows ([page](https://refero.design/pages/960495ee-4129-44f4-aa3e-c2f22e1ff2af)) | Label left, state in the middle, action right; "This device" pill | The modal-as-settings container |
| Grammarly devices ([page](https://refero.design/pages/09384467-8938-4c95-acee-23da5c175351)), Appwrite sessions ([page](https://refero.design/pages/e1139be5-5a88-464b-b6f8-83915b55b5fe)) | Device name from the user agent, the current one first and badged, "sign out all others" as a separate action | Tabs inside the security page; a sessions table with IP and location columns |
| Kitchen.co 2FA ([page](https://refero.design/pages/74a5c36d-3be1-4397-bddd-803b8226475d)), Chargetrip 2FA ([flow](https://refero.design/flows/9285)) | QR left, typed key right with copy, the 6-digit code under both | The highlighted-yellow key, a disabled submit until the code is typed |
| Krisp recovery codes ([page](https://refero.design/pages/74369ae9-89f6-486a-9dfd-c65fb0116a23)) | A codes step after enabling, with download `.txt` and copy | One giant blurred code, the success-banner celebration |
| Rox billing ([page](https://refero.design/pages/8fd2d66e-8f16-4fab-a966-cb91a241b81f)) | A summary at the top (plan, cost, renewal), then usage, then plan columns with limits per row | Tabs splitting usage/plans/billing; "Starts at" pricing |
| Slite free-plan usage ([page](https://refero.design/pages/6982f829-e99b-413f-ac4f-d460b54605b6)), Linear billing ([page](https://refero.design/pages/5ae078a0-9dea-4497-8a59-036d7f3d53b5)) | "11 / 50" style counts with the plan's limit stated in words; invoices as a short section at the end | The upsell sidebar card |
| Tidal cancel and undo ([flow](https://refero.design/flows/3290)), YouTube membership ([flow](https://refero.design/flows/11322)) | Cancel = keep access until the period ends, then show the end date and an Undo ("Keep Pro") | The full-bleed gradient "Are you sure?" header, retention offers and reason surveys |
| Clearful deletion ([page](https://refero.design/pages/d2ece26a-10e3-4ece-a5f5-09d7377e8628)), Playbook ([page](https://refero.design/pages/3a0d9bb5-eb9d-452d-bc18-1c783d6e071e)), Mapbox ([flow](https://refero.design/flows/9793)) | Consequences listed, export offered first, type `DELETE`; a block that lists what must be reassigned, each with its own action | "Permanently erased and cannot be recovered" (ours has a 30-day grace); a red full-width footer bar |
| Perplexity / Skiff notifications ([page](https://refero.design/pages/c570a448-4353-4689-9b36-2c9ac6d79ab7)) | One row per notification, switch at the right, one-line description | Per-channel columns (we have email only at launch) |

## 2. Principles (in addition to auth-onboarding §2)

1. **One column, one edge.** Every account page renders in the same `max-w-4xl` column set once by `AccountShell`. Page titles, section labels and content edges line up on every tab (an e2e asserts the h1 `left` is identical at 768, 1280 and 1440 px). Pages never set their own width.
2. **Sections are rows, not boxes.** Settings pages are label/description columns beside the content (from `lg`), hairlines between sections (`SettingsSection`). Inside a section, items are divided rows with the action on the right.
3. **Server state wins.** Every section reads uncached into its own `Section` state; a failed load shows the error and blocks the action (never defaults). 2FA state comes from a fresh `get-session`; the plan from `GET /subscription/me` on load, focus and after every action.
4. **Destructive actions are two steps, with Cancel focused.** Revoke a device, sign out others, withdraw consent, turn 2FA off, cancel a plan, delete the account: a dialog that says what happens next, Cancel first-focused, the action runs inside the dialog and errors stay there.
5. **Money is formatted, never computed.** Prices are the API's decimal strings through `formatMoney` (INR, `en-IN`). Limits are read once into `unlimited` / `not-included` / `limited`; no screen does arithmetic on a sentinel.

## 3. The shell

- **Planes:** the setup wizard's layout. The nav rail (`bg-sidebar`, 240–256 px) and the page are separate rounded planes on the tinted canvas. The rail holds the wordmark, the nav, an attention card when the plan needs it (past due, cancellation scheduled; not on the billing page itself) and the user menu at the foot.
- **Nav:** Businesses; *Account*: Profile, Security, Notifications, Privacy and data; *Billing*: Plan and billing. One list (`lib/account/nav.ts`) feeds the rail, the bottom nav and the More sheet.
- **Below `md`:** a top bar (wordmark, user menu) and the bottom nav: Home, Billing, Profile, More (FND-FR-118). More opens a sheet with identity and the full list (FND-FR-119); it is shallow-routed so Back closes it, and focus returns to More.
- **Scrollbar:** `html` reserves the scrollbar gutter from `sm` up, tinted like the canvas, so moving between a long and a short page never moves the frame or the column sideways. AppFrame and the setup wizard sit on the same document scroller.
- **Pending deletion banner** (AUTH-FR-27): a warning strip at the top of the page plane in the account shell and the tenant shell, with Cancel deletion. It is a labelled region, not a live alert, because it is on every page. The privacy page shows the full state instead.
- **User menu** (account and tenant shells): avatar, All businesses, Account settings, Plan and billing, theme, Sign out.

## 4. Screen decisions

### Profile (`/dashboard/settings`)
- **Name and photo:** the avatar (80 px) beside Upload/Replace and Remove; the type and 5 MB rule as the hint; a too-big or wrong file is refused before anything uploads. The photo is re-encoded in the browser as a ≤ 1600 px WebP, uploaded (`POST /uploads/images`), then saved with Better Auth `update-user`. The name saves on its own button; the menu updates without a reload.
- **Email:** read-only, with a Verified / Not verified pill (icon + word, never colour alone) and the support address to change it.
- **Time zone and formats** (BE-36): a searchable time-zone combobox and two selects whose options are today's date and time in each format. They apply to every date in the account area; business screens keep the business's zone. No language picker: English (India) is the only language at launch, and a picker with one option is noise.
- **Appearance:** System / Light / Dark as a plain radio list, saved on this device only (it says so: a counter tablet keeps its own setting).

### Security (`/dashboard/security`)
- **Password:** a status row ("Password is set" / "No password yet") with one action that opens the form inline: current, new, confirm, and "Sign out of my other devices" on by default. A Google-only account sets a password with an emailed code (Better Auth's email-OTP reset creates the password sign-in when there is none); there is no separate set-password endpoint to call.
- **Two-step verification:** an On/Off pill beside the title; the row says what it means right now ("Anyone with your password can sign in"). Turn on is disabled with the reason for an account without a password.
  - **Enable dialog, 3 steps** with "Step N of 3": its own password prompt → QR (drawn locally by `QrCode`, always dark on light so it scans in dark mode) with the grouped key and Copy, then the 6-digit code (auto-submits when complete) → backup codes in a two-column block with Copy all and Download .txt. Finishing needs "I've saved these codes"; Escape and the outside click are ignored on that step only.
  - **New backup codes** and **Turn off** reuse the dialog with a password step; a wrong password is an inline field error.
  - **Lost-device copy** under the row: backup codes, then support (AUTH-FR-22).
- **Signed-in devices:** dense rows, device icon, "Chrome on macOS", a "This device" pill on the current one (matched by id or token, never by position), and one line: "Active 2 hours ago · Signed in … · Expires …". The current row's action is the full Sign out; the others revoke after a confirm. "Sign out of all other devices" sits under the list with the count in the confirm button. The first five show; the rest behind "Show all N devices". The section says which time zone the times are in.

### Notifications (`/dashboard/notifications`)
- **Email alerts:** the master switch as the first row; the four alerts indented under it and disabled (values kept) while it is off. Copy describes the kind of email only; nothing promises a schedule the API doesn't have.
- **News and offers:** its own section, because it is a consent, not an alert; turning it on or off writes the `marketing` consent first and mirrors the preference (AUTH-FR-35).
- **Save:** one sticky footer with "You have unsaved changes", Discard and Save changes. A failed load shows the error and disables Save with the reason. Leaving with unsaved changes asks first.

### Privacy and data (`/dashboard/privacy`)
- **Consent:** required first (Essential: "Always on", no switch; Running your account), then Usage analytics and Marketing email. Turning one on is immediate; withdrawing confirms first, and withdrawing data processing is a destructive confirm that says you'll be asked again before continuing. History below as dated rows (Given / Withdrawn, policy version), five then "Show all".
- **Your data:** one button; the file saves as `account-data-YYYY-MM-DD.json`.
- **Delete account:** the three consequences as an icon list (30 days nothing changes and you can cancel; then name, email and photo are erased and every device signed out; activity logs keep the action without your name). Then one of:
  - **Blocked:** "Transfer or delete these first" with each owned business (Transfer ownership → its Team page, Delete business → its settings) and each founded franchise (its console); Delete account stays disabled and described by the list; Check again re-runs the pre-check. A 409 `ACCOUNT_OWNS_BUSINESSES` from the server renders the same list from `details`.
  - **Allowed:** "Delete account…" and "Download my data first". The dialog repeats the consequences, offers the export, and asks for `DELETE` typed; "Keep my account" is focused first.
  - **Pending:** a warning alert with the scheduled date and Cancel deletion.

### Plan and billing (`/dashboard/billing`)
- **Plan summary** is the page's one filled accent panel: "Current plan" with a status pill, the plan name at 44 px, the price (or "No charge"), and beside it the facts for this state: Renews on / This period / Billed by; Ends on / Then Free; Payment failed / Period ends; for Free, what it includes and what the next plan adds at its price. The panel's one primary action changes with the state: Compare plans, Change plan (+ Cancel plan), Keep Pro, or Update payment method.
- **Past due:** a destructive alert above the panel with the portal action; every plan change is disabled with the reason (BIL-FR-04).
- **Grace:** one warning per business whose extras are read-only, with the date (from the business list).
- **Usage:** three rows (Outlets, Team size = the largest team since the limit is per business, Orders this month). A capped metric draws a hatched meter and "3 / 5" with a pill near or at the limit; unlimited says "no limit on your plan" and draws nothing; not included says so with See plans. The note under the rows says orders count per calendar month, not per billing period.
- **Plans:** one card per plan row (cards are right here: each is a discrete choice). Name, description, price, each limit with "you have N" beside it, the plan's features labelled from `PLAN_FEATURE_LABELS`, a warning block for every limit the usage would exceed ("You have 3 outlets; this plan allows 1."), and the action from `planAction()`: Upgrade/Switch (checkout only without a paid plan, BIL-FR-03; change-plan otherwise), Move to Free (= cancel at period end), Talk to us for a non-purchasable plan, or disabled with the reason.
- **Cancel:** a confirm with the end date, what Free includes, the 7-day read-only grace and any limit you're over; "Keep my plan" is focused first.
- **Invoices and payment method:** a short row: the provider keeps them; "Open billing portal" opens a tab synchronously (BIL-FR-11). Without a billing account: "No invoices yet" and See plans.

### Subscription result (`/dashboard/subscriptions/result`)
- A single-message status screen (the one place content is centred), with an icon tile, a heading and the next actions. Confirming… shows a spinner and a hatched progress of the 2-minute budget; success names the plan; payment failed and checkout cancelled say the plan didn't change; Still processing says nothing is lost, with Check again and the support address. The heading region is `aria-live="polite"`.

## 5. What we deliberately didn't copy

- **No retention funnel** on cancel (reason surveys, discount offers, "are you sure" twice). One honest confirm.
- **No billing tabs.** Usage, plans and invoices are short enough to be one page; tabs hid the plan comparison behind a click.
- **No IP or location column** on devices: the API gives an IP but no location, and an IP means little to a restaurant owner. Device, activity and dates are what people recognise.
- **No language picker, no push toggle, no "default business" picker** yet: one language at launch, push is out of scope (AUTH-FR-34), and the sign-in router doesn't read `defaultBusinessId` yet, so the control would do nothing.
- **No GST line on prices.** The plan rows carry no tax fields, so we don't claim "incl." or "excl." GST (see §7).
- **No celebratory success states** (confetti, big green banners) after 2FA or upgrades; a toast or the result screen's plain sentence.

## 6. New primitives (packages/ui)

- **QrCode:** encodes locally (`uqr`, MIT, no dependencies), one SVG path in the new `scan-ink`/`scan-paper` tokens, which stay dark-on-light in both themes and every palette.
- **CopyButton:** confirms in its label ("Copied") and a polite live region; says "Couldn't copy" if the clipboard refuses.
- **Avatar:** photo, or the initial on the accent tint when there is none or it fails to load.
- Each has a story, unit tests and axe tests. Icons added to the registry: copy, download, refresh, undo, key, mail, date, history, profile, security, privacy, billing, two-factor, device-desktop/phone/tablet/unknown, data-export.

## 7. Open items

- **GST:** `SubscriptionPlanDto` has no tax fields; if plan prices are GST-exclusive the API should say so (rate or an inclusive flag) and the cards will show it.
- **Preferences are stored, not used:** no mailer reads `orderAlerts`, `paymentAlerts`, `securityAlerts` or `weeklyDigest` today, and nothing reads `defaultBusinessId` after sign-in.
- **Bits UI PinInput** logs Svelte's `derived_inert` warning from a timer that fires after the input unmounts (the 2FA dialog's code step). Upstream and harmless; the e2e console check skips it.
