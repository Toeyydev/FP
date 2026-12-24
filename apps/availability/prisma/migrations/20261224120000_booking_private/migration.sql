-- A private tour's booking: never on the same guide's job as a join-in (joint) group.
-- Additive, with a default: existing bookings stay join-in until an operator says otherwise.
ALTER TABLE "Booking" ADD COLUMN "isPrivate" BOOLEAN NOT NULL DEFAULT false;
