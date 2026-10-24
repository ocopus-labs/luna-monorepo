-- FND-1b: physical rename restaurants -> businesses, restaurant_id -> business_id
-- (foundations-plan §10 "Amendment to Phase 1"). Hand-authored; generated
-- from pos_test's catalog and from `prisma7 migrate diff --from-empty` of the
-- schema before and after, so every index/constraint ends on the name Prisma
-- gives the new schema and `db:check-drift` stays clean.
--
-- Metadata only: no row is rewritten, nothing is copied. Column, table,
-- index and constraint renames keep their OIDs, so foreign keys, CHECK
-- expressions, partial-index predicates, defaults and triggers follow
-- automatically. Function bodies are late-bound text and are recreated.
--
-- The audit hash functions (audit_log_row_hash, platform_audit_row_hash) are
-- NOT touched: they hash positional values, never column names, so every row
-- sealed before this migration still verifies after it.
--
-- STOP-THE-WORLD: API code from before this migration breaks the moment it
-- commits. Stop every API process first, restart PgBouncer (RECONNECT) after,
-- then start the new build. Runbook: docs/runbooks/fnd-1b-physical-rename.md.
-- Reverse: rollback.sql in this folder (rehearsed on pos_test).
--
-- NOT applied to staging/prod from this branch.

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $$
BEGIN
  IF to_regclass('public.restaurants') IS NULL OR to_regclass('public.businesses') IS NOT NULL THEN
    RAISE EXCEPTION 'FND-1b: expected table restaurants and no table businesses (already migrated?)';
  END IF;
END $$;

-- 1. The table.
ALTER TABLE "restaurants" RENAME TO "businesses";

-- 2. The tenant column on 119 tables.
ALTER TABLE "_inventory_backfill_report" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "accounting_exports" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "agent_consents" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "agent_sessions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "agent_tool_calls" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "agent_usage_daily" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "ai_allowance_ledger" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "ai_allowance_periods" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "analytics_daily" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "api_keys" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "appointments" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "audit_logs" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "auto_reorder_rules" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "billing_drifts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "business_feature_grants" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "business_reviews" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "business_users" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "campaign_recipients" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "campaigns" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "cash_drawer_sessions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "catalog_stock_state" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "change_log" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "coupon_redemptions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "coupons" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "customer_consent_events" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "customer_consents" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "customer_merges" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "customer_segments" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "customers" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "daily_summary_deliveries" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "data_subject_requests" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "deliveries" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "delivery_bands" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "delivery_drivers" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "delivery_feedback" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "delivery_zones" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "device_pairing_codes" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "device_pin_users" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "device_sync_state" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "device_tokens" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "devices" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "expense_categories" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "expenses" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "floor_areas" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "floor_fixtures" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "gst_note_counters" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "guest_push_subscriptions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "inventory_item_units" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "inventory_items" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "invoice_counters" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "kitchen_stations" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "leave_requests" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "loyalty_accounts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "loyalty_promotions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "loyalty_referrals" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "loyalty_tiers" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "loyalty_transactions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "manager_approval_requests" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "manager_approvals" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "manager_pins" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "marketing_send_counters" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "menu_item_reviews" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "menu_items" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "menu_revisions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "notice_deliveries" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "notification_logs" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "notification_recipients" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "offline_grants" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "order_day_counters" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "order_items_rel" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "orders" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "overtime_logs" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "payments" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "pending_gateway_attempts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "platform_audit_logs" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "platform_invoices" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "production_batches" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "purchase_order_items" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "purchase_orders" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "purchase_receipt_lines" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "purchase_receipts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "push_subscription_businesses" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "qr_blocks" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "receipt_deliveries" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "recipe_lines" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "recipes" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "refunds" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "reservations" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "resources" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sales_daily" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sales_daily_days" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sales_daily_events" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sales_daily_items" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sales_forecasts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "saved_reports" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "security_incident_notices" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "service_requests" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "shift_templates" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "shifts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "staff_commissions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "staff_favorites" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "staff_shifts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "stock_count_lines" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "stock_counts" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "stock_transactions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "subscription_mrr_events" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "subscription_payments" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "subscription_refunds" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "subscriptions" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "suppliers" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sync_command_failures" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "sync_commands" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "tables" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "tax_settings_history" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "team_invitations" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "trial_grants" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "usage_records" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "waitlist_entries" RENAME COLUMN "restaurant_id" TO "business_id";
ALTER TABLE "webhook_events" RENAME COLUMN "restaurant_id" TO "business_id";

-- 3. Indexes and constraints Prisma models: renamed to Prisma's default name
--    for the new schema (313 names; 6 of them re-truncate at 63 chars).
DO $$
DECLARE
  m RECORD;
  v_table TEXT;
