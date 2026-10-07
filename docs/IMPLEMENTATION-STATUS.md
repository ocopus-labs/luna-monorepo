# Implementation Status Report

> Updated: 2026-04-07

## Completion by Spec

| Spec | Completion | Key Gaps |
|------|-----------|----------|
| 01 - Staff & Captain | ~95% | Minor polish |
| 02 - Kitchen Display | ~90% | UI polish |
| 03 - Manager | ~75% | Shift tracking missing |
| 04 - Business Owner | ~80% | Some analytics gaps |
| 05 - Franchise Owner | ~50% | Frontend incomplete |
| 06 - Super Admin | ~98% | — |
| 07 - Viewer | n/a | Role removed (decision 2026-10-07) |
| 08 - Cross-Cutting | ~75% | Offline still missing |
| 09 - General Flows | ~90% | — |
| 10 - Backend Optimization | ~80% | — |
| 11 - Dynamic Feature System | ~95% | Enforcement activated (2026-07-14); onboarding feature-select step optional |

---

## Remaining Work

### P2 — Not Started

- ~~**Dynamic Feature System** (Spec 11)~~ — **Done (2026-07-14).** Registry, management API, settings UI, sidebar/route filtering all existed; the missing link was backend enforcement — `BusinessAccessGuard` never attached `restaurant.enabledFeatures`, so the global `FeatureAccessGuard` silently allowed everything. Wired the context + per-business feature cache, closed slug drift (`delivery`/`scheduling` were unregistered), and grandfathered existing businesses via migration `20260714000000_grandfather_enabled_features`. Optional leftover: an onboarding feature-selection step (defaults already seed on create)
- **Offline Capabilities** (Spec 08) — `offline-indicator.svelte` and `offline-store` utilities exist but full service worker offline order taking and sync queue are not implemented

### P3 — Nice to Have

- Franchise Audit Trail
- Accountant Dashboard (GST filing, GSTR-1 export)
- Staff Shift Tracking (clock in/out, attendance)
- Floor Plan Designer (drag-drop table layout)
- Thermal KOT Printing
- Event-specific Sounds
- Franchise Menu Sync UI
- Customer Insights (CLV, retention)
- Bulk Price Update

### Active Design Docs (Not Yet Implemented)

| Doc | Status | Location |
|-----|--------|----------|
| Dynamic Feature System | ~95% done (enforcement activated 2026-07-14) | `docs/plans/2026-04-02-dynamic-feature-system-design.md` |
| POS Layout Customization | Not started | `docs/superpowers/specs/2026-04-07-pos-layout-customization-design.md` |
| Skip Kitchen Items | ~60% done, needs verification | `docs/superpowers/specs/2026-04-07-skip-kitchen-items-design.md` |
| Mobile Navigation | Not started | `docs/MOBILE-NAVIGATION-DESIGN.md` |
| Data Compliance | Not started | `docs/DATA-COMPLIANCE-AUDIT.md` |

### Archived Plans (Completed)

All completed design docs and implementation plans moved to `docs/plans/archived/`:
- Layout Waterfall Fix — unified `/context` endpoint, Redis caching
- P0 Critical Features — order state machine, cancel item, table transfer/merge/split, cash drawer
- Multi-Station KDS — station model, category routing, per-station KDS views
