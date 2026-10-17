-- Compliance PR-5: notices and the consent model.
--
-- Additive only. A storefront customer (end_customers) now accepts the
-- notice and declares they are 18 or older before the account is used for
-- checkout or loyalty (DPDP s.9: under-18 accounts are refused). Both columns
-- stay NULL on existing rows: those customers are asked at their next
-- signed-in checkout or account visit.
--
-- The staff notice acknowledgement needs no DDL: it is a consent_records row
-- with consent_type 'notice_ack' and the notice version. The restaurant's
-- privacy contact and notice URL live in restaurants.settings (JSON).

ALTER TABLE "end_customers" ADD COLUMN "age_confirmed_at" TIMESTAMP(3);
ALTER TABLE "end_customers" ADD COLUMN "notice_version" TEXT;
