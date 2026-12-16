-- ============================================================================
-- 043 · Baseline de deriva (Athlete 360)
-- ============================================================================
-- Documenta de forma IDEMPOTENTE lo que existe en producción pero no en
-- ninguna migración del repo (snapshot: docs/schema/prod-snapshot-2026-12-15.md).
--
-- Objetivo: que `supabase db reset` en local reproduzca el schema de prod.
-- En PROD DEBE SER UN NO-OP. Por eso:
--   * Columnas: ADD COLUMN IF NOT EXISTS (si ya existe, no se toca nada,
--     ni siquiera el CHECK inline).
--   * Tablas, tipos, funciones y policies: se crean SOLO si no existen
--     (bloques DO). Nunca CREATE OR REPLACE sobre algo que ya está en prod,
--     porque reemplazaría un cuerpo que no conocemos.
--   * Constraints: solo se agregan si no hay uno equivalente.
--
-- Lo que NO se puede ver desde la OpenAPI de PostgREST (CHECKs, policies,
-- índices, triggers) se verifica con docs/schema/prod-verification-queries.sql
-- en el SQL editor (solo lectura).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. user_profiles: tier, objetivos del profesional y campos duplicados
--    (gender/birth_date duplican sex/dob; los usa el portal clínico).
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'patient_goal_type' AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.patient_goal_type AS ENUM
      ('bajar_grasa', 'ganar_musculo', 'mantenimiento', 'rendimiento');
  END IF;
END $$;

DO $$
BEGIN
  -- tier: en prod es text NOT NULL DEFAULT 'pro'. Solo si falta se crea con
  -- el CHECK que espera el código (lib/api-auth.ts, /api/patient-tier).
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_profiles' AND column_name = 'tier'
  ) THEN
    ALTER TABLE public.user_profiles
      ADD COLUMN tier TEXT NOT NULL DEFAULT 'pro'
      CONSTRAINT user_profiles_tier_check CHECK (tier IN ('lite', 'pro'));
  END IF;
END $$;

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS goal_type                  public.patient_goal_type,
  ADD COLUMN IF NOT EXISTS goal_body_fat_pct          NUMERIC,
  ADD COLUMN IF NOT EXISTS goal_muscle_kg             NUMERIC,
  ADD COLUMN IF NOT EXISTS goal_baseline_weight_kg    NUMERIC,
  ADD COLUMN IF NOT EXISTS goal_baseline_body_fat_pct NUMERIC,
  ADD COLUMN IF NOT EXISTS goal_baseline_muscle_kg    NUMERIC,
  ADD COLUMN IF NOT EXISTS goal_bmi                   NUMERIC,
  ADD COLUMN IF NOT EXISTS goal_fat_mass_kg           NUMERIC,
  ADD COLUMN IF NOT EXISTS birth_date                 DATE,
  ADD COLUMN IF NOT EXISTS gender                     TEXT,
  ADD COLUMN IF NOT EXISTS diet_type_other            TEXT,
  ADD COLUMN IF NOT EXISTS gym_injuries_other         TEXT;

-- ---------------------------------------------------------------------------
-- 2. weight_logs: composición corporal (InBody)
-- ---------------------------------------------------------------------------
ALTER TABLE public.weight_logs
  ADD COLUMN IF NOT EXISTS muscle_mass_kg      NUMERIC,
  ADD COLUMN IF NOT EXISTS body_fat_mass_kg    NUMERIC,
  ADD COLUMN IF NOT EXISTS body_fat_percentage NUMERIC;

-- ---------------------------------------------------------------------------
-- 3. favorite_meals.meal es NULLABLE en prod (001 lo creó NOT NULL; 009 ya
--    asumía "meal IS NULL OR ..."). DROP NOT NULL es no-op si ya es nullable.
-- ---------------------------------------------------------------------------
ALTER TABLE public.favorite_meals ALTER COLUMN meal DROP NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. food_logs.meal: CHECK de 6 comidas (009). Solo se agrega si no existe
--    ningún CHECK sobre `meal` (en prod existe; aquí no se reemplaza).
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.food_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%meal%'
  ) THEN
    ALTER TABLE public.food_logs ADD CONSTRAINT food_logs_meal_check
      CHECK (meal IN ('desayuno', 'snack1', 'comida', 'snack2', 'cena', 'snack3'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. notification_prefs (creada en prod desde el SQL editor; definición en
--    fitkis-mobile/docs/superpowers/plans/2026-05-12-local-notifications.md).
--    Todo dentro del IF: si la tabla ya existe no se tocan RLS ni policies.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.notification_prefs') IS NULL THEN
    CREATE TABLE public.notification_prefs (
      user_id                UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      daily_reminder_enabled BOOLEAN NOT NULL DEFAULT false,
      daily_reminder_time    TIME NOT NULL DEFAULT '20:30',
      streak_alert_enabled   BOOLEAN NOT NULL DEFAULT false,
      streak_alert_time      TIME NOT NULL DEFAULT '21:45',
      gym_reminder_enabled   BOOLEAN NOT NULL DEFAULT false,
      gym_reminder_time      TIME NOT NULL DEFAULT '07:30',
      updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE public.notification_prefs ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "users_select_own_prefs" ON public.notification_prefs
      FOR SELECT USING (user_id = auth.uid());
    CREATE POLICY "users_insert_own_prefs" ON public.notification_prefs
      FOR INSERT WITH CHECK (user_id = auth.uid());
    CREATE POLICY "users_update_own_prefs" ON public.notification_prefs
      FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. RPC get_practitioner_patients(practitioner_uuid) — la usa
--    lib/clinic/queries.ts (loadPatientsForPractitioner). En prod existe con
--    un cuerpo que no está versionado: NO se reemplaza. Solo se crea si falta,
--    con la forma de filas que espera el portal y el mismo control de acceso
--    que get_patient_for_practitioner (036).
-- ---------------------------------------------------------------------------
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_practitioner_patients'
  ) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.get_practitioner_patients(practitioner_uuid UUID)
      RETURNS TABLE (
        relation_id   UUID,
        patient_id    UUID,
        patient_email TEXT,
        patient_name  TEXT,
        status        TEXT,
        invited_at    TIMESTAMPTZ,
        accepted_at   TIMESTAMPTZ
      )
      LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path = public, pg_temp
      AS $body$
        SELECT
          rel.id,
          rel.patient_id,
          u.email::TEXT,
          COALESCE(up.display_name, u.email::TEXT),
          rel.status::TEXT,
          rel.invited_at,
          rel.accepted_at
        FROM practitioner_patients rel
        JOIN auth.users u          ON u.id = rel.patient_id
        LEFT JOIN user_profiles up ON up.user_id = rel.patient_id
        WHERE rel.practitioner_id = practitioner_uuid
          AND EXISTS (
            SELECT 1 FROM practitioners p
            WHERE p.id = practitioner_uuid
              AND p.user_id = auth.uid()
          )
        ORDER BY rel.created_at DESC;
      $body$
    $fn$;
    GRANT EXECUTE ON FUNCTION public.get_practitioner_patients(UUID) TO authenticated;
  END IF;
END $do$;

-- ---------------------------------------------------------------------------
-- Deriva inversa conocida (en migraciones, NO en prod) — se deja documentada,
-- sin tocar, porque nada la usa:
--   * progress_photos.notes (004): no existe en prod; el móvil no la escribe.
--   * is_practitioner_of_pending_or_active(uuid) (014): no existe en prod; sus
--     policies de diet_configs fueron reemplazadas por 042.
-- ---------------------------------------------------------------------------