BEGIN
  FOR m IN SELECT * FROM (VALUES
    ('restaurants_pkey', 'businesses_pkey'),
    ('restaurants_slug_key', 'businesses_slug_key'),
    ('restaurants_owner_id_idx', 'businesses_owner_id_idx'),
    ('restaurants_slug_idx', 'businesses_slug_idx'),
    ('restaurants_type_idx', 'businesses_type_idx'),
    ('restaurants_status_idx', 'businesses_status_idx'),
    ('restaurants_created_at_idx', 'businesses_created_at_idx'),
    ('restaurants_created_at_id_idx', 'businesses_created_at_id_idx'),
    ('restaurants_franchise_id_idx', 'businesses_franchise_id_idx'),
    ('business_users_restaurant_id_idx', 'business_users_business_id_idx'),
    ('business_users_user_id_restaurant_id_status_idx', 'business_users_user_id_business_id_status_idx'),
    ('business_users_restaurant_id_user_id_key', 'business_users_business_id_user_id_key'),
    ('manager_pins_restaurant_id_idx', 'manager_pins_business_id_idx'),
    ('team_invitations_restaurant_id_status_idx', 'team_invitations_business_id_status_idx'),
    ('manager_approvals_restaurant_id_created_at_idx', 'manager_approvals_business_id_created_at_idx'),
    ('manager_approval_requests_restaurant_id_status_expires_at_idx', 'manager_approval_requests_business_id_status_expires_at_idx'),
    ('manager_approval_requests_restaurant_id_requested_by_user_i_idx', 'manager_approval_requests_business_id_requested_by_user_id__idx'),
    ('menu_items_restaurant_id_idx', 'menu_items_business_id_idx'),
    ('change_log_restaurant_id_xid_id_idx', 'change_log_business_id_xid_id_idx'),
    ('tax_settings_history_restaurant_id_effective_at_idx', 'tax_settings_history_business_id_effective_at_idx'),
    ('inventory_items_restaurant_id_idx', 'inventory_items_business_id_idx'),
    ('inventory_items_restaurant_id_sku_key', 'inventory_items_business_id_sku_key'),
    ('inventory_items_restaurant_id_id_key', 'inventory_items_business_id_id_key'),
    ('inventory_item_units_restaurant_id_inventory_item_id_idx', 'inventory_item_units_business_id_inventory_item_id_idx'),
    ('recipes_restaurant_id_menu_item_id_idx', 'recipes_business_id_menu_item_id_idx'),
    ('recipes_restaurant_id_option_id_idx', 'recipes_business_id_option_id_idx'),
    ('recipes_restaurant_id_id_key', 'recipes_business_id_id_key'),
    ('recipe_lines_restaurant_id_inventory_item_id_idx', 'recipe_lines_business_id_inventory_item_id_idx'),
    ('stock_counts_restaurant_id_status_started_at_idx', 'stock_counts_business_id_status_started_at_idx'),
    ('stock_counts_restaurant_id_id_key', 'stock_counts_business_id_id_key'),
    ('stock_counts_restaurant_id_number_key', 'stock_counts_business_id_number_key'),
    ('stock_counts_restaurant_id_idempotency_key_key', 'stock_counts_business_id_idempotency_key_key'),
    ('stock_count_lines_restaurant_id_inventory_item_id_idx', 'stock_count_lines_business_id_inventory_item_id_idx'),
    ('stock_transactions_restaurant_id_idx', 'stock_transactions_business_id_idx'),
    ('stock_transactions_restaurant_id_order_id_order_line_id_inv_idx', 'stock_transactions_business_id_order_id_order_line_id_inven_idx'),
    ('stock_transactions_restaurant_id_order_line_id_idx', 'stock_transactions_business_id_order_line_id_idx'),
    ('stock_transactions_restaurant_id_kind_performed_at_idx', 'stock_transactions_business_id_kind_performed_at_idx'),
    ('customers_restaurant_id_status_idx', 'customers_business_id_status_idx'),
    ('customers_restaurant_id_created_at_idx', 'customers_business_id_created_at_idx'),
    ('customers_restaurant_id_email_index_idx', 'customers_business_id_email_index_idx'),
    ('customers_restaurant_id_id_key', 'customers_business_id_id_key'),
    ('customers_restaurant_id_phone_index_key', 'customers_business_id_phone_index_key'),
    ('customer_consents_restaurant_id_channel_purpose_state_idx', 'customer_consents_business_id_channel_purpose_state_idx'),
    ('customer_consents_restaurant_id_customer_id_channel_purpose_key', 'customer_consents_business_id_customer_id_channel_purpose_key'),
    ('customer_consent_events_restaurant_id_customer_id_created_a_idx', 'customer_consent_events_business_id_customer_id_created_at_idx'),
    ('customer_merges_restaurant_id_survivor_id_idx', 'customer_merges_business_id_survivor_id_idx'),
    ('customer_merges_restaurant_id_idempotency_key_key', 'customer_merges_business_id_idempotency_key_key'),
    ('coupons_restaurant_id_idx', 'coupons_business_id_idx'),
    ('coupons_restaurant_id_code_key', 'coupons_business_id_code_key'),
    ('coupon_redemptions_restaurant_id_end_customer_id_idx', 'coupon_redemptions_business_id_end_customer_id_idx'),
    ('coupon_redemptions_restaurant_id_customer_id_idx', 'coupon_redemptions_business_id_customer_id_idx'),
    ('menu_item_reviews_restaurant_id_menu_item_id_idx', 'menu_item_reviews_business_id_menu_item_id_idx'),
    ('menu_item_reviews_restaurant_id_menu_item_id_end_customer_i_key', 'menu_item_reviews_business_id_menu_item_id_end_customer_id_key'),
    ('business_reviews_restaurant_id_created_at_idx', 'business_reviews_business_id_created_at_idx'),
    ('business_reviews_restaurant_id_visibility_hidden_at_idx', 'business_reviews_business_id_visibility_hidden_at_idx'),
    ('delivery_feedback_restaurant_id_created_at_idx', 'delivery_feedback_business_id_created_at_idx'),
    ('guest_push_subscriptions_restaurant_id_order_id_idx', 'guest_push_subscriptions_business_id_order_id_idx'),
    ('orders_restaurant_id_created_at_idx', 'orders_business_id_created_at_idx'),
    ('orders_restaurant_id_customer_id_status_idx', 'orders_business_id_customer_id_status_idx'),
    ('orders_restaurant_id_status_created_at_idx', 'orders_business_id_status_created_at_idx'),
    ('orders_restaurant_id_payment_status_created_at_idx', 'orders_business_id_payment_status_created_at_idx'),
    ('orders_restaurant_id_status_payment_status_idx', 'orders_business_id_status_payment_status_idx'),
    ('orders_restaurant_id_deleted_at_created_at_idx', 'orders_business_id_deleted_at_created_at_idx'),
    ('orders_restaurant_id_actual_completion_time_idx', 'orders_business_id_actual_completion_time_idx'),
    ('orders_restaurant_id_qr_device_hash_idx', 'orders_business_id_qr_device_hash_idx'),
    ('orders_restaurant_id_invoiced_at_idx', 'orders_business_id_invoiced_at_idx'),
    ('orders_restaurant_id_supplied_at_idx', 'orders_business_id_supplied_at_idx'),
    ('orders_restaurant_id_offline_ref_idx', 'orders_business_id_offline_ref_idx'),
    ('orders_restaurant_id_idempotency_key_key', 'orders_business_id_idempotency_key_key'),
    ('orders_restaurant_id_invoice_number_key', 'orders_business_id_invoice_number_key'),
    ('orders_restaurant_id_business_day_daily_number_key', 'orders_business_id_business_day_daily_number_key'),
    ('orders_restaurant_id_channel_external_order_id_key', 'orders_business_id_channel_external_order_id_key'),
    ('qr_blocks_restaurant_id_expires_at_idx', 'qr_blocks_business_id_expires_at_idx'),
    ('qr_blocks_restaurant_id_kind_value_hash_key', 'qr_blocks_business_id_kind_value_hash_key'),
    ('service_requests_restaurant_id_status_created_at_idx', 'service_requests_business_id_status_created_at_idx'),
    ('service_requests_restaurant_id_table_id_created_at_idx', 'service_requests_business_id_table_id_created_at_idx'),
    ('pending_gateway_attempts_restaurant_id_reference_idx', 'pending_gateway_attempts_business_id_reference_idx'),
    ('order_items_rel_restaurant_id_menu_item_id_idx', 'order_items_rel_business_id_menu_item_id_idx'),
    ('order_items_rel_restaurant_id_status_idx', 'order_items_rel_business_id_status_idx'),
    ('payments_restaurant_id_created_at_idx', 'payments_business_id_created_at_idx'),
    ('payments_restaurant_id_status_idx', 'payments_business_id_status_idx'),
    ('payments_restaurant_id_verification_idx', 'payments_business_id_verification_idx'),
    ('payments_restaurant_id_idempotency_key_key', 'payments_business_id_idempotency_key_key'),
    ('refunds_restaurant_id_idx', 'refunds_business_id_idx'),
    ('refunds_restaurant_id_status_refunded_at_idx', 'refunds_business_id_status_refunded_at_idx'),
    ('refunds_restaurant_id_idempotency_key_key', 'refunds_business_id_idempotency_key_key'),
    ('refunds_restaurant_id_client_key_key', 'refunds_business_id_client_key_key'),
    ('refunds_restaurant_id_credit_note_number_key', 'refunds_business_id_credit_note_number_key'),
    ('tables_restaurant_id_idx', 'tables_business_id_idx'),
    ('tables_restaurant_id_area_id_idx', 'tables_business_id_area_id_idx'),
    ('tables_restaurant_id_table_number_key', 'tables_business_id_table_number_key'),
    ('floor_areas_restaurant_id_sort_order_idx', 'floor_areas_business_id_sort_order_idx'),
    ('floor_areas_restaurant_id_name_key', 'floor_areas_business_id_name_key'),
    ('floor_fixtures_restaurant_id_area_id_idx', 'floor_fixtures_business_id_area_id_idx'),
    ('cash_drawer_sessions_restaurant_id_status_idx', 'cash_drawer_sessions_business_id_status_idx'),
    ('cash_drawer_sessions_restaurant_id_opened_at_idx', 'cash_drawer_sessions_business_id_opened_at_idx'),
    ('staff_shifts_restaurant_id_user_id_status_idx', 'staff_shifts_business_id_user_id_status_idx'),
    ('staff_shifts_restaurant_id_clock_in_at_idx', 'staff_shifts_business_id_clock_in_at_idx'),
    ('kitchen_stations_restaurant_id_is_active_idx', 'kitchen_stations_business_id_is_active_idx'),
    ('kitchen_stations_restaurant_id_name_key', 'kitchen_stations_business_id_name_key'),
    ('staff_favorites_user_id_restaurant_id_idx', 'staff_favorites_user_id_business_id_idx'),
    ('staff_favorites_user_id_restaurant_id_menu_item_id_key', 'staff_favorites_user_id_business_id_menu_item_id_key'),
    ('reservations_restaurant_id_reservation_date_idx', 'reservations_business_id_reservation_date_idx'),
    ('reservations_restaurant_id_source_status_idx', 'reservations_business_id_source_status_idx'),
    ('reservations_restaurant_id_status_idx', 'reservations_business_id_status_idx'),
    ('reservations_restaurant_id_reservation_date_status_idx', 'reservations_business_id_reservation_date_status_idx'),
    ('reservations_restaurant_id_phone_index_idx', 'reservations_business_id_phone_index_idx'),
    ('appointments_restaurant_id_block_start_at_idx', 'appointments_business_id_block_start_at_idx'),
    ('appointments_restaurant_id_staff_id_block_start_at_idx', 'appointments_business_id_staff_id_block_start_at_idx'),
    ('appointments_restaurant_id_resource_id_block_start_at_idx', 'appointments_business_id_resource_id_block_start_at_idx'),
    ('appointments_restaurant_id_status_idx', 'appointments_business_id_status_idx'),
    ('resources_restaurant_id_status_idx', 'resources_business_id_status_idx'),
    ('resources_restaurant_id_name_key', 'resources_business_id_name_key'),
    ('staff_commissions_restaurant_id_business_user_id_earned_at_idx', 'staff_commissions_business_id_business_user_id_earned_at_idx'),
    ('staff_commissions_restaurant_id_earned_at_idx', 'staff_commissions_business_id_earned_at_idx'),
    ('analytics_daily_restaurant_id_date_idx', 'analytics_daily_business_id_date_idx'),
    ('analytics_daily_restaurant_id_date_key', 'analytics_daily_business_id_date_key'),
    ('sales_daily_events_restaurant_id_business_day_idx', 'sales_daily_events_business_id_business_day_idx'),
    ('expense_categories_restaurant_id_idx', 'expense_categories_business_id_idx'),
    ('expenses_restaurant_id_expense_date_idx', 'expenses_business_id_expense_date_idx'),
    ('expenses_restaurant_id_status_expense_date_idx', 'expenses_business_id_status_expense_date_idx'),
    ('expenses_restaurant_id_category_id_expense_date_idx', 'expenses_business_id_category_id_expense_date_idx'),
    ('audit_logs_restaurant_id_created_at_idx', 'audit_logs_business_id_created_at_idx'),
    ('audit_logs_restaurant_id_chain_seq_key', 'audit_logs_business_id_chain_seq_key'),
    ('devices_restaurant_id_revoked_at_idx', 'devices_business_id_revoked_at_idx'),
    ('devices_restaurant_id_series_code_key', 'devices_business_id_series_code_key'),
    ('device_pin_users_restaurant_id_user_id_idx', 'device_pin_users_business_id_user_id_idx'),
    ('offline_grants_restaurant_id_device_id_issued_at_idx', 'offline_grants_business_id_device_id_issued_at_idx'),
    ('device_sync_state_restaurant_id_idx', 'device_sync_state_business_id_idx'),
    ('device_pairing_codes_restaurant_id_expires_at_idx', 'device_pairing_codes_business_id_expires_at_idx'),
    ('invoice_counters_restaurant_id_idx', 'invoice_counters_business_id_idx'),
    ('invoice_counters_restaurant_id_financial_year_key', 'invoice_counters_business_id_financial_year_key'),
    ('loyalty_accounts_restaurant_id_idx', 'loyalty_accounts_business_id_idx'),
    ('loyalty_transactions_restaurant_id_created_at_idx', 'loyalty_transactions_business_id_created_at_idx'),
    ('loyalty_tiers_restaurant_id_sort_order_idx', 'loyalty_tiers_business_id_sort_order_idx'),
    ('loyalty_referrals_restaurant_id_idx', 'loyalty_referrals_business_id_idx'),
    ('loyalty_referrals_restaurant_id_referred_customer_id_key', 'loyalty_referrals_business_id_referred_customer_id_key'),
    ('loyalty_promotions_restaurant_id_active_idx', 'loyalty_promotions_business_id_active_idx'),
    ('subscriptions_restaurant_id_status_idx', 'subscriptions_business_id_status_idx'),
    ('usage_records_restaurant_id_period_start_key', 'usage_records_business_id_period_start_key'),
    ('trial_grants_restaurant_id_idx', 'trial_grants_business_id_idx'),
    ('business_feature_grants_restaurant_id_idx', 'business_feature_grants_business_id_idx'),
    ('business_feature_grants_restaurant_id_slug_source_key', 'business_feature_grants_business_id_slug_source_key'),
    ('subscription_payments_restaurant_id_paid_at_idx', 'subscription_payments_business_id_paid_at_idx'),
    ('subscription_refunds_restaurant_id_refunded_at_idx', 'subscription_refunds_business_id_refunded_at_idx'),
    ('platform_invoices_restaurant_id_issued_at_idx', 'platform_invoices_business_id_issued_at_idx'),
    ('subscription_mrr_events_restaurant_id_occurred_at_idx', 'subscription_mrr_events_business_id_occurred_at_idx'),
    ('platform_audit_logs_restaurant_id_created_at_idx', 'platform_audit_logs_business_id_created_at_idx'),
    ('billing_drifts_restaurant_id_idx', 'billing_drifts_business_id_idx'),
    ('webhook_events_restaurant_id_idx', 'webhook_events_business_id_idx'),
    ('api_keys_restaurant_id_idx', 'api_keys_business_id_idx'),
    ('agent_sessions_restaurant_id_user_id_archived_deleted_at_pi_idx', 'agent_sessions_business_id_user_id_archived_deleted_at_pinn_idx'),
    ('agent_sessions_restaurant_id_user_id_last_message_at_idx', 'agent_sessions_business_id_user_id_last_message_at_idx'),
    ('agent_tool_calls_restaurant_id_created_at_idx', 'agent_tool_calls_business_id_created_at_idx'),
    ('agent_tool_calls_restaurant_id_required_approval_created_at_idx', 'agent_tool_calls_business_id_required_approval_created_at_idx'),
    ('agent_consents_restaurant_id_idx', 'agent_consents_business_id_idx'),
    ('agent_consents_user_id_restaurant_id_version_key', 'agent_consents_user_id_business_id_version_key'),
    ('agent_usage_daily_restaurant_id_date_idx', 'agent_usage_daily_business_id_date_idx'),
    ('agent_usage_daily_restaurant_id_user_id_date_key', 'agent_usage_daily_business_id_user_id_date_key'),
    ('ai_allowance_periods_restaurant_id_period_key_key', 'ai_allowance_periods_business_id_period_key_key'),
    ('ai_allowance_ledger_restaurant_id_period_key_created_at_idx', 'ai_allowance_ledger_business_id_period_key_created_at_idx'),
    ('device_tokens_restaurant_id_idx', 'device_tokens_business_id_idx'),
    ('push_subscription_businesses_restaurant_id_idx', 'push_subscription_businesses_business_id_idx'),
    ('notification_logs_restaurant_id_type_idx', 'notification_logs_business_id_type_idx'),
    ('notification_logs_restaurant_id_status_idx', 'notification_logs_business_id_status_idx'),
    ('notification_recipients_restaurant_id_status_idx', 'notification_recipients_business_id_status_idx'),
    ('notification_recipients_restaurant_id_channel_address_hash_key', 'notification_recipients_business_id_channel_address_hash_key'),
    ('daily_summary_deliveries_restaurant_id_business_day_idx', 'daily_summary_deliveries_business_id_business_day_idx'),
    ('receipt_deliveries_restaurant_id_order_id_idx', 'receipt_deliveries_business_id_order_id_idx'),
    ('shift_templates_restaurant_id_idx', 'shift_templates_business_id_idx'),
    ('shifts_restaurant_id_date_idx', 'shifts_business_id_date_idx'),
    ('shifts_restaurant_id_business_user_id_date_idx', 'shifts_business_id_business_user_id_date_idx'),
    ('leave_requests_restaurant_id_status_idx', 'leave_requests_business_id_status_idx'),
    ('overtime_logs_restaurant_id_idx', 'overtime_logs_business_id_idx'),
    ('waitlist_entries_restaurant_id_status_idx', 'waitlist_entries_business_id_status_idx'),
    ('waitlist_entries_restaurant_id_position_idx', 'waitlist_entries_business_id_position_idx'),
    ('waitlist_entries_restaurant_id_phone_index_idx', 'waitlist_entries_business_id_phone_index_idx'),
    ('delivery_drivers_restaurant_id_status_idx', 'delivery_drivers_business_id_status_idx'),
    ('delivery_zones_restaurant_id_idx', 'delivery_zones_business_id_idx'),
    ('delivery_bands_restaurant_id_sort_idx', 'delivery_bands_business_id_sort_idx'),
    ('deliveries_restaurant_id_status_idx', 'deliveries_business_id_status_idx'),
    ('purchase_orders_restaurant_id_status_idx', 'purchase_orders_business_id_status_idx'),
    ('purchase_orders_restaurant_id_supplier_id_idx', 'purchase_orders_business_id_supplier_id_idx'),
    ('purchase_orders_restaurant_id_id_key', 'purchase_orders_business_id_id_key'),
    ('purchase_orders_restaurant_id_number_key', 'purchase_orders_business_id_number_key'),
    ('purchase_orders_restaurant_id_order_number_key', 'purchase_orders_business_id_order_number_key'),
    ('purchase_orders_restaurant_id_idempotency_key_key', 'purchase_orders_business_id_idempotency_key_key'),
    ('purchase_order_items_restaurant_id_inventory_item_id_idx', 'purchase_order_items_business_id_inventory_item_id_idx'),
    ('purchase_order_items_restaurant_id_id_key', 'purchase_order_items_business_id_id_key'),
    ('purchase_receipts_restaurant_id_purchase_order_id_idx', 'purchase_receipts_business_id_purchase_order_id_idx'),
    ('purchase_receipts_restaurant_id_id_key', 'purchase_receipts_business_id_id_key'),
    ('purchase_receipt_lines_restaurant_id_receipt_id_idx', 'purchase_receipt_lines_business_id_receipt_id_idx'),
    ('purchase_receipt_lines_restaurant_id_purchase_order_item_id_idx', 'purchase_receipt_lines_business_id_purchase_order_item_id_idx'),
    ('suppliers_restaurant_id_status_idx', 'suppliers_business_id_status_idx'),
    ('suppliers_restaurant_id_id_key', 'suppliers_business_id_id_key'),
    ('suppliers_restaurant_id_name_key_key', 'suppliers_business_id_name_key_key'),
    ('production_batches_restaurant_id_prep_item_id_produced_at_idx', 'production_batches_business_id_prep_item_id_produced_at_idx'),
    ('production_batches_restaurant_id_idempotency_key_key', 'production_batches_business_id_idempotency_key_key'),
    ('auto_reorder_rules_restaurant_id_inventory_item_id_key', 'auto_reorder_rules_business_id_inventory_item_id_key'),
    ('accounting_exports_restaurant_id_created_at_idx', 'accounting_exports_business_id_created_at_idx'),
    ('customer_segments_restaurant_id_idx', 'customer_segments_business_id_idx'),
    ('campaigns_restaurant_id_status_idx', 'campaigns_business_id_status_idx'),
    ('campaign_recipients_restaurant_id_customer_id_sent_at_idx', 'campaign_recipients_business_id_customer_id_sent_at_idx'),
    ('saved_reports_restaurant_id_idx', 'saved_reports_business_id_idx'),
    ('sales_forecasts_restaurant_id_date_idx', 'sales_forecasts_business_id_date_idx'),
    ('sales_forecasts_restaurant_id_date_key', 'sales_forecasts_business_id_date_key'),
    ('data_subject_requests_restaurant_id_created_at_idx', 'data_subject_requests_business_id_created_at_idx'),
    ('restaurants_owner_id_fkey', 'businesses_owner_id_fkey'),
    ('restaurants_franchise_id_fkey', 'businesses_franchise_id_fkey'),
    ('business_users_restaurant_id_fkey', 'business_users_business_id_fkey'),
    ('manager_pins_restaurant_id_fkey', 'manager_pins_business_id_fkey'),
    ('team_invitations_restaurant_id_fkey', 'team_invitations_business_id_fkey'),
    ('manager_approvals_restaurant_id_fkey', 'manager_approvals_business_id_fkey'),
    ('manager_approval_requests_restaurant_id_fkey', 'manager_approval_requests_business_id_fkey'),
    ('menu_items_restaurant_id_fkey', 'menu_items_business_id_fkey'),
    ('menu_revisions_restaurant_id_fkey', 'menu_revisions_business_id_fkey'),
    ('tax_settings_history_restaurant_id_fkey', 'tax_settings_history_business_id_fkey'),
    ('inventory_items_restaurant_id_fkey', 'inventory_items_business_id_fkey'),
    ('inventory_item_units_restaurant_id_inventory_item_id_fkey', 'inventory_item_units_business_id_inventory_item_id_fkey'),
    ('recipes_restaurant_id_fkey', 'recipes_business_id_fkey'),
    ('recipe_lines_restaurant_id_recipe_id_fkey', 'recipe_lines_business_id_recipe_id_fkey'),
    ('recipe_lines_restaurant_id_inventory_item_id_fkey', 'recipe_lines_business_id_inventory_item_id_fkey'),
    ('stock_counts_restaurant_id_fkey', 'stock_counts_business_id_fkey'),
    ('stock_count_lines_restaurant_id_count_id_fkey', 'stock_count_lines_business_id_count_id_fkey'),
    ('stock_count_lines_restaurant_id_inventory_item_id_fkey', 'stock_count_lines_business_id_inventory_item_id_fkey'),
    ('stock_transactions_restaurant_id_fkey', 'stock_transactions_business_id_fkey'),
    ('customers_restaurant_id_fkey', 'customers_business_id_fkey'),
    ('customer_consents_restaurant_id_customer_id_fkey', 'customer_consents_business_id_customer_id_fkey'),
    ('customer_consent_events_restaurant_id_customer_id_fkey', 'customer_consent_events_business_id_customer_id_fkey'),
    ('customer_merges_restaurant_id_fkey', 'customer_merges_business_id_fkey'),
    ('coupons_restaurant_id_fkey', 'coupons_business_id_fkey'),
    ('menu_item_reviews_restaurant_id_fkey', 'menu_item_reviews_business_id_fkey'),
    ('business_reviews_restaurant_id_fkey', 'business_reviews_business_id_fkey'),
    ('delivery_feedback_restaurant_id_fkey', 'delivery_feedback_business_id_fkey'),
    ('guest_push_subscriptions_restaurant_id_fkey', 'guest_push_subscriptions_business_id_fkey'),
    ('orders_restaurant_id_fkey', 'orders_business_id_fkey'),
    ('qr_blocks_restaurant_id_fkey', 'qr_blocks_business_id_fkey'),
    ('pending_gateway_attempts_restaurant_id_fkey', 'pending_gateway_attempts_business_id_fkey'),
    ('payments_restaurant_id_fkey', 'payments_business_id_fkey'),
    ('refunds_restaurant_id_fkey', 'refunds_business_id_fkey'),
    ('tables_restaurant_id_fkey', 'tables_business_id_fkey'),
    ('floor_areas_restaurant_id_fkey', 'floor_areas_business_id_fkey'),
    ('floor_fixtures_restaurant_id_fkey', 'floor_fixtures_business_id_fkey'),
    ('cash_drawer_sessions_restaurant_id_fkey', 'cash_drawer_sessions_business_id_fkey'),
    ('staff_shifts_restaurant_id_fkey', 'staff_shifts_business_id_fkey'),
    ('kitchen_stations_restaurant_id_fkey', 'kitchen_stations_business_id_fkey'),
    ('staff_favorites_restaurant_id_fkey', 'staff_favorites_business_id_fkey'),
    ('reservations_restaurant_id_fkey', 'reservations_business_id_fkey'),
    ('appointments_restaurant_id_fkey', 'appointments_business_id_fkey'),
    ('resources_restaurant_id_fkey', 'resources_business_id_fkey'),
    ('staff_commissions_restaurant_id_fkey', 'staff_commissions_business_id_fkey'),
    ('analytics_daily_restaurant_id_fkey', 'analytics_daily_business_id_fkey'),
    ('sales_daily_restaurant_id_fkey', 'sales_daily_business_id_fkey'),
    ('sales_daily_items_restaurant_id_fkey', 'sales_daily_items_business_id_fkey'),
    ('sales_daily_days_restaurant_id_fkey', 'sales_daily_days_business_id_fkey'),
    ('sales_daily_events_restaurant_id_fkey', 'sales_daily_events_business_id_fkey'),
    ('expense_categories_restaurant_id_fkey', 'expense_categories_business_id_fkey'),
    ('expenses_restaurant_id_fkey', 'expenses_business_id_fkey'),
    ('audit_logs_restaurant_id_fkey', 'audit_logs_business_id_fkey'),
    ('invoice_counters_restaurant_id_fkey', 'invoice_counters_business_id_fkey'),
    ('gst_note_counters_restaurant_id_fkey', 'gst_note_counters_business_id_fkey'),
    ('order_day_counters_restaurant_id_fkey', 'order_day_counters_business_id_fkey'),
    ('loyalty_accounts_restaurant_id_fkey', 'loyalty_accounts_business_id_fkey'),
    ('loyalty_tiers_restaurant_id_fkey', 'loyalty_tiers_business_id_fkey'),
    ('loyalty_referrals_restaurant_id_fkey', 'loyalty_referrals_business_id_fkey'),
    ('loyalty_promotions_restaurant_id_fkey', 'loyalty_promotions_business_id_fkey'),
    ('subscriptions_restaurant_id_fkey', 'subscriptions_business_id_fkey'),
    ('usage_records_restaurant_id_fkey', 'usage_records_business_id_fkey'),
    ('trial_grants_restaurant_id_fkey', 'trial_grants_business_id_fkey'),
    ('business_feature_grants_restaurant_id_fkey', 'business_feature_grants_business_id_fkey'),
    ('subscription_payments_restaurant_id_fkey', 'subscription_payments_business_id_fkey'),
    ('platform_invoices_restaurant_id_fkey', 'platform_invoices_business_id_fkey'),
    ('subscription_mrr_events_restaurant_id_fkey', 'subscription_mrr_events_business_id_fkey'),
    ('api_keys_restaurant_id_fkey', 'api_keys_business_id_fkey'),
    ('agent_sessions_restaurant_id_fkey', 'agent_sessions_business_id_fkey'),
    ('agent_tool_calls_restaurant_id_fkey', 'agent_tool_calls_business_id_fkey'),
    ('agent_consents_restaurant_id_fkey', 'agent_consents_business_id_fkey'),
    ('agent_usage_daily_restaurant_id_fkey', 'agent_usage_daily_business_id_fkey'),
    ('ai_allowance_periods_restaurant_id_fkey', 'ai_allowance_periods_business_id_fkey'),
    ('ai_allowance_ledger_restaurant_id_fkey', 'ai_allowance_ledger_business_id_fkey'),
    ('device_tokens_restaurant_id_fkey', 'device_tokens_business_id_fkey'),
    ('notification_logs_restaurant_id_fkey', 'notification_logs_business_id_fkey'),
    ('notification_recipients_restaurant_id_fkey', 'notification_recipients_business_id_fkey'),
    ('daily_summary_deliveries_restaurant_id_fkey', 'daily_summary_deliveries_business_id_fkey'),
    ('receipt_deliveries_restaurant_id_fkey', 'receipt_deliveries_business_id_fkey'),
    ('shift_templates_restaurant_id_fkey', 'shift_templates_business_id_fkey'),
    ('shifts_restaurant_id_fkey', 'shifts_business_id_fkey'),
    ('leave_requests_restaurant_id_fkey', 'leave_requests_business_id_fkey'),
    ('overtime_logs_restaurant_id_fkey', 'overtime_logs_business_id_fkey'),
    ('waitlist_entries_restaurant_id_fkey', 'waitlist_entries_business_id_fkey'),
    ('delivery_drivers_restaurant_id_fkey', 'delivery_drivers_business_id_fkey'),
    ('delivery_zones_restaurant_id_fkey', 'delivery_zones_business_id_fkey'),
    ('delivery_bands_restaurant_id_fkey', 'delivery_bands_business_id_fkey'),
    ('deliveries_restaurant_id_fkey', 'deliveries_business_id_fkey'),
    ('purchase_orders_restaurant_id_fkey', 'purchase_orders_business_id_fkey'),
    ('purchase_orders_restaurant_id_supplier_id_fkey', 'purchase_orders_business_id_supplier_id_fkey'),
    ('purchase_order_items_restaurant_id_purchase_order_id_fkey', 'purchase_order_items_business_id_purchase_order_id_fkey'),
    ('purchase_order_items_restaurant_id_inventory_item_id_fkey', 'purchase_order_items_business_id_inventory_item_id_fkey'),
    ('purchase_receipts_restaurant_id_purchase_order_id_fkey', 'purchase_receipts_business_id_purchase_order_id_fkey'),
    ('purchase_receipt_lines_restaurant_id_receipt_id_fkey', 'purchase_receipt_lines_business_id_receipt_id_fkey'),
    ('purchase_receipt_lines_restaurant_id_purchase_order_item_i_fkey', 'purchase_receipt_lines_business_id_purchase_order_item_id_fkey'),
    ('purchase_receipt_lines_restaurant_id_inventory_item_id_fkey', 'purchase_receipt_lines_business_id_inventory_item_id_fkey'),
    ('suppliers_restaurant_id_fkey', 'suppliers_business_id_fkey'),
    ('production_batches_restaurant_id_prep_item_id_fkey', 'production_batches_business_id_prep_item_id_fkey'),
    ('auto_reorder_rules_restaurant_id_fkey', 'auto_reorder_rules_business_id_fkey'),
    ('auto_reorder_rules_restaurant_id_supplier_id_fkey', 'auto_reorder_rules_business_id_supplier_id_fkey'),
    ('accounting_exports_restaurant_id_fkey', 'accounting_exports_business_id_fkey'),
    ('customer_segments_restaurant_id_fkey', 'customer_segments_business_id_fkey'),
    ('campaigns_restaurant_id_fkey', 'campaigns_business_id_fkey'),
    ('marketing_send_counters_restaurant_id_fkey', 'marketing_send_counters_business_id_fkey'),
    ('saved_reports_restaurant_id_fkey', 'saved_reports_business_id_fkey'),
    ('sales_forecasts_restaurant_id_fkey', 'sales_forecasts_business_id_fkey'),
    ('data_subject_requests_restaurant_id_fkey', 'data_subject_requests_business_id_fkey')
  ) AS t(old_name, new_name)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public' AND c.relkind IN ('i', 'I') AND c.relname = m.old_name) THEN
      -- An index; renaming it also renames the PK/UNIQUE constraint it backs.
      EXECUTE format('ALTER INDEX %I RENAME TO %I', m.old_name, m.new_name);
    ELSE
      SELECT cl.relname INTO v_table
      FROM pg_constraint co
      JOIN pg_class cl ON cl.oid = co.conrelid
      JOIN pg_namespace n ON n.oid = co.connamespace
      WHERE n.nspname = 'public' AND co.conname = m.old_name
      LIMIT 1;
      IF v_table IS NOT NULL THEN
        EXECUTE format('ALTER TABLE %I RENAME CONSTRAINT %I TO %I', v_table, m.old_name, m.new_name);
      END IF;
      v_table := NULL;
    END IF;
  END LOOP;
