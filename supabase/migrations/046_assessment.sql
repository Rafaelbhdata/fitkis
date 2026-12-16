-- ============================================================================
-- 046 · Evaluación inicial del atleta + columnas de perfil
-- ============================================================================
-- Contrato: fitkis-mobile/docs/DATABASE_CHANGES.md (sección Evaluación).
-- Las banderas de seguridad (menor de edad, embarazo, riesgo de TCA,
-- síntomas cardiacos, datos faltantes) las calcula el cliente de forma
-- determinista; aquí solo se guardan. El profesional vinculado las LEE.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.athlete_assessments (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  version            INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status             TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  data               JSONB NOT NULL DEFAULT '{}'::jsonb,
  completed_sections TEXT[] NOT NULL DEFAULT '{}',
  safety_flags       TEXT[] NOT NULL DEFAULT '{}',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at       TIMESTAMPTZ,
  CONSTRAINT athlete_assessments_data_object CHECK (jsonb_typeof(data) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_athlete_assessments_user_updated
  ON public.athlete_assessments(user_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_athlete_assessments_updated_at ON public.athlete_assessments;
CREATE TRIGGER trg_athlete_assessments_updated_at
  BEFORE UPDATE ON public.athlete_assessments
  FOR EACH ROW EXECUTE FUNCTION public.a360_touch_updated_at();

ALTER TABLE public.athlete_assessments ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own assessments" ON public.athlete_assessments
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient assessments" ON public.athlete_assessments
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Perfil: todo nullable. `units` con DEFAULT 'metric' (las filas existentes
-- quedan en métrico, que es lo que la app asume hoy).
-- `activity_level`: valores acordados con el motor determinista del móvil
-- (lib/nutrition, factores de actividad).
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS activity_level   TEXT
    CHECK (activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')),
  ADD COLUMN IF NOT EXISTS units            TEXT DEFAULT 'metric' CHECK (units IN ('metric', 'imperial')),
  ADD COLUMN IF NOT EXISTS locale           TEXT,
  ADD COLUMN IF NOT EXISTS primary_sport    TEXT,
  ADD COLUMN IF NOT EXISTS secondary_sports TEXT[],
  ADD COLUMN IF NOT EXISTS goals_secondary  TEXT[],
  ADD COLUMN IF NOT EXISTS target_date      DATE;
