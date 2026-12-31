import { prisma } from "@/lib/db";
import { makeDirectRef } from "@/lib/booking-ref";

// Reserve the next direct booking number for a tour date — one statement, so two operators
// saving at the same moment can never get the same one. The counter only goes up: a number
// given to a booking that is later cancelled or deleted is not given again, and a save that
// fails after reserving leaves a gap on purpose. It never starts below a number a booking
// already carries, whichever date that booking now sits on.
export async function nextDirectBookingRef(date: string): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid tour date");
  const pattern = `^FOLK-DIR-${date.replace(/-/g, "")}-[0-9]{3,}$`;
  const [row] = await prisma.$queryRaw<{ lastSeq: bigint }[]>`
    INSERT INTO "DirectBookingRefCounter" ("date", "lastSeq")
    SELECT ${date}, COALESCE(MAX(substring("confirmationCode" from '([0-9]+)$')::bigint), 0) + 1
    FROM "Booking" WHERE "confirmationCode" ~ ${pattern}
    ON CONFLICT ("date") DO UPDATE
    SET "lastSeq" = GREATEST("DirectBookingRefCounter"."lastSeq" + 1, EXCLUDED."lastSeq")
    RETURNING "lastSeq"
  `;
  const seq = Number(row.lastSeq);
  if (!Number.isSafeInteger(seq)) throw new Error("Direct booking reference sequence exhausted");
  return makeDirectRef(date, seq);
}
