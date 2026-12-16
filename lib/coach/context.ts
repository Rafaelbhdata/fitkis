// lib/coach/context.ts
//
// Contexto estructurado MÍNIMO que el coach recibe en el system prompt.
// Minimización de datos: no se envían nombre, email, fecha de nacimiento,
// sexo, estatura, lesiones en texto libre ni el journal. Solo lo necesario
// para aconsejar: objetivo, tipo de dieta/alergias (seguridad al sugerir
// comida), plan activo (y si es prescrito), progreso del día y tendencia de
// peso.
//
// Tolerante a prod detrás de las migraciones: si food_entries o las columnas
// nuevas de diet_configs no existen, esa sección queda como 'unavailable'.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingSchemaError } from '@/lib/db-errors'

export type CoachTone = 'sereno' | 'cercano' | 'directo' | 'academico'
export type CoachStyle = 'estricto' | 'equilibrado' | 'animador'
export type PlanMode = 'equivalents' | 'macros' | 'both'

export type EquivalentsBudget = {
  verdura: number
  fruta: number
  carb: number
  leguminosa: number
  proteina: number
  grasa: number
}

export type MacroTotals = { kcal: number; protein_g: number; carbs_g: number; fat_g: number }

export interface PatientContext {
  hasPractitioner: boolean
  practitionerName?: string
  clinicName?: string
  dailyBudget: EquivalentsBudget
  activeMeals: Record<string, boolean>
  todayProgress: EquivalentsBudget
  currentWeight?: number
  goalWeight?: number
  weightChange30d?: number
  prescriptionNotes?: string
  coachTone: CoachTone
  coachStyle: CoachStyle
  /** Plan activo: modo y si viene de un profesional (entonces es intocable). */
  plan: {
    mode: PlanMode
    prescribed: boolean
    targets: Partial<MacroTotals> & { fiber_g?: number } | null
  }
  /** Macros del día desde food_entries (registros con macros reales/estimados). */
  macrosToday:
    | { status: 'ok'; totals: MacroTotals; entries: number; estimatedEntries: number; legacyPortions: number }
    | { status: 'unavailable' }
  profile: { goal?: string; dietType?: string; allergies?: string[] }
}

export const DEFAULT_BUDGET: EquivalentsBudget = { verdura: 4, fruta: 2, carb: 4, leguminosa: 1, proteina: 8, grasa: 6 }
export const DEFAULT_ACTIVE_MEALS: Record<string, boolean> = {
  desayuno: true, snack1: true, comida: true, snack2: true, cena: true, snack3: true,
}

export function defaultPatientContext(): PatientContext {
  return {
    hasPractitioner: false,
    dailyBudget: { ...DEFAULT_BUDGET },
    activeMeals: { ...DEFAULT_ACTIVE_MEALS },
    todayProgress: { verdura: 0, fruta: 0, carb: 0, leguminosa: 0, proteina: 0, grasa: 0 },
    coachTone: 'sereno',
    coachStyle: 'equilibrado',
    plan: { mode: 'equivalents', prescribed: false, targets: null },
    macrosToday: { status: 'unavailable' },
    profile: {},
  }
}

