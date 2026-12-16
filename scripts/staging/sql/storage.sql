-- scripts/staging/sql/storage.sql
--
-- Buckets de Storage que necesita la app + sus policies. Idempotente.
-- Es UN solo bloque DO porque `supabase db query -f` ejecuta el archivo como
-- una sentencia preparada (no admite varios comandos sueltos).
--
-- Estado en PRODUCCIÓN (lectura 2026-12-15, listBuckets con service role):
--   progress-photos (privado) · inbody-scans (privado). `plate-analysis` NO
--   existe en prod: solo lo referencia /api/delete-account (limpieza). Se crea
--   aquí privado para que esa ruta no falle en staging; nada sube archivos ahí.
--
-- inbody-scans ya lo crean las migraciones 022 (bucket + policies del dueño)
-- y 039 (policies del profesional vinculado); aquí solo se asegura que exista.
--
-- Convención de rutas (móvil y web): `<auth.uid()>/<archivo>.jpg`.

DO $staging_storage$
DECLARE
  b   TEXT;
  lbl TEXT;
BEGIN
  INSERT INTO storage.buckets (id, name, public)
  VALUES
    ('progress-photos', 'progress-photos', false),
    ('inbody-scans',    'inbody-scans',    false),
    ('plate-analysis',  'plate-analysis',  false)
  ON CONFLICT (id) DO UPDATE SET public = false;

  -- Policies del dueño (carpeta = auth.uid()) para progress-photos y plate-analysis.
  FOREACH b IN ARRAY ARRAY['progress-photos', 'plate-analysis'] LOOP
    lbl := CASE b WHEN 'progress-photos' THEN 'progress photos' ELSE 'plate photos' END;

    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', 'users read own ' || lbl);
    EXECUTE format(
      'CREATE POLICY %I ON storage.objects FOR SELECT TO authenticated
         USING (bucket_id = %L AND (storage.foldername(name))[1] = auth.uid()::text)',
      'users read own ' || lbl, b);

    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', 'users upload own ' || lbl);
    EXECUTE format(
      'CREATE POLICY %I ON storage.objects FOR INSERT TO authenticated
         WITH CHECK (bucket_id = %L AND (storage.foldername(name))[1] = auth.uid()::text)',
      'users upload own ' || lbl, b);

    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', 'users delete own ' || lbl);
    EXECUTE format(
      'CREATE POLICY %I ON storage.objects FOR DELETE TO authenticated
         USING (bucket_id = %L AND (storage.foldername(name))[1] = auth.uid()::text)',
      'users delete own ' || lbl, b);
  END LOOP;
END
$staging_storage$;
