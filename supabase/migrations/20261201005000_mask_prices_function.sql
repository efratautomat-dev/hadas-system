-- ============================================================================
-- mask_prices(text) — the employee price mask, as one function
-- ----------------------------------------------------------------------------
-- Its own migration (second review, 01.12) because two later ones use it:
-- 20261201010000 (returns_v, created early — DEPLOY-PLAN step 8) and
-- 20261201020000 (invoices_v / delivery_notes_v, step 10, with hadas-api).
--
-- The SAME pattern as PRICE_TOKEN in src/lib/lineItemsFormat.ts and its Deno
-- twin: restoreStoredPrices (hadas-api setLineItems) must recognise exactly what
-- the views hide, or an employee's quantity edit would drop prices she could not
-- see. Change one, change all three.
--
-- Not security definer: it only rewrites the text it is given.
-- ============================================================================
begin;

create or replace function public.mask_prices(t text)
returns text
language sql
immutable
as $$
  select regexp_replace(t, '[ \t]*[·|]?[ \t]*(-[ \t]*)?₪[ \t]*-?[ \t]*[0-9.,]*[0-9][0-9.,]*|[ \t]*[·|]?[ \t]*-?[0-9.,]*[0-9][0-9.,]*[ \t]*(₪|ש["״'']?ח(?![֐-׿]))|[ \t]*[×*@][ \t]*-?[0-9][0-9.,]*|[ \t]+[xX][ \t]+[0-9][0-9.,]*|[ \t]*(?<![0-9.,])[0-9]+[.,][0-9]{2}(?![0-9.,])', '', 'g')
$$;

commit;
