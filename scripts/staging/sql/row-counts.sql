-- scripts/staging/sql/row-counts.sql
--
-- SOLO LECTURA. Conteo exacto de filas por tabla (public + auth.users/identities
-- + storage.objects/buckets). Se corre antes del backup y después de restaurarlo
-- para comprobar que el backup está completo (deben coincidir 1:1).
--   supabase db query --db-url "$DB" -o json -f scripts/staging/sql/row-counts.sql > counts.json

SELECT table_schema || '.' || table_name AS t,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint AS n
FROM information_schema.tables
WHERE (table_schema = 'public' AND table_type = 'BASE TABLE')
   OR (table_schema || '.' || table_name IN ('auth.users', 'auth.identities', 'storage.objects', 'storage.buckets'))
ORDER BY 1
