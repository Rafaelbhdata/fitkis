-- ROLLBACK de 046_assessment.sql — se pierden evaluaciones y columnas nuevas del perfil.
-- SOLO si el precheck (prod-verification-queries / snapshot) confirmó que estas columnas
-- NO existían en prod antes de 046; si alguna ya existía, quitarla de este archivo.
DROP TABLE IF EXISTS public.athlete_assessments;
ALTER TABLE public.user_profiles
  DROP COLUMN IF EXISTS activity_level,
  DROP COLUMN IF EXISTS units,
  DROP COLUMN IF EXISTS locale,
  DROP COLUMN IF EXISTS primary_sport,
  DROP COLUMN IF EXISTS secondary_sports,
  DROP COLUMN IF EXISTS goals_secondary,
  DROP COLUMN IF EXISTS target_date;
