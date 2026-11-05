-- Objects the migrations create on purpose that schema.prisma cannot (or does
-- not) describe. `prisma migrate diff` from a freshly migrated database to the
-- schema proposes dropping them; scripts/check-migration-drift.mjs fails on any
-- other difference, and on an entry here that no longer shows up.
--
-- One statement per entry, exactly as `migrate diff --script` prints it.

-- Tenant FK on the stock-derived availability rows (inventory_core). The
-- model has no relation field for it.
ALTER TABLE "catalog_stock_state" DROP CONSTRAINT "catalog_stock_state_business_id_fkey";

-- Same-tenant FK from a prep-item recipe to its inventory item (inventory_core).
ALTER TABLE "recipes" DROP CONSTRAINT "recipes_prep_item_fkey";

-- One recipe per owner, NULLS NOT DISTINCT (inventory_core). Prisma has no
-- syntax for NULLS NOT DISTINCT.
DROP INDEX "recipes_owner_key";

-- Lines the inventory_core backfill could not convert, kept for operators.
DROP TABLE "_inventory_backfill_report";

-- Call staff (service_requests): tenant and table FKs with no Prisma relation
-- fields, so the shared Restaurant and Table models carry no back-relations.
ALTER TABLE "service_requests" DROP CONSTRAINT "service_requests_business_id_fkey";

ALTER TABLE "service_requests" DROP CONSTRAINT "service_requests_table_id_fkey";

-- Device registry (devices, TAURI-03): tenant, owner and session FKs with no
-- Prisma relation fields, so Restaurant, User and Session carry no
-- back-relations.
ALTER TABLE "device_pairing_codes" DROP CONSTRAINT "device_pairing_codes_business_id_fkey";

ALTER TABLE "devices" DROP CONSTRAINT "devices_business_id_fkey";

ALTER TABLE "devices" DROP CONSTRAINT "devices_user_id_fkey";

ALTER TABLE "session" DROP CONSTRAINT "session_deviceId_fkey";

-- Push subscriptions (push_subscriptions, PUSH-01′/NAT-02): user and tenant
-- FKs with no Prisma relation fields, so User and Restaurant carry no
-- back-relations; and who accepted an order.
ALTER TABLE "orders" DROP CONSTRAINT "orders_accepted_by_id_fkey";

ALTER TABLE "push_subscription_businesses" DROP CONSTRAINT "push_subscription_businesses_business_id_fkey";

ALTER TABLE "push_subscriptions" DROP CONSTRAINT "push_subscriptions_user_id_fkey";

-- At most one live LAN hub per business (lan_hub, LAN-01). Prisma has no
-- syntax for a partial unique index.
DROP INDEX "devices_one_hub_per_business";

-- Live outbox rows only, for the poller's claim (outbox_pending_index, perf
-- PR 1). Prisma 7 has no syntax for a partial index.
DROP INDEX "outbox_events_pending_idx";

-- Pending accounting-outbox rows only, for lane E's projector
-- (rx01_accounting_outbox). Prisma 7 has no syntax for a partial index.
DROP INDEX "accounting_outbox_pending_idx";

-- Unsealed franchise audit rows only, for the sealer (rx34_franchise_hq_core).
-- Prisma 7 has no syntax for a partial index.
DROP INDEX "franchise_audit_logs_unsealed_idx";

-- At most one pending ownership transfer per outlet (rx35_outlet_lifecycle).
-- Prisma 7 has no syntax for a partial unique index.
DROP INDEX "franchise_invites_one_pending_transfer";

-- Orders that name a salesperson only, for the salesperson filter
-- (rx20_salesperson_commission). Prisma 7 has no syntax for a partial index.
DROP INDEX "orders_business_id_sales_staff_id_created_at_idx";

-- One supplier invoice number per supplier per financial year among held and
-- posted purchase bills (rx05_purchase_bills). Prisma 7 has no syntax for a
-- partial unique index.
DROP INDEX "purchase_bills_supplier_invoice_key";

-- One wallet spend and one voucher redemption per payment
-- (rx48_stored_value). Prisma 7 has no syntax for a partial unique index.
DROP INDEX "wallet_entries_one_spend_per_payment";

DROP INDEX "gift_voucher_entries_one_redeem_per_payment";

-- The voucher expiry sweep's partial index (rx48_stored_value).
DROP INDEX "gift_vouchers_active_expiry_idx";

-- A replacement voucher's same-business FK to the one it replaced
-- (rx48_stored_value); the model has no relation field for it.
ALTER TABLE "gift_vouchers" DROP CONSTRAINT "gift_vouchers_replaced_from_fkey";

-- One alteration ticket per charge line (rx49_alterations). Prisma 7 has no
-- syntax for a partial unique index.
DROP INDEX "alteration_tickets_one_per_charge_line";

-- alteration_tickets' SQL-only FKs to businesses and customers
-- (rx49_alterations); the model has no relation fields.
ALTER TABLE "alteration_tickets" DROP CONSTRAINT "alteration_tickets_business_id_fkey";

ALTER TABLE "alteration_tickets" DROP CONSTRAINT "alteration_tickets_customer_fkey";

-- One scheduled dues reminder per customer per week (rx69_dues_reminders).
-- Prisma 7 has no syntax for a partial unique index.
DROP INDEX "receivable_reminders_one_scheduled_per_week";

-- The dues reminder tables' SQL-only FKs (rx69_dues_reminders); the models
-- have no relation fields.
ALTER TABLE "customer_statement_links" DROP CONSTRAINT "customer_statement_links_business_id_fkey";

ALTER TABLE "customer_statement_links" DROP CONSTRAINT "customer_statement_links_customer_fkey";

ALTER TABLE "receivable_reminder_settings" DROP CONSTRAINT "receivable_reminder_settings_business_id_fkey";

ALTER TABLE "receivable_reminders" DROP CONSTRAINT "receivable_reminders_business_id_fkey";

ALTER TABLE "receivable_reminders" DROP CONSTRAINT "receivable_reminders_customer_fkey";

ALTER TABLE "receivable_reminders" DROP CONSTRAINT "receivable_reminders_link_id_fkey";

-- The estimate tables' SQL-only FKs (rx70_estimates); the models have no
-- relation fields.
ALTER TABLE "estimates" DROP CONSTRAINT "estimates_business_id_fkey";

ALTER TABLE "estimates" DROP CONSTRAINT "estimates_customer_fkey";

ALTER TABLE "estimates" DROP CONSTRAINT "estimates_converted_order_id_fkey";

ALTER TABLE "estimate_counters" DROP CONSTRAINT "estimate_counters_business_id_fkey";

ALTER TABLE "estimate_settings" DROP CONSTRAINT "estimate_settings_business_id_fkey";