const GOAL_LABELS: Record<string, string> = {
  lose_weight: 'bajar de peso',
  gain_muscle: 'ganar músculo',
  strength: 'fuerza',
  maintain: 'mantenimiento',
  bajar_grasa: 'bajar grasa',
  ganar_musculo: 'ganar músculo',
  mantenimiento: 'mantenimiento',
  rendimiento: 'rendimiento',
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const round1 = (n: number) => Math.round(n * 10) / 10

type FoodEntryRow = {
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  estimation_method: string | null
}

/** Suma de macros de food_entries (pura, testeable). */
export function sumFoodEntries(rows: FoodEntryRow[]): { totals: MacroTotals; estimatedEntries: number } {
  const totals: MacroTotals = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
  let estimatedEntries = 0
  for (const r of rows) {
    totals.kcal += num(r.kcal) ?? 0
    totals.protein_g += num(r.protein_g) ?? 0
    totals.carbs_g += num(r.carbs_g) ?? 0
    totals.fat_g += num(r.fat_g) ?? 0
    if (r.estimation_method === 'smae_average' || r.estimation_method === 'ai_estimate') estimatedEntries++
  }
  return {
    totals: {
      kcal: Math.round(totals.kcal),
      protein_g: round1(totals.protein_g),
      carbs_g: round1(totals.carbs_g),
      fat_g: round1(totals.fat_g),
    },
    estimatedEntries,
  }
}

type TodayLog = { group_type: string; quantity: number; entry_id?: string | null }

/**
 * food_logs del día. Pide entry_id (044); si la columna aún no existe en el
 * entorno, repite sin ella para no dejar el progreso en cero.
 */
async function loadTodayFoodLogs(supabase: SupabaseClient, userId: string, today: string): Promise<TodayLog[]> {
  const first = await supabase.from('food_logs').select('group_type, quantity, entry_id').eq('user_id', userId).eq('date', today)
  if (!first.error) return (first.data ?? []) as TodayLog[]
  if (!isMissingSchemaError(first.error)) throw first.error
  const legacy = await supabase.from('food_logs').select('group_type, quantity').eq('user_id', userId).eq('date', today)
  if (legacy.error) throw legacy.error
  return (legacy.data ?? []) as TodayLog[]
}

export async function getPatientContext(
  supabase: SupabaseClient,
  userId: string,
  today: string,
): Promise<PatientContext> {
  const ctx = defaultPatientContext()

  const [relRes, dietRes, logsRes, weightRes, profileRes, entriesRes] = await Promise.all([
    supabase
      .from('practitioner_patients')
      .select('status, practitioners ( display_name, clinic_name )')
      .eq('patient_id', userId)
      .eq('status', 'active')
      .maybeSingle(),
    // select('*') devuelve las columnas nuevas (plan_mode, *_target) solo si
    // existen; así no falla en un entorno sin la migración 044.
    supabase
      .from('diet_configs')
      .select('*')
      .eq('user_id', userId)
      .eq('active', true)
      .order('effective_date', { ascending: false })
      .limit(1)
      .maybeSingle(),
    loadTodayFoodLogs(supabase, userId, today),
    supabase
      .from('weight_logs')
      .select('weight_kg, date')
      .eq('user_id', userId)
      .order('date', { ascending: false })
      .limit(30),
    supabase
      .from('user_profiles')
      .select('goal_weight_kg, coach_tone, coach_style, gym_goal, goal_type, diet_type, allergies')
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('food_entries')
      .select('kcal, protein_g, carbs_g, fat_g, estimation_method')
      .eq('user_id', userId)
      .eq('date', today),
  ])

  // Profesional
  const practitioner = (relRes.data as { practitioners?: unknown } | null)?.practitioners as
    | { display_name?: string; clinic_name?: string | null }
    | null
    | undefined
  if (relRes.data && practitioner) {
    ctx.hasPractitioner = true
    ctx.practitionerName = practitioner.display_name
    ctx.clinicName = practitioner.clinic_name ?? undefined
  }

  // Plan activo
  const diet = dietRes.data as Record<string, unknown> | null
  if (diet) {
    ctx.dailyBudget = {
      verdura: num(diet.verdura) ?? DEFAULT_BUDGET.verdura,
      fruta: num(diet.fruta) ?? DEFAULT_BUDGET.fruta,
      carb: num(diet.carb) ?? DEFAULT_BUDGET.carb,
      leguminosa: num(diet.leguminosa) ?? DEFAULT_BUDGET.leguminosa,
      proteina: num(diet.proteina) ?? DEFAULT_BUDGET.proteina,
      grasa: num(diet.grasa) ?? DEFAULT_BUDGET.grasa,
    }
    if (diet.active_meals && typeof diet.active_meals === 'object') {
      ctx.activeMeals = diet.active_meals as Record<string, boolean>
    }
    ctx.prescriptionNotes = typeof diet.notes === 'string' && diet.notes ? diet.notes : undefined
    const mode = diet.plan_mode
    const targets = {
      kcal: num(diet.kcal_target),
      protein_g: num(diet.protein_g_target),
      carbs_g: num(diet.carbs_g_target),
      fat_g: num(diet.fat_g_target),
      fiber_g: num(diet.fiber_g_target),
    }
    const hasTargets = Object.values(targets).some((v) => v !== undefined)
    ctx.plan = {
      mode: mode === 'macros' || mode === 'both' ? mode : 'equivalents',
      prescribed: !!diet.prescribed_by,
      targets: hasTargets ? targets : null,
    }
  }

  // Progreso de equivalentes (todas las filas, con o sin entry_id)
  let legacyPortions = 0
  const logs = logsRes
  for (const log of logs) {
    if (log.group_type in ctx.todayProgress) {
      ctx.todayProgress[log.group_type as keyof EquivalentsBudget] += Number(log.quantity) || 0
    }
    if (!log.entry_id) legacyPortions += Number(log.quantity) || 0
  }

  // Macros del día (food_entries). Si la tabla no existe → unavailable.
  if (!entriesRes.error) {
    const rows = (entriesRes.data ?? []) as FoodEntryRow[]
    const { totals, estimatedEntries } = sumFoodEntries(rows)
    ctx.macrosToday = { status: 'ok', totals, entries: rows.length, estimatedEntries, legacyPortions: round1(legacyPortions) }
  } else if (!isMissingSchemaError(entriesRes.error)) {
    console.error('[coach] food_entries:', entriesRes.error.code, entriesRes.error.message)
  }

  // Peso
  const weights = (weightRes.data ?? []) as { weight_kg: number }[]
  if (weights.length > 0) {
    ctx.currentWeight = num(Number(weights[0].weight_kg))
    if (weights.length > 1 && ctx.currentWeight !== undefined) {
      ctx.weightChange30d = ctx.currentWeight - Number(weights[weights.length - 1].weight_kg)
    }
  }

  // Perfil mínimo
  const profile = profileRes.data as Record<string, unknown> | null
  if (profile) {
    ctx.goalWeight = num(profile.goal_weight_kg !== null ? Number(profile.goal_weight_kg) : undefined)
    ctx.coachTone = (profile.coach_tone as CoachTone | undefined) || 'sereno'
    ctx.coachStyle = (profile.coach_style as CoachStyle | undefined) || 'equilibrado'
    const goalKey = (profile.goal_type ?? profile.gym_goal) as string | undefined
    ctx.profile = {
      goal: goalKey ? GOAL_LABELS[goalKey] ?? undefined : undefined,
      dietType: typeof profile.diet_type === 'string' && profile.diet_type ? profile.diet_type : undefined,
      allergies: Array.isArray(profile.allergies)
        ? (profile.allergies as unknown[]).filter((a): a is string => typeof a === 'string' && a.length > 0).slice(0, 10)
        : undefined,
    }
  } else if (profileRes.error && !isMissingSchemaError(profileRes.error)) {
    console.error('[coach] user_profiles:', profileRes.error.code, profileRes.error.message)
  }

  return ctx
}

const fmt = (n: number | undefined, unit: string) => (n === undefined ? null : `${Math.round(n)}${unit}`)

/** Secciones nuevas del system prompt (plan, macros, perfil). */
export function renderStructuredContext(ctx: PatientContext): string {
  const planLines = [
    `- Modo del plan: ${ctx.plan.mode === 'equivalents' ? 'equivalentes SMAE' : ctx.plan.mode === 'macros' ? 'macros' : 'equivalentes y macros'}`,
    ctx.plan.prescribed
      ? '- Prescrito por su profesional: SÍ. Es la autoridad; tú NO puedes modificarlo.'
      : '- Prescrito por un profesional: no.',
  ]
  if (ctx.plan.targets) {
    const t = ctx.plan.targets
    const parts = [fmt(t.kcal, ' kcal'), fmt(t.protein_g, ' g proteína'), fmt(t.carbs_g, ' g carbohidratos'), fmt(t.fat_g, ' g grasa'), fmt(t.fiber_g, ' g fibra')].filter(Boolean)
    if (parts.length) planLines.push(`- Objetivos diarios: ${parts.join(' · ')}`)
  }

  let macroSection = ''
  if (ctx.macrosToday.status === 'ok' && ctx.macrosToday.entries > 0) {
    const m = ctx.macrosToday
    macroSection = `
MACROS DE HOY (solo alimentos registrados con macros):
- ${m.totals.kcal} kcal · ${m.totals.protein_g} g proteína · ${m.totals.carbs_g} g carbohidratos · ${m.totals.fat_g} g grasa (${m.entries} alimento(s)${m.estimatedEntries ? `, ${m.estimatedEntries} estimado(s) ≈` : ''})${m.legacyPortions > 0 ? `\n- Además hay ${m.legacyPortions} porciones registradas solo como equivalentes (sin macros): no las sumes como si fueran gramos.` : ''}`
  }

  const profileParts = [
    ctx.profile.goal ? `objetivo: ${ctx.profile.goal}` : null,
    ctx.profile.dietType ? `tipo de dieta: ${ctx.profile.dietType}` : null,
    ctx.profile.allergies?.length ? `alergias/intolerancias: ${ctx.profile.allergies.join(', ')} (nunca las sugieras)` : null,
  ].filter(Boolean)

  return `
PLAN ACTIVO:
${planLines.join('\n')}${macroSection}${profileParts.length ? `\n\nPERFIL:\n- ${profileParts.join('\n- ')}` : ''}`
}
