-- ============================================================================
-- Verificación de schema en PRODUCCIÓN — SOLO LECTURA
-- ============================================================================
-- Para correr en el SQL editor de Supabase (proyecto Fitkis). Todas las
-- consultas son SELECT sobre catálogos del sistema: no modifican nada.
-- Completan lo que la OpenAPI de PostgREST no muestra (ver
-- docs/schema/prod-snapshot-2026-12-15.md). Correr ANTES de aplicar 043–049.
-- ============================================================================

-- 1. ¿Hay historial de migraciones del CLI? (si la tabla no existe, la
--    consulta falla con "relation does not exist": es informativo).
SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;

-- 2. Todos los CHECK de public (incluye food_logs.meal y routine_type).
SELECT conrelid::regclass AS tabla, conname, pg_get_constraintdef(oid) AS definicion
FROM pg_constraint
WHERE contype = 'c' AND connamespace = 'public'::regnamespace
ORDER BY 1, 2;

-- 3. CHECK de gym_sessions.routine_type (hipótesis C3). Si devuelve una fila
--    con IN ('upper_a', 'upper_b', 'lower_a', 'lower_b'), las rutinas nuevas
--    no se pueden guardar y 047 lo corrige.
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.gym_sessions'::regclass AND contype = 'c';

-- 4. Policies RLS (public + storage).
SELECT schemaname, tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname IN ('public', 'storage')
ORDER BY schemaname, tablename, policyname;

-- 4b. ¿Existe la policy de 012 que deja al profesional leer el journal?
SELECT policyname FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('journal_entries', 'progress_photos');

-- 5. Privilegios sobre las vistas (riesgo: escritura de anon vía appointment_slots).
SELECT table_name, grantee, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privilegios
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name IN ('appointment_slots')
GROUP BY table_name, grantee
ORDER BY 1, 2;

SELECT table_name, is_updatable, is_insertable_into
FROM information_schema.views WHERE table_schema = 'public';

-- 6. Funciones SECURITY DEFINER y su search_path.
SELECT p.oid::regprocedure AS funcion, p.prosecdef AS security_definer, p.proconfig
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
ORDER BY 1;

-- 7. Cuerpo real de get_practitioner_patients (no está versionado).
SELECT pg_get_functiondef('public.get_practitioner_patients(uuid)'::regprocedure);

-- 8. RLS habilitado por tabla.
SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
ORDER BY 1;

-- 9. UNIQUE de 013 (los upserts del coach dependen de ellos).
SELECT conrelid::regclass AS tabla, conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE contype = 'u' AND conrelid IN ('public.weight_logs'::regclass, 'public.habit_logs'::regclass);

-- 10. FKs hacia auth.users y su ON DELETE (012).
SELECT conrelid::regclass AS tabla, conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE contype = 'f' AND confrelid = 'auth.users'::regclass
ORDER BY 1;

-- 11. Triggers de public (updated_at, etc.) y el de auth.users (024).
SELECT event_object_schema, event_object_table, trigger_name, action_statement
FROM information_schema.triggers
WHERE event_object_schema IN ('public', 'auth')
ORDER BY 1, 2, 3;
