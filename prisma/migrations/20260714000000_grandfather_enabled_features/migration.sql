-- Grandfather existing businesses ahead of turning on dynamic-feature enforcement.
--
-- Context: the global FeatureAccessGuard was a no-op (the business's
-- enabled_features were never attached to the request), so every gated module
-- (inventory, expenses, loyalty, reservations, tables, team, kds, delivery,
-- scheduling, ...) was reachable regardless of what a business had toggled on.
-- Now that the guard actually enforces @RequireBusinessFeature, a business whose
-- enabled_features is empty/partial (e.g. rows created before feature-seeding
-- existed) would suddenly get 403s on modules it was actively using.
--
-- Fix: grandfather the EXISTING base — additively enable every feature available
-- for each business type. This never removes a feature, so no live customer loses
-- access. It is idempotent (DISTINCT union) and safe to re-run.
--
-- New signups are unaffected: BusinessService.create() seeds the restricted
-- default set (core + defaultExtras), which is the à-la-carte wedge going forward.

-- restaurant: full set
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','tables','menu','kds','reservations',
      'inventory','expenses','loyalty','qr-ordering','team','analytics',
      'delivery','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'restaurant';

-- cafe
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','tables','menu','inventory','expenses',
      'loyalty','team','analytics','delivery','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'cafe';

-- bar
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','tables','menu','inventory','expenses',
      'loyalty','team','analytics','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'bar';

-- salon
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','appointments','services','inventory',
      'loyalty','expenses','team','analytics','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'salon';

-- spa
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','appointments','services','inventory',
      'loyalty','expenses','team','analytics','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'spa';

-- gym
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','memberships','classes','inventory',
      'loyalty','expenses','team','analytics','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'gym';

-- clinic
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','appointments','services','inventory',
      'expenses','team','analytics','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'clinic';

-- food_truck
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','menu','inventory','expenses','analytics','delivery'
    ]::text[]
  ) AS e
)
WHERE "type" = 'food_truck';

-- retail
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','inventory','loyalty','expenses',
      'team','analytics','scheduling'
    ]::text[]
  ) AS e
)
WHERE "type" = 'retail';

-- any other/unknown business type: DEFAULT_CONFIG (core + generic extras)
UPDATE "restaurants"
SET "enabled_features" = ARRAY(
  SELECT DISTINCT e FROM unnest(
    "enabled_features" || ARRAY[
      'pos','orders','customers','inventory','expenses','team','analytics'
    ]::text[]
  ) AS e
)
WHERE "type" NOT IN (
  'restaurant','cafe','bar','salon','spa','gym','clinic','food_truck','retail'
);
