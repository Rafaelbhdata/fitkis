-- ROLLBACK de 047_training.sql — se pierden cardio_sessions, training_plan_versions y
-- RPE/RIR/unidad de session_sets (respaldar antes). El build #27 no los usa.
-- El CHECK de gym_sessions.routine_type NO se restaura a la lista legacy
-- (upper_a/upper_b/lower_a/lower_b): fallaría si ya hay sesiones fb_a/ppl_… y volvería
-- a romper el guardado de esas rutinas en la app publicada. Se deja
-- gym_sessions_routine_type_len_check.
DROP TABLE IF EXISTS public.training_plan_versions;
DROP TABLE IF EXISTS public.cardio_sessions;
ALTER TABLE public.session_sets
  DROP COLUMN IF EXISTS rpe,
  DROP COLUMN IF EXISTS rir,
  DROP COLUMN IF EXISTS unit;
