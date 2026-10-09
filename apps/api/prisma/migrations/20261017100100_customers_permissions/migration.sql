-- Customers phase A data step (customers-brief §3, BE-CUS-16). Hand-authored;
-- re-runnable (DISTINCT union, only adds).
--
-- MCP and assistant tools now check `customers:*`, `loyalty:*`, `coupons:*`
-- and `campaigns:*` instead of `operations:*`. Effective permissions are the
-- stored per-member list intersected with the role defaults, and stored lists
-- were seeded from the role defaults when the member joined, so without this
-- every existing manager and staff member would lose their customer tools.
-- Only the new role defaults are added; nothing is removed, and a list a
-- business emptied on purpose ([] = role defaults) is left alone.
-- API keys keep their explicit grants (owners re-issue keys to add these).

UPDATE "business_users"
SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p)
  FROM unnest("permissions" || ARRAY[
    'customers:read', 'customers:write', 'customers:export', 'customers:consent',
    'loyalty:redeem', 'loyalty:manage', 'coupons:manage', 'campaigns:manage'
  ]::text[]) AS p
)
WHERE "role" = 'manager' AND cardinality("permissions") > 0;

UPDATE "business_users"
SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p)
  FROM unnest("permissions" || ARRAY[
    'customers:read', 'customers:write', 'loyalty:redeem'
  ]::text[]) AS p
)
WHERE "role" = 'staff' AND cardinality("permissions") > 0;
