-- scripts/staging/sql/capture-auth-storage-extras.sql
--
-- SOLO LECTURA. Genera, como texto SQL restaurable, lo que `supabase db dump`
-- (schema) NO incluye porque excluye los esquemas `storage` y `auth`:
--   * policies RLS sobre storage.objects (inbody-scans, progress-photos, …)
--   * triggers propios sobre auth.users (on_auth_user_created → handle_new_user)
-- Verificado 2026-12-15 en Supabase local: sin este archivo, una restauración
-- desde dump deja Storage sin policies y el alta de usuarios sin trigger.
--
-- Uso:
--   supabase db query --db-url "$DB" -o json -f scripts/staging/sql/capture-auth-storage-extras.sql > extras.json
--   (o en el SQL editor: copiar la columna `stmt` a extras.sql)

SELECT stmt FROM (
  SELECT 1 AS o,
         format('DROP POLICY IF EXISTS %I ON %I.%I;', policyname, schemaname, tablename) || E'\n' ||
         format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s;', policyname, schemaname, tablename, permissive, cmd,
                array_to_string(ARRAY(SELECT quote_ident(r) FROM unnest(roles) r), ', '),
                coalesce(' USING (' || qual || ')', ''), coalesce(' WITH CHECK (' || with_check || ')', '')) AS stmt
  FROM pg_policies
  WHERE schemaname = 'storage'
  UNION ALL
  SELECT 2,
         format('DROP TRIGGER IF EXISTS %I ON auth.users;', tgname) || E'\n' || pg_get_triggerdef(oid) || ';'
  FROM pg_trigger
  WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal
) s
ORDER BY o, stmt
