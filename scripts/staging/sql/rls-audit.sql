-- scripts/staging/sql/rls-audit.sql
--
-- Auditoría de seguridad POST-MIGRACIÓN (043–049). SOLO LECTURA: un único
-- SELECT sobre catálogos del sistema. Sirve igual en staging y en producción
-- (SQL editor o `supabase db query --db-url "$DB" -o table -f scripts/staging/sql/rls-audit.sql`).
-- Cada fila es una comprobación; `ok = false` es un hallazgo que hay que revisar.

WITH
public_tables AS (
  SELECT c.relname, c.relrowsecurity
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r'
),
new_tables(t) AS (
  VALUES ('food_entries'), ('daily_checkins'), ('hydration_logs'), ('supplements'), ('supplement_logs'),
         ('athlete_assessments'), ('cardio_sessions'), ('training_plan_versions'),
         ('coach_conversations'), ('coach_messages'), ('coach_tool_writes'), ('booking_rate_limits')
),
owner_only(t) AS (
  VALUES ('coach_conversations'), ('coach_messages'), ('coach_tool_writes'), ('journal_entries')
),
definer_fns AS (
  SELECT p.oid::regprocedure::text AS fn, p.proconfig
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef
)
SELECT * FROM (
  SELECT 1 AS n, 'RLS activo en todas las tablas de public' AS check,
         NOT EXISTS (SELECT 1 FROM public_tables WHERE NOT relrowsecurity) AS ok,
         coalesce((SELECT string_agg(relname, ', ') FROM public_tables WHERE NOT relrowsecurity), '') AS detail
  UNION ALL
  SELECT 2, 'Tablas nuevas 043–049 existen',
         NOT EXISTS (SELECT 1 FROM new_tables nt WHERE to_regclass('public.' || nt.t) IS NULL),
         coalesce((SELECT string_agg(t, ', ') FROM new_tables nt WHERE to_regclass('public.' || nt.t) IS NULL), '')
  UNION ALL
  SELECT 3, 'Tablas nuevas con policy de dueño (excepto booking_rate_limits)',
         NOT EXISTS (
           SELECT 1 FROM new_tables nt
           WHERE nt.t <> 'booking_rate_limits' AND to_regclass('public.' || nt.t) IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = nt.t
                             AND (p.qual ILIKE '%auth.uid()%' OR p.with_check ILIKE '%auth.uid()%'))),
         ''
  UNION ALL
  SELECT 4, 'Privado: sin policy de profesional en journal / coach IA',
         NOT EXISTS (SELECT 1 FROM pg_policies p JOIN owner_only o ON o.t = p.tablename
                     WHERE p.schemaname = 'public' AND (p.qual ILIKE '%practitioner%' OR p.policyname ILIKE '%practitioner%')),
         coalesce((SELECT string_agg(p.tablename || ': ' || p.policyname, '; ') FROM pg_policies p JOIN owner_only o ON o.t = p.tablename
                   WHERE p.schemaname = 'public' AND (p.qual ILIKE '%practitioner%' OR p.policyname ILIKE '%practitioner%')), '')
  UNION ALL
  SELECT 5, 'practitioners sin policy pública (USING true / active = true para anon)',
         NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'practitioners'
                     AND policyname = 'Public can view active practitioners'),
         ''
  UNION ALL
  SELECT 6, 'Vista practitioners_public existe y anon solo tiene SELECT',
         to_regclass('public.practitioners_public') IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                           WHERE table_schema = 'public' AND table_name = 'practitioners_public'
                             AND grantee IN ('anon', 'authenticated') AND privilege_type <> 'SELECT'),
         ''
  UNION ALL
  SELECT 7, 'appointment_slots sin privilegios de escritura para anon/authenticated',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = 'appointment_slots'
                       AND grantee IN ('anon', 'authenticated') AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')),
         coalesce((SELECT string_agg(grantee || ':' || privilege_type, ', ') FROM information_schema.role_table_grants
                   WHERE table_schema = 'public' AND table_name = 'appointment_slots'
                     AND grantee IN ('anon', 'authenticated') AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')), '')
  UNION ALL
  SELECT 8, 'booking_rate_limits sin privilegios para anon/authenticated',
         to_regclass('public.booking_rate_limits') IS NULL OR NOT EXISTS (
           SELECT 1 FROM information_schema.role_table_grants
           WHERE table_schema = 'public' AND table_name = 'booking_rate_limits' AND grantee IN ('anon', 'authenticated')),
         ''
  UNION ALL
  SELECT 9, 'Funciones SECURITY DEFINER de public con search_path fijo',
         NOT EXISTS (SELECT 1 FROM definer_fns WHERE NOT coalesce(array_to_string(proconfig, ',') ILIKE '%search_path=%', false)),
         coalesce((SELECT string_agg(fn, ', ') FROM definer_fns WHERE NOT coalesce(array_to_string(proconfig, ',') ILIKE '%search_path=%', false)), '')
  UNION ALL
  SELECT 10, 'gym_sessions.routine_type sin CHECK legacy (upper/lower)',
         NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.gym_sessions'::regclass AND contype = 'c'
                     AND pg_get_constraintdef(oid) ILIKE '%upper_a%'),
         coalesce((SELECT string_agg(conname, ', ') FROM pg_constraint WHERE conrelid = 'public.gym_sessions'::regclass AND contype = 'c'
                   AND pg_get_constraintdef(oid) ILIKE '%upper_a%'), '')
  UNION ALL
  SELECT 11, 'Buckets de Storage privados',
         NOT EXISTS (SELECT 1 FROM storage.buckets WHERE public),
         coalesce((SELECT string_agg(id, ', ') FROM storage.buckets WHERE public), '')
  UNION ALL
  SELECT 12, 'Trigger de alta de usuario (on_auth_user_created) presente',
         EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND tgname = 'on_auth_user_created' AND NOT tgisinternal),
         ''
  UNION ALL
  SELECT 13, 'is_practitioner_of() sin cambios de firma',
         to_regprocedure('public.is_practitioner_of(uuid)') IS NOT NULL,
         ''
) checks
ORDER BY n
