-- Migration 042: tipo de profesional + rutinas prescritas por paciente
--
-- Contexto: hasta ahora `practitioners` asumía nutrióloga. `specialty` existe
-- pero es texto libre decorativo (se muestra en /agendar y /admin, nunca se usa
-- en lógica). Agregamos `kind` tipado sin tocar `specialty`.
--
-- Además: hasta hoy NADIE humano podía prescribir una rutina de gym.
-- `routine_blueprints` es un catálogo GLOBAL de plantillas (sin user_id ni
-- practitioner_id) que solo escriben /api/coach/generate-templates y
-- /api/coach/onboard — es decir, la IA. `patient_routines` espeja el patrón
-- que ya funciona para dieta (`diet_configs`): por paciente, con prescribed_by
-- y versionado. El catálogo queda como fallback.
--
-- ⚠️ SEGURIDAD EN PRODUCCIÓN
-- Esta BD la comparte `fitkis-mobile`, publicada en App Store con usuarios
-- reales. Dos salvaguardas:
--   1. `is_practitioner_of` NO se modifica. Diez policies dependen de ella
--      (diet_configs, food_logs, gym_sessions, habit_logs, habits,
--      practitioner_patients, practitioners, session_sets, user_profiles,
--      weight_logs). Agregamos funciones nuevas al lado.
--   2. El DEFAULT 'nutricion' + el backfill dejan a los practitioners
--      existentes exactamente como estaban: ninguna policy vigente cambia
--      de comportamiento.
--
-- journal_entries y progress_photos nunca tuvieron policy de practitioner
-- (verificado), así que no hay nada que restringir ahí: el entrenador no los
-- ve por omisión.

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────
-- 1. Tipo de profesional
-- ─────────────────────────────────────────────────────────────────────────

ALTER TABLE practitioners
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'nutricion';