END $$;

-- 4. Everything else that carries the old name (SQL-only FKs and indexes,
--    CHECKs, NOT NULL constraints, names that drifted on old databases).
DO $$
DECLARE
  r RECORD;
  v_new TEXT;
BEGIN
  -- Indexes first (an index rename carries its PK/UNIQUE/EXCLUDE constraint).
  FOR r IN
    SELECT c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('i', 'I')
      AND (c.relname ~ '(^|_)restaurant_id(_|$)' OR c.relname ~ '^restaurants_')
  LOOP
    v_new := regexp_replace(regexp_replace(r.name, '(^|_)restaurant_id(?=_|$)', '\1business_id', 'g'), '^restaurants_', 'businesses_');
    EXECUTE format('ALTER INDEX %I RENAME TO %I', r.name, v_new);
  END LOOP;
  -- Then constraints without an index of their own (FK, CHECK, NOT NULL, trigger).
  FOR r IN
    SELECT co.conname AS name, cl.relname AS tbl
    FROM pg_constraint co
    JOIN pg_class cl ON cl.oid = co.conrelid
    JOIN pg_namespace n ON n.oid = co.connamespace
    WHERE n.nspname = 'public' AND co.contype IN ('f', 'c', 'n', 't')
      AND (co.conname ~ '(^|_)restaurant_id(_|$)' OR co.conname ~ '^restaurants_')
  LOOP
    v_new := regexp_replace(regexp_replace(r.name, '(^|_)restaurant_id(?=_|$)', '\1business_id', 'g'), '^restaurants_', 'businesses_');
    EXECUTE format('ALTER TABLE %I RENAME CONSTRAINT %I TO %I', r.tbl, r.name, v_new);
  END LOOP;
