-- ============================================================================
-- 044 · Nutrición: food_entries, food_logs.entry_id y objetivos de macros
-- ============================================================================
-- Contrato: fitkis-mobile/docs/DATABASE_CHANGES.md (sección Nutrición).
-- Solo aditivo: la app publicada sigue escribiendo food_logs igual que hoy
-- (entry_id queda NULL en sus filas).
--
-- Regla de agregación (sin duplicados), la aplica el cliente:
--   macros del día = Σ food_entries del día + estimación SMAE de las filas de
--   food_logs SIN entry_id. Equivalentes del día = Σ food_logs (todas).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. food_entries: un alimento consumido (agrupa N filas de food_logs)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.food_entries (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date              DATE NOT NULL,
  meal              TEXT NOT NULL
                      CHECK (meal IN ('desayuno', 'snack1', 'comida', 'snack2', 'cena', 'snack3')),
  name              TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  grams             NUMERIC CHECK (grams IS NULL OR grams >= 0),
  servings          NUMERIC NOT NULL DEFAULT 1 CHECK (servings > 0),
  serving_label     TEXT,
  kcal              NUMERIC CHECK (kcal IS NULL OR kcal >= 0),
  protein_g         NUMERIC CHECK (protein_g IS NULL OR protein_g >= 0),
  carbs_g           NUMERIC CHECK (carbs_g IS NULL OR carbs_g >= 0),
  fat_g             NUMERIC CHECK (fat_g IS NULL OR fat_g >= 0),
  fiber_g           NUMERIC CHECK (fiber_g IS NULL OR fiber_g >= 0),
  source            TEXT NOT NULL
                      CHECK (source IN ('smae', 'fatsecret', 'barcode', 'plate_ai', 'custom', 'manual', 'coach', 'favorite')),
  external_id       TEXT,
  estimation_method TEXT NOT NULL
                      CHECK (estimation_method IN ('label', 'database', 'smae_average', 'ai_estimate', 'user')),
  created_at        TIMESTAMPTZ DEFAULT now(),
  -- Permite la FK compuesta desde food_logs (misma persona en ambos lados).
  CONSTRAINT food_entries_id_user_key UNIQUE (id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_food_entries_user_date ON public.food_entries(user_id, date);

ALTER TABLE public.food_entries ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own food entries" ON public.food_entries
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners can view patient food entries" ON public.food_entries
    FOR SELECT USING (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- 2. food_logs.entry_id → food_entries(id) ON DELETE CASCADE (confirmado con
--    C1: borrar la food_entry borra sus filas de food_logs)
--    FK compuesta (entry_id, user_id) → (id, user_id): impide que un usuario
--    cuelgue sus filas de la entrada de otro (las FK no pasan por RLS).
--    MATCH SIMPLE: con entry_id NULL (filas viejas) no se valida nada.
-- ---------------------------------------------------------------------------
ALTER TABLE public.food_logs ADD COLUMN IF NOT EXISTS entry_id UUID;

DO $$ BEGIN
  ALTER TABLE public.food_logs
    ADD CONSTRAINT food_logs_entry_id_fkey
    FOREIGN KEY (entry_id, user_id)
    REFERENCES public.food_entries(id, user_id)
    ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_food_logs_entry ON public.food_logs(entry_id) WHERE entry_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. diet_configs: modo de plan y objetivos de macros (todo nullable).
--    plan_mode NULL = 'equivalents' (comportamiento actual).
--    Autoridad: si hay diet_configs activo con prescribed_by NOT NULL es la
--    prescripción; nada automático (motor ni coach) la sobrescribe.
-- ---------------------------------------------------------------------------
ALTER TABLE public.diet_configs
  ADD COLUMN IF NOT EXISTS plan_mode TEXT
    CHECK (plan_mode IN ('equivalents', 'macros', 'both')),
  ADD COLUMN IF NOT EXISTS kcal_target      NUMERIC CHECK (kcal_target      IS NULL OR kcal_target      >= 0),
  ADD COLUMN IF NOT EXISTS protein_g_target NUMERIC CHECK (protein_g_target IS NULL OR protein_g_target >= 0),
  ADD COLUMN IF NOT EXISTS carbs_g_target   NUMERIC CHECK (carbs_g_target   IS NULL OR carbs_g_target   >= 0),
  ADD COLUMN IF NOT EXISTS fat_g_target     NUMERIC CHECK (fat_g_target     IS NULL OR fat_g_target     >= 0),
  ADD COLUMN IF NOT EXISTS fiber_g_target   NUMERIC CHECK (fiber_g_target   IS NULL OR fiber_g_target   >= 0),
  ADD COLUMN IF NOT EXISTS target_source TEXT
    CHECK (target_source IN ('professional', 'auto', 'user')),
  ADD COLUMN IF NOT EXISTS calc_meta JSONB;

COMMENT ON COLUMN public.diet_configs.plan_mode IS 'NULL = equivalents (comportamiento previo). El toggle de vista del móvil NO escribe aquí.';
COMMENT ON COLUMN public.diet_configs.calc_meta IS '{ formula, version, inputs, assumptions, computed_at } del cálculo determinista';
