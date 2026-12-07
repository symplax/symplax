-- Tracks the pre-expiry renewal reminder so it is sent once per cycle. Both
-- existing grace emails fire after access has already lapsed, which does not
-- help a customer who has to renew by hand.
ALTER TABLE "users" ADD COLUMN "renewalReminderSentAt" TIMESTAMP(3);
