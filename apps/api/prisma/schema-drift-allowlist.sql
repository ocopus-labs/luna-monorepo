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

-- A replacement voucher's same-business FK to the one it replaced
-- (rx48_stored_value); the model has no relation field for it.
ALTER TABLE "gift_vouchers" DROP CONSTRAINT "gift_vouchers_replaced_from_fkey";

-- alteration_tickets' SQL-only FKs to businesses and customers
-- (rx49_alterations); the model has no relation fields.
ALTER TABLE "alteration_tickets" DROP CONSTRAINT "alteration_tickets_business_id_fkey";

ALTER TABLE "alteration_tickets" DROP CONSTRAINT "alteration_tickets_customer_fkey";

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

-- Partial indexes (a WHERE clause) are not listed: `prisma7 migrate diff`
-- (7.10) neither describes nor proposes dropping them, so an entry for one
-- only ever showed up as stale (F-6). They are still created by their
-- migrations: devices_one_hub_per_business (lan_hub),
-- outbox_events_pending_idx (outbox_pending_index),
-- accounting_outbox_pending_idx (rx01), franchise_audit_logs_unsealed_idx
-- (rx34), franchise_invites_one_pending_transfer (rx35),
-- orders_business_id_sales_staff_id_created_at_idx (rx20),
-- purchase_bills_supplier_invoice_key (rx05),
-- wallet_entries_one_spend_per_payment and
-- gift_voucher_entries_one_redeem_per_payment and
-- gift_vouchers_active_expiry_idx (rx48),
-- alteration_tickets_one_per_charge_line (rx49),
-- receivable_reminders_one_scheduled_per_week (rx69).

-- Offline sync (offline_sync, OFF-03a) and device PINs / offline grants
-- (OFF-02): tenant, device and user FKs with no Prisma relation fields, so
-- Business, Device and User carry no back-relations (F-6: these were missing
-- here, so the check failed on every migrated database).
ALTER TABLE "device_pin_users" DROP CONSTRAINT "device_pin_users_business_id_fkey";

ALTER TABLE "device_pin_users" DROP CONSTRAINT "device_pin_users_user_id_fkey";

ALTER TABLE "device_sync_state" DROP CONSTRAINT "device_sync_state_business_id_fkey";

ALTER TABLE "device_sync_state" DROP CONSTRAINT "device_sync_state_device_id_fkey";

ALTER TABLE "offline_grants" DROP CONSTRAINT "offline_grants_business_id_fkey";

ALTER TABLE "sync_command_failures" DROP CONSTRAINT "sync_command_failures_business_id_fkey";

ALTER TABLE "sync_commands" DROP CONSTRAINT "sync_commands_business_id_fkey";

ALTER TABLE "sync_commands" DROP CONSTRAINT "sync_commands_device_id_fkey";
