-- Direct booking numbers (FOLK-DIR-YYYYMMDD-NNN). Additive only: one new counter table and
-- one index. No existing booking, reference or job sheet is read or changed.
CREATE TABLE "DirectBookingRefCounter" (
  "date" TEXT NOT NULL PRIMARY KEY,
  "lastSeq" BIGINT NOT NULL
);

-- Last line of defence: the database itself refuses a second booking with the same direct
-- number. Only FOLK-DIR- codes are covered; channel codes keep today's behaviour (Bókun's
-- two copies of one booking share theirs).
CREATE UNIQUE INDEX "Booking_direct_ref_key" ON "Booking"("confirmationCode") WHERE "confirmationCode" LIKE 'FOLK-DIR-%';

-- The payment's own number (Stripe) for a booking sold directly, kept apart from the booking
-- number. Nullable, no default: existing bookings are untouched.
ALTER TABLE "Booking" ADD COLUMN "paymentRef" TEXT;
