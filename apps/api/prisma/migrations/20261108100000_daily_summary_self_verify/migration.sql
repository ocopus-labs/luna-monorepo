-- Daily summary recipients verify their own number (PR #164 follow-up).
--
-- An owner or manager may ask a member to receive the summary on WhatsApp;
-- the row is `invited` with no address until the member, signed in as
-- themselves, adds their number and enters the code. So the address columns
-- become nullable (the unique on restaurant + channel + hash still holds for
-- real addresses; NULLs never collide).
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

ALTER TABLE "notification_recipients" ALTER COLUMN "address_enc" DROP NOT NULL;
ALTER TABLE "notification_recipients" ALTER COLUMN "address_hash" DROP NOT NULL;

COMMIT;
