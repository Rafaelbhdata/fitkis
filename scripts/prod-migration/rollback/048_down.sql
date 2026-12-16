-- ROLLBACK de 048_coach_conversations.sql — se pierden conversaciones/mensajes del coach
-- guardados por la app nueva (respaldar antes: ver runbook §7). El build #27 no las usa.
DROP TABLE IF EXISTS public.coach_messages;
DROP TABLE IF EXISTS public.coach_tool_writes;
DROP TABLE IF EXISTS public.coach_conversations;
