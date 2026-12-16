// lib/coach/validation.ts
//
// Validación server-side de los inputs de las tools del coach. El modelo
// propone argumentos; aquí se decide si son aceptables ANTES de tocar la BD.
// Todas las funciones son puras (testeables sin red).

export type Valid<T> = { ok: true; value: T } | { ok: false; error: string }

const ok = <T>(value: T): Valid<T> => ({ ok: true, value })
const fail = <T = never>(error: string): Valid<T> => ({ ok: false, error })

export const VALID_MEALS = ['desayuno', 'snack1', 'comida', 'snack2', 'cena', 'snack3'] as const
export const VALID_GROUPS = ['verdura', 'fruta', 'carb', 'proteina', 'grasa', 'leguminosa'] as const
export const VALID_FEELINGS = ['muy_pesado', 'dificil', 'perfecto', 'ligero', 'quiero_mas'] as const

export type Meal = (typeof VALID_MEALS)[number]
export type Group = (typeof VALID_GROUPS)[number]
export type Feeling = (typeof VALID_FEELINGS)[number]

/** Ventana máxima hacia atrás para registrar desde el coach. */
export const MAX_PAST_DAYS = 60
/** Un input de tool más grande que esto es sospechoso (prompt injection, loops). */
export const MAX_TOOL_INPUT_BYTES = 4096

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
// Caracteres de control salvo \n y \t.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}

export function isISODate(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const m = ISO_DATE_RE.exec(v)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

/** Diferencia en días (b - a) entre dos fechas YYYY-MM-DD válidas. */
export function daysBetween(a: string, b: string): number {
  const toMs = (s: string) => {
    const [y, m, d] = s.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((toMs(b) - toMs(a)) / 86_400_000)
}

/**
 * Fecha de registro: por default hoy; nunca futura; como máximo
 * `maxPastDays` hacia atrás. `today` es la fecha local del usuario (CDMX).
 */
export function validateLogDate(value: unknown, today: string, maxPastDays = MAX_PAST_DAYS): Valid<string> {
  if (value === undefined || value === null || value === '') return ok(today)
  if (!isISODate(value)) return fail('date: formato inválido (usa YYYY-MM-DD)')
  const diff = daysBetween(value, today)
  if (diff < 0) return fail('date: no se pueden registrar fechas futuras')
  if (diff > maxPastDays) return fail(`date: solo se puede registrar hasta ${maxPastDays} días atrás`)
  return ok(value)
}

/** Fecha de consulta (lectura): válida y dentro de ±1 año. */
export function validateReadDate(value: unknown, today: string): Valid<string> {
  if (!isISODate(value)) return fail('date: formato inválido (usa YYYY-MM-DD)')
  if (Math.abs(daysBetween(value, today)) > 366) return fail('date: fuera de rango')
  return ok(value)
}

export function validateNumber(
  value: unknown,
  field: string,
  opts: { min: number; max: number; integer?: boolean },
): Valid<number> {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`${field}: debe ser un número válido`)
  if (opts.integer && !Number.isInteger(value)) return fail(`${field}: debe ser un número entero`)
  if (value < opts.min) return fail(`${field}: debe ser al menos ${opts.min}`)
  if (value > opts.max) return fail(`${field}: excede el máximo (${opts.max})`)
  return ok(value)
}

export function validateEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): Valid<T> {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    return fail(`${field}: valor inválido (esperado: ${allowed.join(', ')})`)
  }
  return ok(value as T)
}

/** Texto opcional: recorta, quita caracteres de control, limita longitud. */
export function optionalText(value: unknown, field: string, maxLen: number): Valid<string | null> {
  if (value === undefined || value === null) return ok(null)
  if (typeof value !== 'string') return fail(`${field}: debe ser texto`)
  const clean = value.replace(CONTROL_RE, '').trim()
  if (clean.length > maxLen) return fail(`${field}: máximo ${maxLen} caracteres`)
  return ok(clean.length ? clean : null)
}

export function clampLimit(value: unknown, def: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def
  return Math.min(Math.max(Math.floor(value), 1), max)
}

function asObject(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  return input as Record<string, unknown>
}

/** Tamaño del input serializado; protege contra inputs gigantes. */
export function inputTooLarge(input: unknown): boolean {
  try {
    return JSON.stringify(input ?? {}).length > MAX_TOOL_INPUT_BYTES
  } catch {
    return true
  }
}

