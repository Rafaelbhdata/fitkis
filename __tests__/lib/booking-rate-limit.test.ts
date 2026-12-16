import type { SupabaseClient } from '@supabase/supabase-js'
import {
  MemoryRateLimitStore,
  SupabaseRateLimitStore,
  checkAndRecord,
  hashRateKey,
  getClientIp,
  BOOKING_RULES,
  type RateRule,
} from '@/lib/rate-limit'
import { validateBookingInput, escapeHtml, HONEYPOT_FIELD, MAX_BOOKING_AHEAD_MS } from '@/lib/booking/validation'

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 15, 18, 0, 0)

describe('rate limit — ventana deslizante', () => {
  const rules: RateRule[] = [{ scope: 'email', limit: 3, windowMs: 60 * MIN }]

  it('permite hasta el límite y bloquea el siguiente', async () => {
    const store = new MemoryRateLimitStore()
    const keys = { email: 'h1' }
    for (let i = 0; i < 3; i++) expect((await checkAndRecord(store, keys, rules, NOW + i)).allowed).toBe(true)
    const blocked = await checkAndRecord(store, keys, rules, NOW + 10)
    expect(blocked).toEqual({ allowed: false, scope: 'email', retryAfterSec: 3600 })
  })

  it('la ventana se libera con el tiempo y los rechazos no alargan el bloqueo', async () => {
    const store = new MemoryRateLimitStore()
    const keys = { email: 'h2' }
    for (let i = 0; i < 3; i++) await checkAndRecord(store, keys, rules, NOW)
    for (let i = 0; i < 5; i++) await checkAndRecord(store, keys, rules, NOW + 30 * MIN) // rechazados
    expect((await checkAndRecord(store, keys, rules, NOW + 61 * MIN)).allowed).toBe(true)
  })

  it('claves distintas no se afectan entre sí; scopes ausentes se ignoran', async () => {
    const store = new MemoryRateLimitStore()
    for (let i = 0; i < 3; i++) await checkAndRecord(store, { email: 'a' }, rules, NOW)
    expect((await checkAndRecord(store, { email: 'b' }, rules, NOW)).allowed).toBe(true)
    expect((await checkAndRecord(store, { ip: 'x' }, rules, NOW)).allowed).toBe(true)
  })

  it('reglas de booking: por IP 10 en 10 min, por email 3 por hora', async () => {
    const store = new MemoryRateLimitStore()
    let allowed = 0
    for (let i = 0; i < 12; i++) {
      // emails distintos, misma IP
      const r = await checkAndRecord(store, { ip: 'same-ip', email: `e${i}` }, BOOKING_RULES, NOW + i)
      if (r.allowed) allowed++
    }
    expect(allowed).toBe(10)
    const s2 = new MemoryRateLimitStore()
    let byEmail = 0
    for (let i = 0; i < 5; i++) {
      const r = await checkAndRecord(s2, { ip: `ip${i}`, email: 'victima' }, BOOKING_RULES, NOW + i)
      if (r.allowed) byEmail++
    }
    expect(byEmail).toBe(3)
  })

  it('si la tabla no existe, cae a memoria y sigue limitando', async () => {
    const missing = { code: 'PGRST205', message: 'not found' }
    const chain = {
      select: () => chain, eq: () => chain,
      gte: async () => ({ count: null, error: missing }),
    }
    const admin = { from: () => ({ ...chain, insert: async () => ({ error: missing }) }) } as unknown as SupabaseClient
    const store = new SupabaseRateLimitStore(admin, new MemoryRateLimitStore())
    const r = [{ scope: 'email' as const, limit: 2, windowMs: 60 * MIN }]
    expect((await checkAndRecord(store, { email: 'k' }, r, NOW)).allowed).toBe(true)
    expect((await checkAndRecord(store, { email: 'k' }, r, NOW + 1)).allowed).toBe(true)
    expect((await checkAndRecord(store, { email: 'k' }, r, NOW + 2)).allowed).toBe(false)
  })

  it('hash estable, normalizado y sin el valor en claro', () => {
    const a = hashRateKey('email', ' Ana@Example.com ', 'salt')
    expect(a).toBe(hashRateKey('email', 'ana@example.com', 'salt'))
    expect(a).not.toBe(hashRateKey('ip', 'ana@example.com', 'salt'))
    expect(a).not.toBe(hashRateKey('email', 'ana@example.com', 'otra'))
    expect(a).not.toContain('ana')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  it('IP del cliente desde x-forwarded-for', () => {
    expect(getClientIp(new Headers({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }))).toBe('203.0.113.5')
    expect(getClientIp(new Headers({ 'x-real-ip': '198.51.100.7' }))).toBe('198.51.100.7')
    expect(getClientIp(new Headers())).toBe('unknown')
  })
})

describe('booking — validación estricta', () => {
  const base = {
    practitioner_id: '3f2b9c1e-8a4d-4f6b-9c2e-1a2b3c4d5e6f',
    patient_name: 'Ana López',
    patient_email: 'ana@example.com',
    starts_at: new Date(NOW + 24 * 60 * MIN).toISOString(),
  }

  it('acepta el payload que mandan la página pública y el móvil', () => {
    const r = validateBookingInput({ ...base, notes: 'Primera consulta', reschedule_id: undefined }, NOW)
    expect(r).toEqual({ ok: true, value: { ...base, notes: 'Primera consulta' } })
  })

  it('honeypot lleno → rechazo genérico marcado', () => {
    const r = validateBookingInput({ ...base, [HONEYPOT_FIELD]: 'http://spam' }, NOW)
    expect(r).toEqual({ ok: false, error: 'No se pudo procesar la solicitud.', honeypot: true })
    expect(validateBookingInput({ ...base, [HONEYPOT_FIELD]: '' }, NOW).ok).toBe(true)
  })

  it('mantiene los mensajes de error que ya muestran los clientes', () => {
    expect(validateBookingInput({ ...base, patient_email: '' }, NOW)).toMatchObject({ error: 'Faltan campos requeridos.' })
    expect(validateBookingInput({ ...base, patient_email: 'no-es-email' }, NOW)).toMatchObject({ error: 'Email inválido.' })
    expect(validateBookingInput({ ...base, notes: 'x'.repeat(1001) }, NOW)).toMatchObject({ error: 'Notas demasiado largas.' })
    expect(validateBookingInput({ ...base, starts_at: 'mañana' }, NOW)).toMatchObject({ error: 'Fecha inválida.' })
    expect(validateBookingInput({ ...base, starts_at: new Date(NOW - 10 * MIN).toISOString() }, NOW)).toMatchObject({ error: 'Fecha fuera de rango.' })
    expect(validateBookingInput({ ...base, starts_at: new Date(NOW + MAX_BOOKING_AHEAD_MS + MIN).toISOString() }, NOW)).toMatchObject({ error: 'Fecha fuera de rango.' })
  })

  it('bloquea el uso como relay de correo (enlaces / HTML / headers)', () => {
    expect(validateBookingInput({ ...base, patient_name: 'Gana dinero en https://spam.example' }, NOW)).toMatchObject({ error: 'Nombre inválido.' })
    expect(validateBookingInput({ ...base, patient_name: 'visita bit.ly/xyz' }, NOW)).toMatchObject({ error: 'Nombre inválido.' })
    expect(validateBookingInput({ ...base, patient_name: '<b>Ana</b>' }, NOW)).toMatchObject({ error: 'Nombre inválido.' })
    expect(validateBookingInput({ ...base, patient_name: 'a' }, NOW)).toMatchObject({ error: 'Nombre inválido.' })
    expect(validateBookingInput({ ...base, notes: 'entra a www.spam.com' }, NOW).ok).toBe(false)
    expect(validateBookingInput({ ...base, notes: '<a href=x>clic</a>' }, NOW).ok).toBe(false)
    expect(validateBookingInput({ ...base, patient_email: 'ana@example.com\r\nBcc: x@y.com' }, NOW)).toMatchObject({ error: 'Email inválido.' })
  })

  it('ids con formato UUID', () => {
    expect(validateBookingInput({ ...base, practitioner_id: 'abc' }, NOW)).toMatchObject({ error: 'Nutriólogo no encontrado.' })
    expect(validateBookingInput({ ...base, reschedule_id: 'abc' }, NOW)).toMatchObject({ error: 'Solicitud inválida.' })
    expect(validateBookingInput({ ...base, reschedule_id: '' }, NOW).ok).toBe(true)
  })

  it('normaliza espacios del nombre y acepta acentos/ñ', () => {
    const r = validateBookingInput({ ...base, patient_name: '  María   José Peña  ' }, NOW)
    expect(r).toMatchObject({ ok: true, value: { patient_name: 'María José Peña' } })
  })

  it('escapeHtml neutraliza HTML del usuario en el email', () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">&`)).toBe('&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;')
  })
})
