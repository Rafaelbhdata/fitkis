// lib/coach/idempotency.ts
//
// Idempotencia de escrituras del coach. Problema: el móvil reintenta (timeout
// de 30 s, doble tap) y el modelo puede repetir la misma tool en un request;
// sin esto un "comí una manzana" se registraba dos veces.
//
// Clave de escritura = sha256(requestKey | tool | args canónicos).
//   * requestKey: `Idempotency-Key` del cliente si lo manda; si no, se deriva
//     del usuario + historial (largo y último mensaje) + ventana de 10 min.
//   * Se guarda en coach_tool_writes con UNIQUE (user_id, idempotency_key).
//   * Si la tabla no existe (prod detrás de las migraciones) se sigue sin
//     idempotencia: nunca bloquea la escritura.

import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingSchemaError, isUniqueViolation } from '@/lib/db-errors'

export const DERIVED_KEY_WINDOW_MS = 10 * 60 * 1000

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** JSON con llaves ordenadas: el mismo objeto produce siempre el mismo texto. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`
}

const CLIENT_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/

export function deriveRequestKey(args: {
  userId: string
  messages: { role: string; content: unknown }[]
  clientKey?: string | null
  nowMs: number
}): string {
  const { userId, messages, clientKey, nowMs } = args
  if (clientKey && CLIENT_KEY_RE.test(clientKey)) return sha256(`client|${userId}|${clientKey}`)
  const last = messages[messages.length - 1]
  const bucket = Math.floor(nowMs / DERIVED_KEY_WINDOW_MS)
  return sha256(`derived|${userId}|${messages.length}|${canonicalJson(last?.content ?? null)}|${bucket}`)
}

/** `confirmed` no forma parte de la identidad de la escritura. */
export function toolWriteKey(requestKey: string, tool: string, args: Record<string, unknown>): string {
  const { confirmed: _ignored, ...rest } = args
  return sha256(`${requestKey}|${tool}|${canonicalJson(rest)}`)
}

export type ClaimResult = 'claimed' | 'duplicate' | 'unavailable'

export async function claimToolWrite(
  supabase: SupabaseClient,
  userId: string,
  key: string,
  tool: string,
): Promise<ClaimResult> {
  const { error } = await supabase
    .from('coach_tool_writes')
    .insert({ user_id: userId, idempotency_key: key, tool })
  if (!error) return 'claimed'
  if (isUniqueViolation(error)) return 'duplicate'
  if (!isMissingSchemaError(error)) console.error('[coach] claimToolWrite:', error.code, error.message)
  return 'unavailable'
}

/** Si la escritura falló, libera la clave para que un reintento pueda pasar. */
export async function releaseToolWrite(supabase: SupabaseClient, userId: string, key: string): Promise<void> {
  const { error } = await supabase
    .from('coach_tool_writes')
    .delete()
    .eq('user_id', userId)
    .eq('idempotency_key', key)
  if (error && !isMissingSchemaError(error)) console.error('[coach] releaseToolWrite:', error.code, error.message)
}
