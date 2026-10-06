# PRD <NN> — <Area>

- **Status:** Draft · **Owner:** product · **Last updated:** YYYY-MM-DD
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section.

## 1. Problem and goals
What this area is for and what "good" looks like at launch. List 3–5 measurable goals (e.g. "no order is ever recorded twice").

## 2. Personas and roles
Which personas use this area and what each role can do. Use a role × capability table that matches the backend `@BusinessRoles` / feature gates exactly, cited from `current/` docs.

## 3. Scope
- **In:** pages, routes and flows. Link every current page doc under `../current/pages/...`.
- **Out / non-goals:**

## 4. User stories
`<AREA>-US-nn`: As a <persona>, I want <goal>, so that <reason>.

## 5. Functional requirements
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `<AREA>-FR-01` | | Given / When / Then, or a checklist | page MF/SA IDs, GAPS-xx, BE-xx, FE-xx, audit IDs |

Group the requirements by flow, with sub-headings per flow.

## 6. Data and contracts
- Endpoints used (method + path) and the shared types they need from `packages/contract`. Name any missing endpoint as a BE-xx dependency.
- Domain constants from `packages/domain`.
- Validation from `packages/validation` (field rules).
- Client state from `packages/client-core`: stores, caches, persistence keys, invalidation.
- Realtime: events and rooms.

## 7. States and errors
For each screen: loading · empty · error (retry) · forbidden · feature-disabled · grace read-only · offline. List the error codes this area must branch on and the required message or behaviour for each.

## 8. Non-functional requirements
Performance budgets, offline behaviour, accessibility (keyboard flows, focus, touch targets), security and tenancy, PII handling, audit logging, i18n/currency/timezone.

## 9. Edge cases
A numbered list of concrete cases with the required behaviour.

## 10. Changes vs. today
| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|

## 11. Dependencies and open questions
- **Backend dependencies:** BE-xx with status.
- **Open questions:** only those not already decided in FIX-LOG Decisions.

## 12. Release criteria
A checklist that must pass before this area ships: e2e scenarios, a11y checks, money-path tests.
