-- ============================================================================
-- 049 · Endurecimiento de seguridad
-- ============================================================================
--  1. practitioners: la policy pública "Public can view active practitioners"
--     (032) exponía TODAS las columnas (user_id, cédula, dirección, umbrales…)
--     a cualquiera con la anon key. Se reemplaza por:
--       * vista practitioners_public (columnas mínimas) para el booking público;
--       * policy para pacientes VINCULADOS (pending/active), que es lo que usa la
--         app móvil publicada (agendar, "Mi nutrióloga", invitaciones).
--  2. Vistas security-definer de solo lectura: appointment_slots (028) es
--     auto-actualizable y Supabase concede ALL a anon/authenticated por
--     default → anon podía hacer UPDATE/DELETE de citas a través de la vista.
--     Se revocan los privilegios de escritura (la vista sigue legible).
--  3. SET search_path en funciones SECURITY DEFINER (la lógica NO cambia).
--  4. Tabla booking_rate_limits para /api/book-appointment (solo service role).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1a. Helper: ¿el usuario actual es paciente (pending/active) del profesional?
--     SECURITY DEFINER evita la recursión de RLS practitioners ↔
--     practitioner_patients (las policies de practitioner_patients consultan
--     practitioners).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_linked_patient_of_practitioner(practitioner_uuid UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.practitioner_patients pp
    WHERE pp.practitioner_id = practitioner_uuid
      AND pp.patient_id = auth.uid()
      AND pp.status IN ('pending', 'active')
  );
$$;

REVOKE ALL ON FUNCTION public.is_linked_patient_of_practitioner(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_linked_patient_of_practitioner(UUID) TO authenticated, service_role;

DO $$ BEGIN
  CREATE POLICY "Linked patients can view their practitioners" ON public.practitioners
    FOR SELECT TO authenticated
    USING (public.is_linked_patient_of_practitioner(id));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DROP POLICY IF EXISTS "Public can view active practitioners" ON public.practitioners;

-- ---------------------------------------------------------------------------
-- 1b. Vista pública mínima para /agendar/[id] (sin sesión).
--     security_invoker = false (como appointment_slots): lee como el dueño de
--     la vista, pero solo estas columnas y solo profesionales activos.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.practitioners_public
  WITH (security_invoker = false) AS
  SELECT id, display_name, specialty, clinic_name, schedule, default_duration, kind
  FROM public.practitioners
  WHERE active = true;

REVOKE ALL ON public.practitioners_public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.practitioners_public TO anon, authenticated, service_role;

COMMENT ON VIEW public.practitioners_public IS
  'Datos públicos mínimos de profesionales activos (booking público). Solo lectura.';

-- ---------------------------------------------------------------------------
-- 2. appointment_slots: solo lectura para anon/authenticated
-- ---------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.appointment_slots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.appointment_slots TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. search_path fijo en funciones SECURITY DEFINER conocidas (si existen).
--    ALTER FUNCTION … SET no toca el cuerpo: is_practitioner_of sigue igual.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.is_practitioner_of(uuid)',
    'public.is_practitioner_of_pending_or_active(uuid)',
    'public.is_practitioner_of_kind(uuid, text)',
    'public.is_practitioner_of_kind_pending_or_active(uuid, text)',
    'public.get_user_by_email(text)',
    'public.initialize_user_data(uuid)',
    'public.handle_new_user()',
    'public.get_practitioner_patients(uuid)',
    'public.get_patient_for_practitioner(uuid, uuid)'
  ]
  LOOP
    IF to_regprocedure(f) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Rate limit de /api/book-appointment. Guarda HASHES (sha256 con sal del
--    servidor) de IP y email, nunca el valor en claro. Solo service role.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_rate_limits (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope      TEXT NOT NULL CHECK (scope IN ('ip', 'email')),
  key_hash   TEXT NOT NULL CHECK (char_length(key_hash) BETWEEN 16 AND 128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_booking_rate_limits_lookup
  ON public.booking_rate_limits(scope, key_hash, created_at DESC);

ALTER TABLE public.booking_rate_limits ENABLE ROW LEVEL SECURITY;
-- Sin policies: anon/authenticated no leen ni escriben. Además sin GRANTs.
REVOKE ALL ON public.booking_rate_limits FROM PUBLIC, anon, authenticated;