const isConfirmed = (o: Record<string, unknown>) => o.confirmed === true

// ─── Tools que escriben ──────────────────────────────────────────────────────

export type AddFoodLogInput = { meal: Meal; group_type: Group; quantity: number; food_name: string | null; date: string }

export function validateAddFoodLog(input: unknown, today: string): Valid<AddFoodLogInput> {
  const o = asObject(input)
  if (!o) return fail('input inválido')
  const meal = validateEnum(o.meal, 'meal', VALID_MEALS)
  if (!meal.ok) return meal
  const group = validateEnum(o.group_type, 'group_type', VALID_GROUPS)
  if (!group.ok) return group
  const quantity = validateNumber(o.quantity, 'quantity', { min: 0.1, max: 20 })
  if (!quantity.ok) return quantity
  const name = optionalText(o.food_name, 'food_name', 120)
  if (!name.ok) return name
  const date = validateLogDate(o.date, today)
  if (!date.ok) return date
  return ok({ meal: meal.value, group_type: group.value, quantity: quantity.value, food_name: name.value, date: date.value })
}

export type DeleteFoodLogInput = { id: string; confirmed: boolean }

export function validateDeleteFoodLog(input: unknown): Valid<DeleteFoodLogInput> {
  const o = asObject(input)
  if (!o) return fail('input inválido')
  if (!isUuid(o.id)) return fail('id: debe ser un UUID válido')
  return ok({ id: o.id, confirmed: isConfirmed(o) })
}

export type UpdateSessionSetInput = {
  set_id: string
  updates: { lbs?: number; reps?: number; feeling?: Feeling }
  confirmed: boolean
}

export function validateUpdateSessionSet(input: unknown): Valid<UpdateSessionSetInput> {
  const o = asObject(input)
  if (!o) return fail('input inválido')
  if (!isUuid(o.set_id)) return fail('set_id: debe ser un UUID válido')
  const updates: UpdateSessionSetInput['updates'] = {}
  if (o.lbs !== undefined) {
    const v = validateNumber(o.lbs, 'lbs', { min: 0, max: 2000 })
    if (!v.ok) return v
    updates.lbs = v.value
  }
  if (o.reps !== undefined) {
    const v = validateNumber(o.reps, 'reps', { min: 0, max: 500, integer: true })
    if (!v.ok) return v
    updates.reps = v.value
  }
  if (o.feeling !== undefined) {
    const v = validateEnum(o.feeling, 'feeling', VALID_FEELINGS)
    if (!v.ok) return v
    updates.feeling = v.value
  }
  if (Object.keys(updates).length === 0) return fail('nada que actualizar (lbs, reps o feeling)')
  return ok({ set_id: o.set_id, updates, confirmed: isConfirmed(o) })
}

export type AddWeightLogInput = { weight_kg: number; date: string; notes: string | null; confirmed: boolean }

export function validateAddWeightLog(input: unknown, today: string): Valid<AddWeightLogInput> {
  const o = asObject(input)
  if (!o) return fail('input inválido')
  const w = validateNumber(o.weight_kg, 'weight_kg', { min: 20, max: 300 })
  if (!w.ok) return w
  const date = validateLogDate(o.date, today)
  if (!date.ok) return date
  const notes = optionalText(o.notes, 'notes', 500)
  if (!notes.ok) return notes
  return ok({ weight_kg: Math.round(w.value * 100) / 100, date: date.value, notes: notes.value, confirmed: isConfirmed(o) })
}

export type LogHabitInput = { habit_id: string; value: number | null; completed: boolean }

export function validateLogHabit(input: unknown): Valid<LogHabitInput> {
  const o = asObject(input)
  if (!o) return fail('input inválido')
  if (!isUuid(o.habit_id)) return fail('habit_id: debe ser un UUID válido')
  let value: number | null = null
  if (o.value !== undefined && o.value !== null) {
    const v = validateNumber(o.value, 'value', { min: 0, max: 1000 })
    if (!v.ok) return v
    value = v.value
  }
  if (o.completed !== undefined && typeof o.completed !== 'boolean') return fail('completed: debe ser true o false')
  return ok({ habit_id: o.habit_id, value, completed: (o.completed as boolean | undefined) ?? true })
}
