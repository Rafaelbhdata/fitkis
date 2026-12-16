-- ROLLBACK de 045_wellness.sql — se pierden check-ins, hidratación, suplementos y
-- journal_entries.kind (respaldar antes). El build #27 no los usa.
-- La policy "Practitioners can view patient journal" (012) que 045 retira NO se
-- recrea: el journal es privado por contrato. Solo si el precheck mostró que existía
-- en prod Y Rafael lo pide explícitamente, recrearla con el SQL de 012.
DROP TABLE IF EXISTS public.supplement_logs;
DROP TABLE IF EXISTS public.supplements;
DROP TABLE IF EXISTS public.hydration_logs;
DROP TABLE IF EXISTS public.daily_checkins;
ALTER TABLE public.user_profiles DROP COLUMN IF EXISTS hydration_target_ml;
ALTER TABLE public.journal_entries DROP COLUMN IF EXISTS kind;
-- a360_touch_updated_at() la comparten 045/046/048: solo se borra si ya nadie la usa.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE p.proname = 'a360_touch_updated_at' AND NOT t.tgisinternal
  ) THEN
    DROP FUNCTION IF EXISTS public.a360_touch_updated_at();
  END IF;
END $$;
