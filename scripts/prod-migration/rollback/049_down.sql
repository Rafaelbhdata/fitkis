-- ROLLBACK de 049_security_hardening.sql — correr con psql --single-transaction -v ON_ERROR_STOP=1
-- ANTES: revertir/desplegar el web que use practitioners_public y booking_rate_limits
-- (si el web nuevo sigue arriba, la página /agendar y el rate limit fallarían).
-- NO se re-otorga escritura a anon/authenticated sobre appointment_slots: reabriría la
-- vulnerabilidad (UPDATE/DELETE de citas vía la vista). El search_path fijo de las
-- funciones SECURITY DEFINER se deja (no cambia lógica); si una función fallara por
-- eso: ALTER FUNCTION public.<fn>(<args>) RESET search_path;

-- 1. practitioners: volver a la policy pública de 032 y quitar la de pacientes vinculados.
DO $$ BEGIN
  CREATE POLICY "Public can view active practitioners" ON public.practitioners
    FOR SELECT USING (active = true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DROP POLICY IF EXISTS "Linked patients can view their practitioners" ON public.practitioners;
DROP FUNCTION IF EXISTS public.is_linked_patient_of_practitioner(uuid);

-- 2. Vista pública mínima.
DROP VIEW IF EXISTS public.practitioners_public;

-- 3. Rate limit de booking (solo service role la usaba).
DROP TABLE IF EXISTS public.booking_rate_limits;
