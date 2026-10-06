# Franchise setup wizard

- **Route:** `/franchise/setup` · **File:** `frontend/src/routes/(protected)/franchise/setup/+page.svelte`
- **Area:** Franchise management (onboarding)

## Purpose
A three-step wizard that creates a franchise, then its first location, then (optionally) a shared menu template.

## Access
- **Who:** any signed-in staff user. Creating a franchise is plan-gated server-side (`checkMultiLocationAccess`, 403 with an upgrade message). Creating a location also goes through `BusinessService.create`'s location-limit check.
- **Redirects and guards:** the session redirect from `franchise/+layout.server.ts` (see [README](../README.md)). The page uses `useSession()` to get the user's email for the location's contact (see [auth-and-session.md](../../../../global/auth-and-session.md) for auth/session).

## Inputs
- **Route params / query params:** none.
- **Parent layout data used:** none, apart from the sidebar.

## Data loaded
None up front.

## Client state
- Wizard progress: `currentStep` (0–2), the step ids `brand`, `location` and `menu`, a derived progress percentage, and an `aria-live` step announcement. Focus moves to the step heading when the step changes.
- Brand step: `franchiseName`, `franchiseDescription`, `franchiseLogo` (a data URI from the image cropper), `brandErrors`, plus `franchiseId` and `franchiseSlug` once the franchise is created.
- Location step: `businessName`, `businessType`, `restaurantSubType`, `businessDescription`, `businessLogo`, `country`, `city`, `timezone`, `currency`, `locationErrors`, plus `locationId`, `locationSlug` and `locationTypeResult` once the location is created.
- Menu step: `menuCompleted` and `menuSummary`.
- `isSubmitting`.
- No persistence. Reloading loses the wizard state, but any franchise or location already created **stays created**.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Next on **Brand** | The brand zod schema passes | Only if no `franchiseId` yet: `POST /franchise` (`createFranchise`) with `{name, description?, logo?}` | Store the id and slug, toast "Franchise created!", go to the next step. Going back and forward again does **not** re-create the franchise. | Toast with the server message (the plan-gate message verbatim); stay on the step. |
| Next on **First location** | `BusinessEssentialsStep.validate()` passes | Only if no `locationId` yet: `POST /franchise/:id/businesses/create` (`createBusinessUnderFranchise`) with `{name, type, description?, logo?, subType?, address:{city?, country}, contact:{email: session email}, settings:{timezone, currency, taxRate:'0'}}` | Store the location, toast "First location created!", go to the next step | Toast with the server message; stay on the step |
| Choose a menu template, then "Apply" | Template selected; not already applied | `POST /business/:locationId/menu/seed-template` with `{template}` (`lib/api/menu.ts#seedMenuTemplate`), then `PATCH /franchise/:id/menu-template` with `{template: <key>}` (`franchise.ts#updateFranchiseMenuTemplate`, called from `franchise-menu-template-step.svelte`) | `completed = true`; summary "<Label> template — N items"; toast | Toast; the step stays incomplete |
| Finish | Menu step | If a template is selected but not applied, run the apply action first (its failure is toasted but doesn't block). Then go to `/franchise/:slug`. | — | — |
| Back | step > 0 | — | Previous step. Already-created entities are kept. | — |
| Cancel | step 0 | — | Go to `/dashboard` | — |

## UI states
- **Stepper:** "Step n of 3" and the step description.
- **Submitting:** Next is disabled and shows a spinner.
- **Menu step:** an applied state, a loading state while applying, and a selection state.
- **Errors:** shown only as toasts and per-field errors. There is no page-level error state.

## Realtime
None.

## Validation rules
| Step | Rule (client) | Server |
|---|---|---|
| Brand (`components/franchise-setup/franchise-brand-step.svelte`, zod `brandSchema`) | `franchiseName`: 2–100 characters. `franchiseDescription`: optional, max 500. Logo: image files only (otherwise the toast "Unsupported file type"). | `CreateFranchiseDto`: name 2–100, description max 500, logo string (a data URI is uploaded to the CDN) |
| First location (`components/business-setup/business-essentials-step.svelte`) | The same schema as the business setup wizard, including the business-type list, which must match backend `BUSINESS_TYPES` (`check-business-types.mjs`). See [business/setup](../../business/setup/page.md). | `CreateBusinessDto` plus the location-limit check |
| Menu (`components/franchise-setup/franchise-menu-template-step.svelte`) | Optional. The templates are filtered by business type: restaurant → indian, italian, fast-food; cafe → cafe, bakery; bar; salon; gym; bakery. Any other type gets all 8 templates (`indian`, `italian`, `cafe`, `bar`, `bakery`, `fast-food`, `salon`, `gym`). | The seed-template endpoint validates the key |

## Navigation
- **Reached from:** the `/franchise` "Create franchise" button and its empty state.
- **Links / goes to:** `/franchise/:slug` on finish; `/dashboard` on cancel.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../design-refs/README.md)): [R13](../../../../../design-refs/R13-settings-section-form-completion.png)

