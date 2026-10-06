# Contact

- **Route:** `/contact` · **File:** `frontend/src/routes/(public)/contact/+page.svelte`
- **Area:** (public) / marketing

## Purpose
Let prospects and customers send a message to the team. The page also shows contact details and a short FAQ.

## Access
- **Who:** intended to be anonymous, but **not on the hook's public allowlist**, so anonymous visitors are redirected to `/login?returnTo=/contact`.
- **Redirects and guards:** as above.

## Inputs
None.

## Data loaded
None. The contact details are hardcoded (`support@posplatform.in`, `sales@posplatform.in`, `+91 98765 43210`, Bangalore), as are 3 FAQ entries and 8 business-type options (restaurant, cafe, salon, spa, gym, clinic, hotel, other).

## Client state
`name`, `email`, `subject`, `businessType` (optional select), `message`, `submitting`, and `errors: Record<field, string>`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Send message | `validate()` passes | **None.** `await setTimeout(1000)` | Toast "Message sent… within 24 hours". The form resets. | — |

## UI states
Inline per-field errors. Submit is disabled while "submitting".

## Realtime
None.

## Validation rules
- Name: required.
- Email: required and must match `^[^\s@]+@[^\s@]+\.[^\s@]+$`.
- Subject: required.
- Message: required, at least 10 characters (trimmed).
- Business type: optional.

## Navigation
- **Reached from:** header, footer, and CTAs on landing, about, blog, integrations and pricing (enterprise tier and "Talk to us").
- **Links / goes to:** none.

## Known issues and rebuild notes
- **Submissions are dropped.** The form tells the user the message was sent, but no backend endpoint exists for it. `MailController` is SUPER_ADMIN-only (FIX-LOG C5).
  - The rebuild needs a real anonymous, throttled endpoint (with a captcha or Turnstile), or a third-party form service, or a `mailto:` fallback.
- Hardcoded contact details and a placeholder phone number. Source them from config (`PUBLIC_SUPPORT_EMAIL`).
- The page needs an anonymous route, as described in the [(public) README](../README.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `CONTACT-MF-01` | P0 | The form has no endpoint: it waits 1 s and says "Message sent", dropping every submission | Submit to a real anonymous, throttled endpoint with captcha (or a form service, or `mailto:`); only confirm on success | `contact/+page.svelte`; FIX-LOG C5 (`MailController` is super-admin only) |
| `CONTACT-MF-02` | P0 | Anonymous visitors bounce to `/login?returnTo=/contact`, so enterprise "Contact sales" CTAs dead-end | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `CONTACT-MF-03` | P1 | Hardcoded contact details with a placeholder phone; business-type options include "Hotel" | From config (`PUBLIC_SUPPORT_EMAIL`) and `BUSINESS_TYPES` | `contact/+page.svelte:63` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `CONTACT-SA-01` | P0 | Anonymous contact/lead endpoint | needs backend work | FIX-LOG C5 |
