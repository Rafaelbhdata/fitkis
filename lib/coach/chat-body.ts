// lib/coach/chat-body.ts
//
// Validación del payload de POST /api/chat. El cliente solo puede mandar texto
// plano con roles user/assistant. Bloques tool_use/tool_result inyectados por
// un cliente malicioso se rechazan: los resultados de herramientas solo los
// genera el servidor.

import { isUuid } from './validation'

export const MAX_MESSAGES = 50
export const MAX_MESSAGE_CHARS = 8000
export const MAX_TOTAL_CHARS = 60000

export type ChatMessage = { role: 'user' | 'assistant'; content: string }

export type ChatBody = {
  messages: ChatMessage[]
  conversationId: string | null
  clientKey: string | null
}

export function parseChatBody(
  raw: unknown,
  headerKey: string | null,
): { ok: true; value: ChatBody } | { ok: false; status: number; error: string } {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const messages = body.messages
  if (!Array.isArray(messages) || messages.length === 0) return { ok: false, status: 400, error: 'messages requerido' }
  if (messages.length > MAX_MESSAGES) return { ok: false, status: 413, error: 'Historial demasiado largo' }

  let total = 0
  const clean: ChatMessage[] = []
  for (const m of messages) {
    const role = (m as { role?: unknown } | null)?.role
    const content = (m as { content?: unknown } | null)?.content
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') {
      return { ok: false, status: 400, error: 'Formato de mensajes inválido' }
    }
    if (content.length > MAX_MESSAGE_CHARS) return { ok: false, status: 413, error: 'Mensaje demasiado largo' }
    total += content.length
    if (content.trim().length === 0) continue
    clean.push({ role, content })
  }
  if (total > MAX_TOTAL_CHARS) return { ok: false, status: 413, error: 'Historial demasiado largo' }

  // La API exige que el primer mensaje sea del usuario.
  while (clean.length > 0 && clean[0].role !== 'user') clean.shift()
  if (clean.length === 0 || clean[clean.length - 1].role !== 'user') {
    return { ok: false, status: 400, error: 'El último mensaje debe ser del usuario' }
  }

  const conversationId = body.conversation_id
  if (conversationId !== undefined && conversationId !== null && !isUuid(conversationId)) {
    return { ok: false, status: 400, error: 'conversation_id inválido' }
  }
  const clientKey = headerKey ?? (typeof body.request_id === 'string' ? body.request_id : null)
  return {
    ok: true,
    value: { messages: clean, conversationId: (conversationId as string | null | undefined) ?? null, clientKey },
  }
}
