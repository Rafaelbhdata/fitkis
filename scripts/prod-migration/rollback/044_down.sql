-- ROLLBACK de 044_nutrition_entries_targets.sql — se pierden los macros por alimento
-- (food_entries) y los objetivos de macros de diet_configs. Las filas de food_logs
-- (equivalentes, lo que lee el build #27) se CONSERVAN: solo se quita entry_id.
ALTER TABLE public.food_logs DROP CONSTRAINT IF EXISTS food_logs_entry_id_fkey;
DROP INDEX IF EXISTS public.idx_food_logs_entry;
ALTER TABLE public.food_logs DROP COLUMN IF EXISTS entry_id;
DROP TABLE IF EXISTS public.food_entries;
ALTER TABLE public.diet_configs
  DROP COLUMN IF EXISTS plan_mode,
  DROP COLUMN IF EXISTS kcal_target,
  DROP COLUMN IF EXISTS protein_g_target,
  DROP COLUMN IF EXISTS carbs_g_target,
  DROP COLUMN IF EXISTS fat_g_target,
  DROP COLUMN IF EXISTS fiber_g_target,
  DROP COLUMN IF EXISTS target_source,
  DROP COLUMN IF EXISTS calc_meta;
