-- ============================================================================
-- 045 · Bienestar: check-in diario, hidratación, suplementos, journal.kind
-- ============================================================================
-- Contrato: fitkis-mobile/docs/DATABASE_CHANGES.md (sección Bienestar).
-- Todo aditivo. Lectura de profesional vía is_practitioner_of() (sin cambios)
-- EXCEPTO journal_entries, que es privado del atleta.
-- ============================================================================

-- Trigger genérico de updated_at para las tablas nuevas. Función propia (no
-- se reemplaza update_updated_at() de 009, que usan tablas existentes).
CREATE OR REPLACE FUNCTION public.a360_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. daily_checkins: una fila por usuario y día
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_checkins (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date          DATE NOT NULL,
  sleep_hours   NUMERIC  CHECK (sleep_hours   BETWEEN 0 AND 24),
  sleep_quality SMALLINT CHECK (sleep_quality BETWEEN 1 AND 5),
  energy        SMALLINT CHECK (energy        BETWEEN 1 AND 5),
  stress        SMALLINT CHECK (stress        BETWEEN 1 AND 5),
  fatigue       SMALLINT CHECK (fatigue       BETWEEN 1 AND 5),
  soreness      SMALLINT CHECK (soreness      BETWEEN 1 AND 5),
  recovery      SMALLINT CHECK (recovery      BETWEEN 1 AND 5),
  mood          SMALLINT CHECK (mood          BETWEEN 1 AND 5),
  notes         TEXT CHECK (notes IS NULL OR char_length(notes) <= 2000),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT daily_checkins_user_date_key UNIQUE (user_id, date)
);

DROP TRIGGER IF EXISTS trg_daily_checkins_updated_at ON public.daily_checkins;
CREATE TRIGGER trg_daily_checkins_updated_at
  BEFORE UPDATE ON public.daily_checkins
  FOR EACH ROW EXECUTE FUNCTION public.a360_touch_updated_at();

ALTER TABLE public.daily_checkins ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own daily checkins" ON public.daily_checkins
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient daily checkins" ON public.daily_checkins
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- 2. hydration_logs + meta en el perfil (NULL = sin meta; no inventar)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hydration_logs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date       DATE NOT NULL,
  ml         INTEGER NOT NULL CHECK (ml > 0 AND ml <= 5000),
  logged_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  source     TEXT NOT NULL DEFAULT 'manual'
);

CREATE INDEX IF NOT EXISTS idx_hydration_logs_user_date ON public.hydration_logs(user_id, date);

ALTER TABLE public.hydration_logs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own hydration logs" ON public.hydration_logs
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient hydration logs" ON public.hydration_logs
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS hydration_target_ml INTEGER
    CHECK (hydration_target_ml IS NULL OR (hydration_target_ml > 0 AND hydration_target_ml <= 10000));

-- ---------------------------------------------------------------------------
-- 3. supplements + supplement_logs (registro y cumplimiento; sin prescripción
--    automática). El profesional solo LEE.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.supplements (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  dose          NUMERIC CHECK (dose IS NULL OR dose >= 0),
  unit          TEXT,
  schedule_time TIME,
  frequency     TEXT NOT NULL DEFAULT 'daily'
                  CHECK (frequency IN ('daily', 'weekly', 'training_days', 'as_needed')),
  days_of_week  SMALLINT[],
  source        TEXT NOT NULL DEFAULT 'self' CHECK (source IN ('self', 'professional')),
  prescribed_by UUID REFERENCES public.practitioners(id) ON DELETE SET NULL,
  notes         TEXT,
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplements_days_of_week_check
    CHECK (days_of_week IS NULL OR days_of_week <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]),
  CONSTRAINT supplements_id_user_key UNIQUE (id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_supplements_user ON public.supplements(user_id, active);

ALTER TABLE public.supplements ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own supplements" ON public.supplements
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient supplements" ON public.supplements
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.supplement_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplement_id UUID NOT NULL,
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date          DATE NOT NULL,
  taken         BOOLEAN NOT NULL DEFAULT true,
  taken_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- FK compuesta: el log y el suplemento son de la misma persona.
  CONSTRAINT supplement_logs_supplement_fkey
    FOREIGN KEY (supplement_id, user_id)
    REFERENCES public.supplements(id, user_id) ON DELETE CASCADE,
  CONSTRAINT supplement_logs_supplement_date_key UNIQUE (supplement_id, date)
);

CREATE INDEX IF NOT EXISTS idx_supplement_logs_user_date ON public.supplement_logs(user_id, date);

ALTER TABLE public.supplement_logs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own supplement logs" ON public.supplement_logs
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient supplement logs" ON public.supplement_logs
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- 4. journal_entries.kind — PRIVADO: sin policy de profesional.
--    Nota: se conserva UNIQUE(user_id, date) (la app publicada lee la entrada
--    del día con .maybeSingle()). `kind` describe la entrada del día.
-- ---------------------------------------------------------------------------
ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS kind TEXT CHECK (kind IN ('morning', 'evening', 'free'));

-- La migración 012 creó una policy que deja al profesional LEER el journal.
-- La 042 afirma que en prod nunca existió; si existe, se retira (el journal es
-- privado por contrato). El portal no lee journal_entries.
DROP POLICY IF EXISTS "Practitioners can view patient journal" ON public.journal_entries;
