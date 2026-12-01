-- ============================================================================
-- Close the returns base table to anon / authenticated (review 01.12, finding 12)
-- ----------------------------------------------------------------------------
-- Run AFTER the frontend that reads returns_v is live (DEPLOY-PLAN step 12).
-- The view itself exists from 20261201010000 (step 8), so the new frontend
-- never meets a missing view; the old frontend still reads `returns` until then.
-- Writes go through hadas-api / invoices-ingest on the service role.
-- ============================================================================
begin;
revoke select on public.returns from anon, authenticated;
commit;
