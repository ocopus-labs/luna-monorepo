# Design-refs Should-add rows → PRD promotion (2026-10-06)

The design references (`../design-refs/`, R01–R15) added 41 `Should add` rows to the page docs (`grep -rn "design-refs R" current`). Each row is promoted into its PRD:
- **Already covered by an FR:** append the SA ID to that FR's "Traces to" column.
- **Not covered:** add a new FR with the next free number.
- **Rows that need backend work:** use the `BE-DR-nn` IDs below, which are also queued in `docs/api-audit/FIX-LOG.md`.

| BE id | Need | SA rows |
|---|---|---|
| BE-DR-01 | Menu read exposes a remaining-stock count for items linked to inventory ("Last N left") | POS-NEW-ORDER-SA-10 |
| BE-DR-02 | Revenue and order aggregates by order source (POS, online, QR, delivery) | BIZ-DASHBOARD-SA-04, DASHBOARD-ANALYTICS-SA-03 |
| BE-DR-03 | List of active `StaffShift`s per business (who is on duty since when); also satisfies BE-new-ANL-03 | TEAM-SA-08, TEAM-SCHEDULE-SA-06 |
| BE-DR-04 | Breaks inside a clock shift (pause/resume; excluded from `durationMins`) | TEAM-SA-09 |
| BE-DR-05 | Default order target time: copy item `preparationTime` onto the order, or a business prep-time setting, so a "late" flag works without `estimatedMinutes` | KITCHEN-DISPLAY-ORDERS-SA-03 |
| BE-DR-06 | `GET /me/orders` returns the tracking token for open orders | ORDER-ONLINE-SLUG-ACCOUNT-SA-06 |
| BE-DR-07 | Nav-counts endpoint (pending approval, active deliveries, waitlist), capability-filtered | GLOBAL-APP-SHELL-SA-04 |
| BE-DR-08 | `GET /tables` embeds "today's" reservations using the business timezone, not the server's UTC date (bug) | TABLES-LAYOUT-SA-06 |
| BE-DR-09 | Business-scoped audit-log read (MANAGER+) | BIZ-DASHBOARD-SA-09 |
| BE-DR-10 | `payments/summary` prior-period comparison | POS-TRANSACTIONS-SA-07 |
| BE-DR-11 | Franchise analytics time series (per currency) | FRANCHISE-FRANCHISESLUG-ANALYTICS-SA-02 |
| BE-DR-12 | Sort params on `GET /expenses` | EXPENSES-DAILY-SA-06 |
| BE-DR-13 | Reservations "from time" filter for the next upcoming booking | BIZ-DASHBOARD-SA-08 |
| BE-DR-14 | Persisted history for sales/GST/expense/inventory exports, like accounting exports | DASHBOARD-REPORTS-SA-04 |
| BE-DR-15 | Server-computed net profit for a range | BIZ-DASHBOARD-SA-05 |

The service-charge readiness items depend on the existing BE-05 (service charge setting).