DO $$ BEGIN
  ALTER TABLE practitioners
    ADD CONSTRAINT practitioners_kind_check
    CHECK (kind IN ('nutricion', 'entrenamiento'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Explícito aunque el DEFAULT ya lo cubre: deja el intent escrito.
UPDATE practitioners SET kind = 'nutricion' WHERE kind IS NULL;

CREATE INDEX IF NOT EXISTS idx_practitioners_kind ON practitioners(kind);

-- ─────────────────────────────────────────────────────────────────────────
-- 2. Rutina prescrita a un paciente
-- ─────────────────────────────────────────────────────────────────────────

-- `schedule` espeja la forma de routine_blueprints.schedule: mapa de día de
-- semana ("0"=domingo … "6"=sábado) a day_key. Eso permite que el hook de
-- móvil intercambie una fuente por otra sin tocar la lógica de calendario.
CREATE TABLE IF NOT EXISTS patient_routines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  prescribed_by UUID NOT NULL REFERENCES practitioners ON DELETE CASCADE,
  name          TEXT NOT NULL,
  schedule      JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes         TEXT,
  version       INTEGER NOT NULL DEFAULT 1,
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Una sola rutina activa por paciente. El endpoint desactiva la anterior
-- antes de insertar la nueva versión.
CREATE UNIQUE INDEX IF NOT EXISTS idx_patient_routines_one_active
  ON patient_routines(user_id) WHERE active;

CREATE INDEX IF NOT EXISTS idx_patient_routines_user ON patient_routines(user_id);
CREATE INDEX IF NOT EXISTS idx_patient_routines_prescriber ON patient_routines(prescribed_by);

CREATE TABLE IF NOT EXISTS patient_routine_exercises (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  routine_id     UUID NOT NULL REFERENCES patient_routines ON DELETE CASCADE,
  day_key        TEXT NOT NULL,
  order_index    INTEGER NOT NULL,
  exercise_db_id TEXT NOT NULL REFERENCES exercises(id),
  sets           INTEGER NOT NULL DEFAULT 3,
  reps           TEXT NOT NULL DEFAULT '10',
  rest_seconds   INTEGER NOT NULL DEFAULT 90,
  tip_es         TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (routine_id, day_key, order_index)
);

CREATE INDEX IF NOT EXISTS idx_patient_routine_ex_routine
  ON patient_routine_exercises(routine_id, day_key, order_index);

-- ─────────────────────────────────────────────────────────────────────────
-- 3. RLS
-- ─────────────────────────────────────────────────────────────────────────

-- Helpers NUEVOS, conscientes del tipo de profesional.
-- `is_practitioner_of_kind` exige relación activa.
CREATE OR REPLACE FUNCTION is_practitioner_of_kind(patient_uuid UUID, want_kind TEXT)
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM practitioner_patients pp
    JOIN practitioners p ON p.id = pp.practitioner_id
    WHERE pp.patient_id = patient_uuid
      AND pp.status = 'active'
      AND p.user_id = auth.uid()
      AND p.kind = want_kind
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Variante que también acepta `pending`. Necesaria para NO romper el caso de
-- la migración 014: la nutrióloga preconfigura diet_configs antes de que el
-- paciente acepte la invitación. Si las policies de dieta usaran la versión
-- estricta de arriba, ese flujo dejaría de funcionar.
CREATE OR REPLACE FUNCTION is_practitioner_of_kind_pending_or_active(
  patient_uuid UUID, want_kind TEXT
)
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM practitioner_patients pp
    JOIN practitioners p ON p.id = pp.practitioner_id
    WHERE pp.patient_id = patient_uuid
      AND pp.status IN ('pending', 'active')
      AND p.user_id = auth.uid()
      AND p.kind = want_kind
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

ALTER TABLE patient_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_routine_exercises ENABLE ROW LEVEL SECURITY;

-- El paciente lee su propia rutina. No la edita: es prescripción.
DO $$ BEGIN
  CREATE POLICY "Users can view own routine" ON patient_routines
    FOR SELECT USING (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Cualquier profesional activo (nutrición o entrenamiento) prescribe rutina.
-- Decisión de producto: en esta versión hay UN profesional activo por
-- paciente, de cualquier tipo, así que no hace falta filtrar por kind aquí.
DO $$ BEGIN
  CREATE POLICY "Practitioners manage patient routines" ON patient_routines
    FOR ALL USING (is_practitioner_of(user_id))
    WITH CHECK (is_practitioner_of(user_id));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE POLICY "Users can view own routine exercises" ON patient_routine_exercises
    FOR SELECT USING (
      EXISTS (SELECT 1 FROM patient_routines r
              WHERE r.id = routine_id AND r.user_id = auth.uid())
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE POLICY "Practitioners manage patient routine exercises" ON patient_routine_exercises
    FOR ALL USING (
      EXISTS (SELECT 1 FROM patient_routines r
              WHERE r.id = routine_id AND is_practitioner_of(r.user_id))
    )
    WITH CHECK (
      EXISTS (SELECT 1 FROM patient_routines r
              WHERE r.id = routine_id AND is_practitioner_of(r.user_id))
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ─────────────────────────────────────────────────────────────────────────
-- 4. Escritura de dieta: solo nutrición
-- ─────────────────────────────────────────────────────────────────────────
-- Un entrenador puede LEER food_logs (policy existente de is_practitioner_of,
-- sin cambios) pero no prescribir equivalentes.
--
-- Para los practitioners que ya existen esto es un no-op: todos quedaron en
-- kind='nutricion' por el backfill de la sección 1.

DROP POLICY IF EXISTS "Practitioners can insert patient diet configs" ON diet_configs;
DROP POLICY IF EXISTS "Practitioners can update patient diet configs" ON diet_configs;

CREATE POLICY "Practitioners can insert patient diet configs" ON diet_configs
  FOR INSERT WITH CHECK (
    is_practitioner_of_kind_pending_or_active(user_id, 'nutricion')
  );

CREATE POLICY "Practitioners can update patient diet configs" ON diet_configs
  FOR UPDATE USING (
    is_practitioner_of_kind_pending_or_active(user_id, 'nutricion')
  );

COMMIT;

-- ─────────────────────────────────────────────────────────────────────────
-- ROLLBACK DE EMERGENCIA
-- ─────────────────────────────────────────────────────────────────────────
-- Si tras aplicar esto la app móvil o el portal fallan al guardar dieta,
-- correr esto para restaurar las policies tal como estaban en la migración 014:
--
--   DROP POLICY IF EXISTS "Practitioners can insert patient diet configs" ON diet_configs;
--   DROP POLICY IF EXISTS "Practitioners can update patient diet configs" ON diet_configs;
--   CREATE POLICY "Practitioners can insert patient diet configs" ON diet_configs
--     FOR INSERT WITH CHECK (is_practitioner_of_pending_or_active(user_id));
--   CREATE POLICY "Practitioners can update patient diet configs" ON diet_configs
--     FOR UPDATE USING (is_practitioner_of_pending_or_active(user_id));
