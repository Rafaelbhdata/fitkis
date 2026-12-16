// lib/booking/validation.ts
//
// Validación estricta del POST público /api/book-appointment (lo usan la
// página /agendar/[id] y la app móvil). Los mensajes de error son los que ya
// mostraban ambos clientes; el contrato de respuesta { error } no cambia.
//
// Además del formato, corta el uso como relay de correo: el nombre y las
// notas viajan en el email de confirmación, así que no se aceptan enlaces
// ni HTML.

export const HONEYPOT_FIELD = 'website_hp'

export type BookingInput = {
  practitioner_id: string
  patient_name: string
  patient_email: string
  starts_at: string
  notes?: string
  reschedule_id?: string
}

export type BookingValidation =
  | { ok: true; value: BookingInput }
  | { ok: false; error: string; honeypot?: true }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[a-z]{2,24}$/i
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/
// Enlaces explícitos o dominios "sueltos" típicos de spam.
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|net|org|info|io|ly|xyz|top|site|online|ru|cn|mx|co|me|app|link|click|biz|shop)\b)/i
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g
// eslint-disable-next-line no-control-regex
const ANY_CONTROL_RE = /[\u0000-\u001F\u007F]/

export const MAX_BOOKING_AHEAD_MS = 90 * 24 * 60 * 60 * 1000

export function validateBookingInput(raw: unknown, nowMs: number): BookingValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Faltan campos requeridos.' }
  const body = raw as Record<string, unknown>

  // Honeypot: campo oculto que una persona nunca llena.
  const hp = body[HONEYPOT_FIELD]
  if (typeof hp === 'string' && hp.trim() !== '') {
    return { ok: false, error: 'No se pudo procesar la solicitud.', honeypot: true }
  }

  const { practitioner_id, patient_name, patient_email, starts_at, notes, reschedule_id } = body
  if (!practitioner_id || !patient_name || !patient_email || !starts_at) {
    return { ok: false, error: 'Faltan campos requeridos.' }
  }
  if (typeof practitioner_id !== 'string' || !UUID_RE.test(practitioner_id)) {
    return { ok: false, error: 'Nutriólogo no encontrado.' }
  }

  if (typeof patient_name !== 'string') return { ok: false, error: 'Nombre inválido.' }
  const name = patient_name.replace(/\s+/g, ' ').trim()
  if (name.length < 2 || name.length > 100 || ANY_CONTROL_RE.test(patient_name.replace(/[\t\n\r ]/g, ' '))
    || /[<>{}[\]\\]/.test(name) || URL_RE.test(name) || name.includes('@')) {
    return { ok: false, error: 'Nombre inválido.' }
  }

  if (typeof patient_email !== 'string') return { ok: false, error: 'Email inválido.' }
  const email = patient_email.trim()
  if (email.length > 254 || ANY_CONTROL_RE.test(email) || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'Email inválido.' }
  }

  let cleanNotes: string | undefined
  if (notes !== undefined && notes !== null) {
    if (typeof notes !== 'string' || notes.length > 1000) return { ok: false, error: 'Notas demasiado largas.' }
    const n = notes.replace(CONTROL_RE, '').trim()
    if (URL_RE.test(n) || /[<>]/.test(n)) return { ok: false, error: 'Las notas no pueden incluir enlaces ni HTML.' }
    cleanNotes = n || undefined
  }

  if (typeof starts_at !== 'string' || !ISO_DATETIME_RE.test(starts_at)) return { ok: false, error: 'Fecha inválida.' }
  const startMs = new Date(starts_at).getTime()
  if (!Number.isFinite(startMs)) return { ok: false, error: 'Fecha inválida.' }
  if (startMs < nowMs - 60_000 || startMs > nowMs + MAX_BOOKING_AHEAD_MS) {
    return { ok: false, error: 'Fecha fuera de rango.' }
  }

  let resched: string | undefined
  if (reschedule_id !== undefined && reschedule_id !== null && reschedule_id !== '') {
    if (typeof reschedule_id !== 'string' || !UUID_RE.test(reschedule_id)) return { ok: false, error: 'Solicitud inválida.' }
    resched = reschedule_id
  }

  return {
    ok: true,
    value: {
      practitioner_id,
      patient_name: name,
      patient_email: email,
      starts_at,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      ...(resched ? { reschedule_id: resched } : {}),
    },
  }
}

/** Escape para interpolar texto de usuario en el HTML del email. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