END $$;

-- 5. The change-feed trigger on the table itself.
ALTER TRIGGER "change_log_restaurants_settings" ON "businesses" RENAME TO "change_log_businesses_settings";

-- 6. Functions whose bodies name the column (11): change feed and audit chain.
--    Signatures, owners, SECURITY DEFINER, search_path and grants are unchanged.
CREATE OR REPLACE FUNCTION public.audit_chain_purge(p_restaurant text, p_before timestamp without time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_upto BIGINT;
  n INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_chain:business:' || p_restaurant, 0));
  SELECT min(chain_seq) - 1 INTO v_upto FROM audit_logs
  WHERE business_id = p_restaurant AND chain_seq IS NOT NULL AND created_at >= p_before;
  IF v_upto IS NULL THEN
    SELECT max(chain_seq) INTO v_upto FROM audit_logs
    WHERE business_id = p_restaurant AND chain_seq IS NOT NULL;
  END IF;
  IF v_upto IS NULL OR v_upto < 1 THEN
    RETURN 0;
  END IF;
  DELETE FROM audit_logs WHERE business_id = p_restaurant AND chain_seq <= v_upto;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.audit_chain_seal(p_restaurant text, p_limit integer DEFAULT 1000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_key TEXT := 'business:' || p_restaurant;
  v_seq BIGINT;
  v_hash TEXT;
  v_new TEXT;
  r RECORD;
  n INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_chain:' || v_key, 0));
  PERFORM set_config('luna.audit_sealing', 'on', true);
  SELECT last_seq, last_hash INTO v_seq, v_hash
  FROM audit_chain_heads WHERE chain_key = v_key;
  IF NOT FOUND THEN
    v_seq := 0;
    v_hash := repeat('0', 64);
    INSERT INTO audit_chain_heads (chain_key, last_seq, last_hash, anchor_seq, anchor_hash)
    VALUES (v_key, 0, v_hash, 0, v_hash);
  END IF;
  FOR r IN
    SELECT id, business_id, user_id, action, resource, resource_id, details,
           ip_address, user_agent, created_at
    FROM audit_logs
    WHERE business_id = p_restaurant AND hash IS NULL
    ORDER BY created_at, id
    LIMIT p_limit
    FOR UPDATE
  LOOP
    v_seq := v_seq + 1;
    v_new := audit_log_row_hash(v_hash, v_seq, r.id, r.business_id, r.user_id,
      r.action, r.resource, r.resource_id, r.details, r.ip_address, r.user_agent,
      r.created_at);
    UPDATE audit_logs SET chain_seq = v_seq, prev_hash = v_hash, hash = v_new
    WHERE id = r.id;
    v_hash := v_new;
    n := n + 1;
  END LOOP;
  IF n > 0 THEN
    UPDATE audit_chain_heads
    SET last_seq = v_seq, last_hash = v_hash, updated_at = now()
    WHERE chain_key = v_key;
  END IF;
  RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.audit_chain_verify(p_restaurant text)
 RETURNS TABLE(checked bigint, unsealed bigint, last_seq bigint, first_broken_id text, broken_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_key TEXT := 'business:' || p_restaurant;
  h RECORD;
  r RECORD;
  v_expect_seq BIGINT := 1;
  v_prev TEXT := repeat('0', 64);
  v_last_seq BIGINT := 0;
  v_last_id TEXT := NULL;
  v_checked BIGINT := 0;
  v_unsealed BIGINT;
  v_has_head BOOLEAN;
BEGIN
  SELECT count(*) INTO v_unsealed FROM audit_logs a
  WHERE a.business_id = p_restaurant AND a.hash IS NULL AND a.chain_seq IS NULL;

  SELECT * INTO h FROM audit_chain_heads WHERE chain_key = v_key;
  v_has_head := FOUND;
  IF v_has_head THEN
    v_expect_seq := h.anchor_seq + 1;
    v_prev := h.anchor_hash;
  END IF;

  FOR r IN
    SELECT a.id, a.business_id, a.user_id, a.action, a.resource, a.resource_id,
           a.details, a.ip_address, a.user_agent, a.created_at, a.chain_seq,
           a.prev_hash, a.hash
    FROM audit_logs a
    WHERE a.business_id = p_restaurant
      AND (a.chain_seq IS NOT NULL OR a.hash IS NOT NULL OR a.prev_hash IS NOT NULL)
    ORDER BY a.chain_seq NULLS FIRST, a.id
  LOOP
    IF r.chain_seq IS NULL OR r.hash IS NULL OR r.prev_hash IS NULL THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'partial_seal'::text;
      RETURN;
    END IF;
    IF r.chain_seq <> v_expect_seq THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'sequence_gap'::text;
      RETURN;
    END IF;
    IF r.prev_hash <> v_prev THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'prev_hash_mismatch'::text;
      RETURN;
    END IF;
    IF r.hash <> audit_log_row_hash(r.prev_hash, r.chain_seq, r.id, r.business_id,
         r.user_id, r.action, r.resource, r.resource_id, r.details, r.ip_address,
         r.user_agent, r.created_at) THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'hash_mismatch'::text;
      RETURN;
    END IF;
    v_checked := v_checked + 1;
    v_prev := r.hash;
    v_last_seq := r.chain_seq;
    v_last_id := r.id;
    v_expect_seq := r.chain_seq + 1;
  END LOOP;

  IF (v_has_head AND (h.last_seq <> v_last_seq OR h.last_hash <> v_prev))
     OR (NOT v_has_head AND v_checked > 0) THEN
    RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, v_last_id, 'head_mismatch'::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, NULL::text, NULL::text;
END $function$;

CREATE OR REPLACE FUNCTION public.audit_logs_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_chain TEXT[] := ARRAY['chain_seq', 'prev_hash', 'hash'];
BEGIN
  IF current_setting('luna.audit_maintenance', true) = 'on'
     AND session_user::text = (
       SELECT tableowner FROM pg_tables
       WHERE schemaname = TG_TABLE_SCHEMA AND tablename = TG_TABLE_NAME
     ) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Only the sealer sets the chain columns.
    NEW.chain_seq := NULL;
    NEW.prev_hash := NULL;
    NEW.hash := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.hash IS NULL
       AND current_setting('luna.audit_sealing', true) = 'on'
       AND (to_jsonb(NEW) - v_chain) = (to_jsonb(OLD) - v_chain) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'AUDIT_APPEND_ONLY: audit_logs rows cannot be changed (row %)', OLD.id
      USING ERRCODE = 'P0001';
  END IF;

  -- DELETE: only the retention purge, of sealed rows past the one-year term
  -- (DPDP Rules 2025 Rule 8(3)). The newest purged row becomes the anchor the
  -- verifier restarts the chain from.
  IF OLD.hash IS NOT NULL AND OLD.created_at < (now() AT TIME ZONE 'UTC') - INTERVAL '1 year' THEN
    UPDATE audit_chain_heads
    SET anchor_seq = OLD.chain_seq, anchor_hash = OLD.hash, updated_at = now()
    WHERE chain_key = 'business:' || OLD.business_id AND anchor_seq < OLD.chain_seq;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'AUDIT_IN_TERM: audit_logs row % is inside its retention term', OLD.id
    USING ERRCODE = 'P0001';
END $function$;

CREATE OR REPLACE FUNCTION public.change_log_floor_area()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."business_id", 'floor', OLD."id", 'delete', OLD."layout_version");
  ELSE
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."business_id", 'floor', NEW."id", 'upsert', NEW."layout_version");
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.change_log_member()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."business_id", 'member', OLD."user_id", 'delete', change_log_ms(now()::TIMESTAMP));
  ELSE
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."business_id", 'member', NEW."user_id", 'upsert', change_log_ms(NEW."updated_at"));
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.change_log_row_by_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."business_id", TG_ARGV[0], OLD."id", 'delete', change_log_ms(OLD."updated_at"));
  ELSE
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."business_id", TG_ARGV[0], NEW."id", 'upsert', change_log_ms(NEW."updated_at"));
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.change_log_settings()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  sec TEXT;
  ver JSONB;
  moved BOOLEAN := FALSE;
