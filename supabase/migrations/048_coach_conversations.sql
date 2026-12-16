-- ============================================================================
-- 048 · Coach IA: conversaciones persistentes + idempotencia de escrituras
-- ============================================================================
-- Contrato: fitkis-mobile/docs/DATABASE_CHANGES.md (sección Coach).
-- Todo es SOLO del dueño: el profesional no lee las conversaciones del coach.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.coach_conversations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title      TEXT CHECK (title IS NULL OR char_length(title) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT coach_conversations_id_user_key UNIQUE (id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_coach_conversations_user_updated
  ON public.coach_conversations(user_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_coach_conversations_updated_at ON public.coach_conversations;
CREATE TRIGGER trg_coach_conversations_updated_at
  BEFORE UPDATE ON public.coach_conversations
  FOR EACH ROW EXECUTE FUNCTION public.a360_touch_updated_at();

ALTER TABLE public.coach_conversations ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own coach conversations" ON public.coach_conversations
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.coach_messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL,
  user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL CHECK (char_length(content) <= 20000),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- FK compuesta: el mensaje pertenece a una conversación del mismo usuario.
  CONSTRAINT coach_messages_conversation_fkey
    FOREIGN KEY (conversation_id, user_id)
    REFERENCES public.coach_conversations(id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_coach_messages_conversation_created
  ON public.coach_messages(conversation_id, created_at);

ALTER TABLE public.coach_messages ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users manage own coach messages" ON public.coach_messages
    FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- coach_tool_writes: una fila por escritura ejecutada por una tool del coach.
-- La clave se deriva de (usuario, request, tool, args canónicos) en
-- lib/coach/idempotency.ts. Ajuste al contrato: UNIQUE (user_id,
-- idempotency_key) en vez de UNIQUE global, para que nadie pueda "ocupar"
-- la clave de otro usuario.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.coach_tool_writes (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 128),
  tool            TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT coach_tool_writes_user_key UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_coach_tool_writes_created ON public.coach_tool_writes(created_at);

ALTER TABLE public.coach_tool_writes ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Users read own coach tool writes" ON public.coach_tool_writes
    FOR SELECT USING (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Users insert own coach tool writes" ON public.coach_tool_writes
    FOR INSERT WITH CHECK (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Users delete own coach tool writes" ON public.coach_tool_writes
    FOR DELETE USING (auth.uid() = user_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
