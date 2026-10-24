# Data-export (DSR) file format: tenant key

Applies to the three JSON documents a data-subject request produces:

| Export | Route | Built by |
|---|---|---|
| Staff member / owner | `/api/v1/users/me/export` (and the DSR ledger's staff export) | `DataExportService.generateExport` |
| Guest (end customer) account | `POST /api/customer-auth/me/export` | `EndCustomerDataExportService.generateExport` via `CustomerMeController.exportData` |
| A business's customer record | `GET /api/v1/business/:businessId/customers/:customerId/data-export` | `CustomerDsrService.exportData` via `CustomerController.dataExport` |

## Export-format version "FND-2" (from the FND-2 release, 2026-10)

The business a row belongs to is named **`businessId`**. Every object in
the file that carries `businessId` also carries **`restaurantId` with the
same value** (`withLegacyBusinessId`, `apps/api/src/lib/common/utils`).
`restaurantId` is **deprecated**: it is there for exactly one export-format
version so a requester (or a business) that parses files from before the
rename keeps working.

- Readers of an export should use `businessId` and fall back to
  `restaurantId` only for files produced before FND-2.
- Files produced before FND-1 (#274) carry `restaurantId` only.
- Nothing else in the documents changed; no field was removed.

## Next version (FND-3)

FND-3 drops `restaurantId` from the files together with the wire alias (trigger:
`tmp-inv/foundations-plan.md` §FND-3 — every device active in the last 30
days on the FND-2 build or later, and at least 60 days after FND-2). Update
this page when that ships; DSR answers already sent are not re-issued.