BEGIN
  IF NEW."settings" IS DISTINCT FROM OLD."settings" THEN
    FOR sec, ver IN
      SELECT key, value FROM jsonb_each(
        CASE WHEN jsonb_typeof(NEW."settings"->'versions') = 'object'
             THEN NEW."settings"->'versions' ELSE '{}'::JSONB END)
    LOOP
      IF ver IS DISTINCT FROM (OLD."settings"->'versions'->sec) THEN
        INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
        VALUES (NEW."id", 'settings', sec, 'upsert',
                CASE WHEN jsonb_typeof(ver) = 'number' THEN round((ver)::TEXT::NUMERIC)::BIGINT ELSE 0 END);
        moved := TRUE;
      END IF;
    END LOOP;
    IF NOT moved THEN
      INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
      VALUES (NEW."id", 'settings', '*', 'upsert', change_log_ms(now()::TIMESTAMP));
    END IF;
  END IF;

  IF change_log_tax_inputs(NEW."settings", NEW."currency", NEW."address", NEW."type")
     IS DISTINCT FROM change_log_tax_inputs(OLD."settings", OLD."currency", OLD."address", OLD."type") THEN
    INSERT INTO "tax_settings_history" ("business_id", "version", "effective_at", "settings")
    VALUES (
      NEW."id",
      CASE WHEN jsonb_typeof(NEW."settings"->'versions'->'tax') = 'number'
           THEN round((NEW."settings"->'versions'->'tax')::TEXT::NUMERIC)::INTEGER ELSE 0 END,
      (now() AT TIME ZONE 'UTC'),
      change_log_tax_inputs(NEW."settings", NEW."currency", NEW."address", NEW."type")
    );
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.change_log_stock_state()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."business_id", 'stock', OLD."menu_item_id" || ':' || OLD."option_id", 'delete', change_log_ms(OLD."updated_at"));
  ELSE
    INSERT INTO "change_log" ("business_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."business_id", 'stock', NEW."menu_item_id" || ':' || NEW."option_id", 'upsert', change_log_ms(NEW."updated_at"));
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.platform_audit_chain_seal(p_limit integer DEFAULT 1000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_key TEXT := 'platform';
  v_seq BIGINT;
  v_hash TEXT;
  v_new TEXT;
  r RECORD;
  n INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_chain:' || v_key, 0));
  PERFORM set_config('luna.audit_sealing', 'on', true);
  SELECT last_seq, last_hash INTO v_seq, v_hash
  FROM audit_chain_heads WHERE chain_key = v_key;
  IF NOT FOUND THEN
    v_seq := 0;
    v_hash := repeat('0', 64);
    INSERT INTO audit_chain_heads (chain_key, last_seq, last_hash, anchor_seq, anchor_hash)
    VALUES (v_key, 0, v_hash, 0, v_hash);
  END IF;
  FOR r IN
    SELECT id, actor_user_id, action, target_type, target_id, business_id,
           reason, before, after, impersonation_session_id, ip, user_agent,
           created_at
    FROM platform_audit_logs
    WHERE hash IS NULL
    ORDER BY created_at, id
    LIMIT p_limit
    FOR UPDATE
  LOOP
    v_seq := v_seq + 1;
    v_new := platform_audit_row_hash(v_hash, v_seq, r.id, r.actor_user_id,
      r.action, r.target_type, r.target_id, r.business_id, r.reason,
      r.before, r.after, r.impersonation_session_id, r.ip, r.user_agent,
      r.created_at);
    UPDATE platform_audit_logs SET chain_seq = v_seq, prev_hash = v_hash, hash = v_new
    WHERE id = r.id;
    v_hash := v_new;
    n := n + 1;
  END LOOP;
  IF n > 0 THEN
    UPDATE audit_chain_heads
    SET last_seq = v_seq, last_hash = v_hash, updated_at = now()
    WHERE chain_key = v_key;
  END IF;
  RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.platform_audit_chain_verify()
 RETURNS TABLE(checked bigint, unsealed bigint, last_seq bigint, first_broken_id text, broken_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  h RECORD;
  r RECORD;
  v_expect_seq BIGINT := 1;
  v_prev TEXT := repeat('0', 64);
  v_last_seq BIGINT := 0;
  v_last_id TEXT := NULL;
  v_checked BIGINT := 0;
  v_unsealed BIGINT;
  v_has_head BOOLEAN;
BEGIN
  SELECT count(*) INTO v_unsealed FROM platform_audit_logs p
  WHERE p.hash IS NULL AND p.chain_seq IS NULL;

  SELECT * INTO h FROM audit_chain_heads WHERE chain_key = 'platform';
  v_has_head := FOUND;
  IF v_has_head THEN
    v_expect_seq := h.anchor_seq + 1;
    v_prev := h.anchor_hash;
  END IF;

  FOR r IN
    SELECT p.*
    FROM platform_audit_logs p
    WHERE p.chain_seq IS NOT NULL OR p.hash IS NOT NULL OR p.prev_hash IS NOT NULL
    ORDER BY p.chain_seq NULLS FIRST, p.id
  LOOP
    IF r.chain_seq IS NULL OR r.hash IS NULL OR r.prev_hash IS NULL THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'partial_seal'::text;
      RETURN;
    END IF;
    IF r.chain_seq <> v_expect_seq THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'sequence_gap'::text;
      RETURN;
    END IF;
    IF r.prev_hash <> v_prev THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'prev_hash_mismatch'::text;
      RETURN;
    END IF;
    IF r.hash <> platform_audit_row_hash(r.prev_hash, r.chain_seq, r.id,
         r.actor_user_id, r.action, r.target_type, r.target_id, r.business_id,
         r.reason, r.before, r.after, r.impersonation_session_id, r.ip,
         r.user_agent, r.created_at) THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'hash_mismatch'::text;
      RETURN;
    END IF;
    v_checked := v_checked + 1;
    v_prev := r.hash;
    v_last_seq := r.chain_seq;
    v_last_id := r.id;
    v_expect_seq := r.chain_seq + 1;
  END LOOP;

  IF (v_has_head AND (h.last_seq <> v_last_seq OR h.last_hash <> v_prev))
     OR (NOT v_has_head AND v_checked > 0) THEN
    RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, v_last_id, 'head_mismatch'::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, NULL::text, NULL::text;
END $function$;

-- 7. Nothing may still carry the old names.
DO $$
DECLARE n INTEGER;
BEGIN
  SELECT count(*) INTO n FROM information_schema.columns
  WHERE table_schema = 'public' AND column_name = 'restaurant_id';
  IF n > 0 THEN RAISE EXCEPTION 'FND-1b: % restaurant_id columns left', n; END IF;
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
  WHERE ns.nspname = 'public' AND c.relname ~ 'restaurant_id|^restaurants';
  IF n > 0 THEN RAISE EXCEPTION 'FND-1b: % relations still named restaurant*', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint co JOIN pg_namespace ns ON ns.oid = co.connamespace
  WHERE ns.nspname = 'public' AND co.conname ~ 'restaurant_id|^restaurants';
  IF n > 0 THEN RAISE EXCEPTION 'FND-1b: % constraints still named restaurant*', n; END IF;
  SELECT count(*) INTO n FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
  WHERE ns.nspname = 'public' AND p.prosrc ~ 'restaurant_id|"restaurants"';
  IF n > 0 THEN RAISE EXCEPTION 'FND-1b: % functions still name restaurant_id', n; END IF;
  SELECT count(*) INTO n FROM pg_trigger WHERE NOT tgisinternal AND tgname ~ 'restaurant';
  IF n > 0 THEN RAISE EXCEPTION 'FND-1b: % triggers still named restaurant*', n; END IF;
END $$;

COMMIT;