- **Step nav (R13):** Brand, First location, Payment & tax (`FRANCHISE-SETUP-SA-02`) and Menu template, with Back / Save and continue. Steps already created are shown as done and are never re-created on resume (`FRANCHISE-SETUP-MF-01`).
- **Plan check before Brand:** the multi-location allowance is checked first (`FRANCHISE-SETUP-SA-01`). At the limit, show the upgrade state instead of the form.
- **First location:** reuses the business-essentials card (type radio cards limited to the launch types).
- **Menu template:** the step stays hidden until the template schema exists (`FRANCHISE-SETUP-MF-03`).

## Known issues and rebuild notes
- **This is not transactional.** The franchise is created on step 1 and the location on step 2. If the user abandons the wizard, they're left with a franchise that has no locations, and a reload restarts the wizard (which would create a second franchise). The rebuild should either submit everything at the end or resume an existing draft franchise.
- **The franchise menu template is stored as `{template: "indian"}`.** It is a key, not a menu. `POST /franchise/:id/sync-menu` (on the [locations](../%5BfranchiseSlug%5D/locations/page.md) page) writes the template JSON into `MenuItem.categories` on **every** item at every location (a known backend limitation, see `docs/FRANCHISE-STATUS.md`). That makes the template pushed from this wizard destructive. Don't rebuild the push action until the template schema is defined.
- `taxRate: '0'` is hardcoded for the first location, so the owner must set tax later. Contact email comes from the session, not a form field.
- Plan-gate failures surface only as a toast after the user has filled step 1. Pre-check the plan's multi-location allowance.
- Error codes aren't distinguished. Use the `code` field (see [README](../README.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-SETUP-MF-01` | P1 | Not transactional: the franchise is created on step 1; a reload restarts and can create a second franchise. | Resume the draft franchise, or submit at the end. | Known issues |
| `FRANCHISE-SETUP-MF-02` | P1 | The first location is created with `taxRate: 0` and no tax regime or payment methods. | Include the payment-and-tax step (SA-02) before finishing. | `franchise/setup/+page.svelte` |
| `FRANCHISE-SETUP-MF-03` | P1 | The menu step stores `{template: key}` as the franchise template, which the locations page's push then writes into every item. | Don't store or push a template until the template schema exists. | FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-01 |
| `FRANCHISE-SETUP-MF-04` | P1 | The plan gate fires only after step 1 is filled; error codes aren't distinguished. | Pre-check; handle by code. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-SETUP-SA-01` | P1 | Pre-check the multi-location allowance from `GET /subscription/me` and `GET /subscription/usage`. | existing | Known issues |
| `FRANCHISE-SETUP-SA-02` | P1 | Payment and tax step for the first location (as in business setup step 5: `PATCH /business/:id/settings`, `PUT …/qr/settings`, `PUT …/tax/settings`). | existing | [business/setup](../../business/setup/page.md) |
