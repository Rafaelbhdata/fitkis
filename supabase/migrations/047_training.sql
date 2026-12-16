-- ============================================================================
-- 047 · Entrenamiento: CHECK flexible de routine_type, RPE/RIR/unidad,
--       cardio_sessions y versiones de plan
-- ============================================================================
-- Contrato: fitkis-mobile/docs/DATABASE_CHANGES.md (sección Entrenamiento).
--
-- Contexto del CHECK: 001 creó gym_sessions.routine_type con
--   CHECK (routine_type IN ('upper_a','upper_b','lower_a','lower_b')).
-- Las plantillas nuevas (fb_a, ppl_*, …) no caben y el INSERT falla. Evidencia
-- en prod (solo lectura, 15-dic): gym_sessions solo tiene upper_a/lower_a/
-- lower_b, mientras schedule_overrides ya tiene 'fb_a'.
--
-- El nombre real del constraint en prod no se conoce con certeza (lo genera
-- Postgres: normalmente gym_sessions_routine_type_check). Por eso se busca
-- POR DEFINICIÓN: todo CHECK de gym_sessions cuya definición mencione
-- routine_type, excepto el nuevo.
-- ============================================================================

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.gym_sessions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%routine_type%'
      AND conname <> 'gym_sessions_routine_type_len_check'
  LOOP
    RAISE NOTICE 'Eliminando CHECK legacy de gym_sessions: %', c.conname;
    EXECUTE format('ALTER TABLE public.gym_sessions DROP CONSTRAINT %I', c.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.gym_sessions'::regclass
      AND conname = 'gym_sessions_routine_type_len_check'
  ) THEN
    ALTER TABLE public.gym_sessions
      ADD CONSTRAINT gym_sessions_routine_type_len_check
      CHECK (char_length(routine_type) BETWEEN 1 AND 64);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- session_sets: esfuerzo percibido y unidad. unit DEFAULT 'lb' deja las filas
-- existentes en libras (todo lo registrado hasta hoy es lbs).
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_sets
  ADD COLUMN IF NOT EXISTS rpe  NUMERIC  CHECK (rpe BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS rir  SMALLINT CHECK (rir BETWEEN 0 AND 10),
  ADD COLUMN IF NOT EXISTS unit TEXT DEFAULT 'lb' CHECK (unit IN ('lb', 'kg'));

-- ---------------------------------------------------------------------------
-- cardio_sessions: running / HIIT / otros, registro manual básico
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cardio_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date         DATE NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('run', 'hiit', 'bike', 'row', 'swim', 'other')),
  status       TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('planned', 'done', 'skipped')),
  session_type TEXT,
  distance_km  NUMERIC CHECK (distance_km IS NULL OR (distance_km >= 0 AND distance_km <= 1000)),
  duration_s   INTEGER CHECK (duration_s  IS NULL OR (duration_s  >= 0 AND duration_s  <= 86400)),
  intervals    JSONB,
  rpe          SMALLINT CHECK (rpe BETWEEN 1 AND 10),
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cardio_sessions_user_date ON public.cardio_sessions(user_id, date);

ALTER TABLE public.cardio_sessions ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own cardio sessions" ON public.cardio_sessions
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient cardio sessions" ON public.cardio_sessions
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- training_plan_versions: plan generado por reglas (template_engine),
-- prescrito o manual. Prioridad de rutina en el cliente:
--   patient_routines activa (profesional) > training_plan_versions activa >
--   selección actual.
--
-- Ajuste al contrato (coordinador, 15-dic): routine_blueprints NO tiene
-- columna id (su PK es template_key TEXT, migración 020). La columna es
-- blueprint_key TEXT → routine_blueprints(template_key). El motor (D1) además
-- guarda la plantilla en inputs.template_key.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.training_plan_versions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL CHECK (version >= 1),
  source       TEXT NOT NULL CHECK (source IN ('template_engine', 'professional', 'manual')),
  blueprint_key TEXT REFERENCES public.routine_blueprints(template_key) ON DELETE SET NULL,
  inputs       JSONB NOT NULL,
  rationale    JSONB,
  active       BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT training_plan_versions_user_version_key UNIQUE (user_id, version)
);

-- Una sola versión activa por usuario (el cliente desactiva la anterior).
CREATE UNIQUE INDEX IF NOT EXISTS idx_training_plan_versions_one_active
  ON public.training_plan_versions(user_id) WHERE active;

ALTER TABLE public.training_plan_versions ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own training plan versions" ON public.training_plan_versions
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient training plan versions" ON public.training_plan_versions
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
