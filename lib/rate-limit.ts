// lib/rate-limit.ts
//
// Rate limit de ventana deslizante por "scope" (ip / email). Se guardan
// HASHES (sha256 con sal del servidor), nunca la IP o el email en claro.
//
// Store principal: tabla booking_rate_limits (migración 049, solo service
// role). Si la tabla no existe o la BD falla, cae a un store en memoria
// (por instancia serverless: mejor esfuerzo, pero nunca deja el endpoint
// sin límite ni lo tumba).

import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingSchemaError } from '@/lib/db-errors'

export type RateScope = 'ip' | 'email'
export type RateRule = { scope: RateScope; limit: number; windowMs: number }

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/**
 * Límites de POST /api/book-appointment (generosos para humanos, duros para un
 * relay). Por IP es más laxo porque en móvil hay CGNAT (muchos usuarios
 * detrás de la misma IP del operador); el límite fuerte es por email destino.
 */
export const BOOKING_RULES: readonly RateRule[] = [
  { scope: 'ip', limit: 10, windowMs: 10 * MIN },
  { scope: 'ip', limit: 40, windowMs: DAY },
  { scope: 'email', limit: 3, windowMs: HOUR },
  { scope: 'email', limit: 8, windowMs: DAY },
]

export interface RateLimitStore {
  count(scope: RateScope, keyHash: string, sinceMs: number): Promise<number>
  record(scope: RateScope, keyHash: string, atMs: number): Promise<void>
}

export class MemoryRateLimitStore implements RateLimitStore {
  private hits = new Map<string, number[]>()
  constructor(private readonly maxAgeMs = DAY) {}

  async count(scope: RateScope, keyHash: string, sinceMs: number): Promise<number> {
    return (this.hits.get(`${scope}:${keyHash}`) ?? []).filter((t) => t >= sinceMs).length
  }

  async record(scope: RateScope, keyHash: string, atMs: number): Promise<void> {
    const k = `${scope}:${keyHash}`
    const list = (this.hits.get(k) ?? []).filter((t) => t >= atMs - this.maxAgeMs)
    list.push(atMs)
    this.hits.set(k, list)
    if (this.hits.size > 10_000) this.prune(atMs)
  }

  private prune(nowMs: number) {
    this.hits.forEach((list, k) => {
      const kept = list.filter((t) => t >= nowMs - this.maxAgeMs)
      if (kept.length) this.hits.set(k, kept)
      else this.hits.delete(k)
    })
  }
}

export class SupabaseRateLimitStore implements RateLimitStore {
  private degraded = false
  constructor(
    private readonly admin: SupabaseClient,
    private readonly fallback: RateLimitStore,
    private readonly table = 'booking_rate_limits',
  ) {}

  private degrade(err: { code?: string; message?: string }) {
    if (!this.degraded && !isMissingSchemaError(err)) console.error('[rate-limit] BD no disponible, uso memoria:', err.code, err.message)
    this.degraded = true
  }

  async count(scope: RateScope, keyHash: string, sinceMs: number): Promise<number> {
    if (this.degraded) return this.fallback.count(scope, keyHash, sinceMs)
    const { count, error } = await this.admin
      .from(this.table)
      .select('id', { count: 'exact', head: true })
      .eq('scope', scope)
      .eq('key_hash', keyHash)
      .gte('created_at', new Date(sinceMs).toISOString())
    if (error) {
      this.degrade(error)
      return this.fallback.count(scope, keyHash, sinceMs)
    }
    return count ?? 0
  }

  async record(scope: RateScope, keyHash: string, atMs: number): Promise<void> {
    // La memoria registra siempre: si la BD cae a mitad del día, el fallback
    // ya tiene historial de esta instancia.
    await this.fallback.record(scope, keyHash, atMs)
    if (this.degraded) return
    const { error } = await this.admin
      .from(this.table)
      .insert({ scope, key_hash: keyHash, created_at: new Date(atMs).toISOString() })
    if (error) {
      this.degrade(error)
      return
    }
    // Limpieza oportunista de filas viejas (~2% de las escrituras).
    if (Math.random() < 0.02) {
      await this.admin.from(this.table).delete().lt('created_at', new Date(atMs - 2 * DAY).toISOString())
    }
  }
}

export function hashRateKey(scope: RateScope, value: string, salt: string): string {
  return createHash('sha256').update(`${salt}|${scope}|${value.trim().toLowerCase()}`).digest('hex')
}

export type RateDecision =
  | { allowed: true }
  | { allowed: false; scope: RateScope; retryAfterSec: number }

/**
 * Verifica TODAS las reglas y, solo si pasan, registra el intento en cada
 * scope presente. Un intento rechazado no se registra (no alarga el bloqueo).
 */
export async function checkAndRecord(
  store: RateLimitStore,
  keys: Partial<Record<RateScope, string>>,
  rules: readonly RateRule[],
  nowMs: number,
): Promise<RateDecision> {
  for (const rule of rules) {
    const key = keys[rule.scope]
    if (!key) continue
    const n = await store.count(rule.scope, key, nowMs - rule.windowMs)
    if (n >= rule.limit) return { allowed: false, scope: rule.scope, retryAfterSec: Math.ceil(rule.windowMs / 1000) }
  }
  for (const scope of Object.keys(keys) as RateScope[]) {
    const key = keys[scope]
    if (key) await store.record(scope, key, nowMs)
  }
  return { allowed: true }
}

/** IP del cliente detrás del proxy de Vercel (primer valor de x-forwarded-for). */
export function getClientIp(headers: Headers): string {
  const xff = headers.get('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }
  return headers.get('x-real-ip')?.trim() || 'unknown'
}
