-- Deleting a user must also erase their paper-trading history.
--
-- 0012 made paper_ledger_entries and paper_fills append-only. Its triggers also
-- rejected the ON DELETE CASCADE from public.users (and the ON DELETE SET NULL
-- of paper_ledger_entries.fill_id that the fills cascade causes), so no user who
-- had opened a paper account could be deleted: Supabase's admin API answered 500
-- with IMMUTABILITY_VIOLATION.
--
-- History stays immutable while its owner exists. Once the owning public.users
-- row is gone, the only statements that can reach these rows are that user's
-- deletion cascade, so they are allowed. SECURITY DEFINER makes the existence
-- check see every user regardless of the caller's row-level security, so a
-- caller who cannot see a user cannot make that user's history look orphaned.

CREATE OR REPLACE FUNCTION public.prevent_paper_ledger_mutation()
RETURNS trigger
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('maet.allow_history_mutation', true) = 'true'
     OR NOT EXISTS (SELECT 1 FROM public.users WHERE id = OLD.user_id) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    ELSE
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Table paper_ledger_entries is append-only. UPDATE and DELETE operations are forbidden.'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION public.prevent_paper_fills_mutation()
RETURNS trigger
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('maet.allow_history_mutation', true) = 'true'
     OR NOT EXISTS (SELECT 1 FROM public.users WHERE id = OLD.user_id) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    ELSE
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Table paper_fills is append-only. UPDATE and DELETE operations are forbidden.'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

-- SECURITY DEFINER functions are executable by PUBLIC by default; triggers do not
-- need EXECUTE, so nobody should be able to call these directly.
REVOKE ALL ON FUNCTION public.prevent_paper_ledger_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prevent_paper_fills_mutation() FROM PUBLIC;
