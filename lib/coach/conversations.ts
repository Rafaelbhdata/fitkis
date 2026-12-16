// lib/coach/conversations.ts
//
// Persistencia de conversaciones del coach (migración 048). Todo pasa por el
// cliente Supabase del usuario (RLS solo dueño). Si las tablas no existen en
// el entorno, las funciones devuelven 'unavailable' y el chat sigue
// funcionando sin historial.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingSchemaError } from '@/lib/db-errors'

export type ConversationRow = { id: string; title: string | null; created_at: string; updated_at: string }
export type MessageRow = { id: string; role: 'user' | 'assistant'; content: string; created_at: string }

export type Result<T> = { status: 'ok'; data: T } | { status: 'not_found' } | { status: 'unavailable' } | { status: 'error'; message: string }

const MAX_TITLE = 80
const MAX_STORED_CONTENT = 20000

function fromError<T>(error: { code?: string; message?: string }): Result<T> {
  if (isMissingSchemaError(error)) return { status: 'unavailable' }
  console.error('[coach/conversations]', error.code, error.message)
  return { status: 'error', message: 'Error de base de datos' }
}

export function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > MAX_TITLE ? `${clean.slice(0, MAX_TITLE - 1)}…` : clean || 'Conversación'
}

export async function listConversations(supabase: SupabaseClient, userId: string, limit = 20): Promise<Result<ConversationRow[]>> {
  const { data, error } = await supabase
    .from('coach_conversations')
    .select('id, title, created_at, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(limit)
  if (error) return fromError(error)
  return { status: 'ok', data: (data ?? []) as ConversationRow[] }
}

export async function createConversation(supabase: SupabaseClient, userId: string, title: string | null): Promise<Result<ConversationRow>> {
  const { data, error } = await supabase
    .from('coach_conversations')
    .insert({ user_id: userId, title: title ? titleFrom(title) : null })
    .select('id, title, created_at, updated_at')
    .single()
  if (error) return fromError(error)
  return { status: 'ok', data: data as ConversationRow }
}

export async function getConversation(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  messageLimit = 200,
): Promise<Result<{ conversation: ConversationRow; messages: MessageRow[] }>> {
  const { data: conv, error } = await supabase
    .from('coach_conversations')
    .select('id, title, created_at, updated_at')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) return fromError(error)
  if (!conv) return { status: 'not_found' }
  const { data: msgs, error: mErr } = await supabase
    .from('coach_messages')
    .select('id, role, content, created_at')
    .eq('conversation_id', id)
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(messageLimit)
  if (mErr) return fromError(mErr)
  return { status: 'ok', data: { conversation: conv as ConversationRow, messages: (msgs ?? []) as MessageRow[] } }
}

export async function deleteConversation(supabase: SupabaseClient, userId: string, id: string): Promise<Result<null>> {
  const { data, error } = await supabase
    .from('coach_conversations')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id')
  if (error) return fromError(error)
  if (!data || data.length === 0) return { status: 'not_found' }
  return { status: 'ok', data: null }
}

/** Guarda el último mensaje del usuario y la respuesta del coach. Best-effort. */
export async function persistExchange(
  supabase: SupabaseClient,
  userId: string,
  conversationId: string,
  userText: string,
  assistantText: string,
): Promise<Result<null>> {
  const now = Date.now()
  const { error } = await supabase.from('coach_messages').insert([
    { conversation_id: conversationId, user_id: userId, role: 'user', content: userText.slice(0, MAX_STORED_CONTENT), created_at: new Date(now).toISOString() },
    { conversation_id: conversationId, user_id: userId, role: 'assistant', content: assistantText.slice(0, MAX_STORED_CONTENT), created_at: new Date(now + 1).toISOString() },
  ])
  if (error) return fromError(error)
  const { error: uErr } = await supabase
    .from('coach_conversations')
    .update({ updated_at: new Date(now).toISOString() })
    .eq('id', conversationId)
    .eq('user_id', userId)
  if (uErr) return fromError(uErr)
  return { status: 'ok', data: null }
}
