-- A product's FIRST version may start earlier, even once it has sales (owner, 2026-12-05).
--
-- Extras began from a tour that ran before the product was set up; that tour's sale has to be
-- recorded at the first price. Moving the first version's start back changes the terms of no
-- sale — every sale made under it still falls inside it — so it is the one change besides the
-- end date a sold version takes. Only EARLIER, and only for the version no other version of
-- the product starts before. Everything else about a sold version stays frozen.
CREATE OR REPLACE FUNCTION upsell_product_version_frozen() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "UpsellSale" WHERE "productVersionId" = OLD."id") THEN
    IF (to_jsonb(NEW) - 'activeTo' - 'activeFrom') IS DISTINCT FROM (to_jsonb(OLD) - 'activeTo' - 'activeFrom') THEN
      RAISE EXCEPTION 'UPSELL_VERSION_FROZEN: version % has sales; create a new version instead', OLD."id";
    END IF;
    IF NEW."activeFrom" <> OLD."activeFrom" AND (
      NEW."activeFrom" > OLD."activeFrom"
      OR EXISTS (SELECT 1 FROM "UpsellProductVersion" v WHERE v."productId" = OLD."productId" AND v."id" <> OLD."id" AND v."activeFrom" <= OLD."activeFrom")
    ) THEN
      RAISE EXCEPTION 'UPSELL_VERSION_FROZEN: version % has sales; only the first version may start earlier', OLD."id";
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
