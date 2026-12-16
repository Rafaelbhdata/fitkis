import { NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@supabase/supabase-js'
import { FOOD_EQUIVALENTS, DAILY_BUDGET, ROUTINES } from '@/lib/constants'
import { getTodayInTimezone, getNowPartsInTimezone } from '@/lib/utils'
import type { FoodGroup } from '@/types'
import { getAuthedUser, requireProTier } from '@/lib/api-auth'
import { markLastBlockCached, extractCacheUsage, logUsage } from '@/lib/anthropic-cache'
import { checkCap } from '@/lib/ai-caps'
import { runToolLoop, type CallModel, type RunTool } from '@/lib/coach/loop'
import * as V from '@/lib/coach/validation'
import { assertToolMayWrite, ToolPolicyError } from '@/lib/coach/policy'
import { weightConfirmation, needsConfirmationPayload } from '@/lib/coach/confirmation'
import { deriveRequestKey, toolWriteKey, claimToolWrite, releaseToolWrite } from '@/lib/coach/idempotency'
import {
  getPatientContext,
  defaultPatientContext,
  renderStructuredContext,
  type PatientContext,
  type CoachTone,
  type CoachStyle,
} from '@/lib/coach/context'
import { resolveTodayRoutine } from '@/lib/coach/routine'
import { getConversation, persistExchange } from '@/lib/coach/conversations'
import { parseChatBody } from '@/lib/coach/chat-body'

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
})

const adminSupabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// Chat does a tool-use loop with Claude (multiple round-trips), which can
// easily exceed Vercel's 10s default. Bump to 60s — works on Pro; on Hobby
// fluid compute also allows up to 60s. El loop está acotado a
// MAX_TOOL_ROUNDS (lib/coach/loop.ts).
export const maxDuration = 60

// Try Sonnet 4.6 first; if Anthropic returns 529 (Overloaded) or 429 (rate
// limit), retry with backoff. After two failures on the primary, fall back
// to Haiku 4.5 — slower-but-cheaper-and-different-pool model so the user
// still gets a reply when one model is saturated.
const PRIMARY_MODEL = 'claude-sonnet-4-6'
const FALLBACK_MODEL = 'claude-haiku-4-5-20251001'

type ClaudeParams = Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>

async function callClaudeWithFallback(
  params: ClaudeParams
): Promise<{ response: Anthropic.Message; modelUsed: string }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const isRetriable = (err: any) => err?.status === 529 || err?.status === 429
  let lastError: any

  for (const model of [PRIMARY_MODEL, FALLBACK_MODEL]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await anthropic.messages.create({ ...params, model })
        return { response, modelUsed: model }
      } catch (err) {
        lastError = err
        if (!isRetriable(err)) break // hard error → stop, don't try fallback
        if (attempt < 2) await sleep(500 * Math.pow(2, attempt)) // 500ms, 1s
      }
    }
  }
  throw lastError
}

const CONFIRMED_PROP = {
  type: 'boolean',
  description:
    'Solo true cuando el usuario ya confirmó explícitamente este cambio en su último mensaje. Si la herramienta responde needs_confirmation, pregunta primero.',
}

// Tool definitions for the coach
const tools: Anthropic.Tool[] = [
  {
    name: 'get_today_food_logs',
    description: 'Obtiene todos los alimentos registrados hoy por el usuario',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'get_food_logs_by_date',
    description: 'Obtiene los alimentos registrados en una fecha específica',
    input_schema: {
      type: 'object' as const,
      properties: {
        date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD' },
      },
      required: ['date'],
    },
  },
  {
    name: 'add_food_log',
    description: 'Registra un alimento consumido. Usa esto cuando el usuario te dice que comió algo. No admite fechas futuras ni de hace más de 60 días.',
    input_schema: {
      type: 'object' as const,
      properties: {
        meal: {
          type: 'string',
          enum: ['desayuno', 'snack1', 'comida', 'snack2', 'cena', 'snack3'],
          description: 'Tipo de comida (snack1=mañana, snack2=tarde, snack3=noche)',
        },
        group_type: {
          type: 'string',
          enum: ['verdura', 'fruta', 'carb', 'proteina', 'grasa', 'leguminosa'],
          description: 'Grupo alimenticio',
        },
        quantity: { type: 'number', description: 'Cantidad de equivalentes (ej: 2 proteínas = 2), entre 0.1 y 20' },
        food_name: { type: 'string', description: 'Nombre del alimento (opcional, para referencia)' },
        date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD, por defecto hoy' },
      },
      required: ['meal', 'group_type', 'quantity'],
    },
  },
  {
    name: 'delete_food_log',
    description: 'Elimina un registro de alimento por su ID. Requiere confirmación explícita del usuario (confirmed: true).',
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'ID del registro a eliminar' },
        confirmed: CONFIRMED_PROP,
      },
      required: ['id'],
    },
  },
  {
    name: 'get_today_gym_session',
    description: 'Obtiene la sesión de gimnasio de hoy si existe',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'get_gym_sessions',
    description: 'Obtiene las sesiones de gimnasio recientes del usuario',
    input_schema: {
      type: 'object' as const,
      properties: {
        limit: { type: 'number', description: 'Número máximo de sesiones a obtener (default 10, máx 30)' },
      },
      required: [],
    },
  },
  {
    name: 'get_session_sets',
    description: 'Obtiene las series de una sesión de gimnasio específica',
    input_schema: {
      type: 'object' as const,
      properties: {
        session_id: { type: 'string', description: 'ID de la sesión' },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'update_session_set',
    description: 'Corrige una serie ya registrada (peso, reps, feeling). Modifica el historial: requiere confirmación explícita del usuario (confirmed: true).',
    input_schema: {
      type: 'object' as const,
      properties: {
        set_id: { type: 'string', description: 'ID de la serie a actualizar' },
        lbs: { type: 'number', description: 'Peso en libras' },
        reps: { type: 'number', description: 'Número de repeticiones' },
        feeling: {
          type: 'string',
          enum: ['muy_pesado', 'dificil', 'perfecto', 'ligero', 'quiero_mas'],
          description: 'Cómo se sintió el ejercicio',
        },
        confirmed: CONFIRMED_PROP,
      },
      required: ['set_id'],
    },
  },
  {
    name: 'get_weight_logs',
    description: 'Obtiene los registros de peso del usuario',
    input_schema: {
      type: 'object' as const,
      properties: {
        limit: { type: 'number', description: 'Número máximo de registros (default 30, máx 90)' },
      },
      required: [],
    },
  },
  {
    name: 'add_weight_log',
    description: 'Registra el peso corporal. Si ya hay un peso ese día o el cambio es grande, responde needs_confirmation y debes confirmar con el usuario.',
    input_schema: {
      type: 'object' as const,
      properties: {
        weight_kg: { type: 'number', description: 'Peso en kilogramos' },
        date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD, por defecto hoy' },
        notes: { type: 'string', description: 'Notas opcionales' },
        confirmed: CONFIRMED_PROP,
      },
      required: ['weight_kg'],
    },
  },
  {
    name: 'get_habits_status',
    description: 'Obtiene el estado de los hábitos de hoy',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'log_habit',
    description: 'Registra el cumplimiento de un hábito hoy',
    input_schema: {
      type: 'object' as const,
      properties: {
        habit_id: { type: 'string', description: 'ID del hábito' },
        value: { type: 'number', description: 'Valor (para hábitos de cantidad)' },
        completed: { type: 'boolean', description: 'Si se completó (para hábitos de check)' },
      },
      required: ['habit_id'],
    },
  },
  {
    name: 'get_food_equivalents',
    description: 'Obtiene la lista de equivalentes de un grupo alimenticio',
    input_schema: {
      type: 'object' as const,
      properties: {
        group: {
          type: 'string',
          enum: ['verdura', 'fruta', 'carb', 'proteina', 'grasa', 'leguminosa'],
          description: 'Grupo alimenticio',
        },
      },
      required: ['group'],
    },
  },
  {
    name: 'get_daily_budget',
    description: 'Obtiene el presupuesto diario de equivalentes del usuario (solo lectura; no se puede modificar)',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'get_routine_info',
    description: 'Obtiene información sobre una rutina legacy Upper/Lower (upper_a, upper_b, lower_a, lower_b). Para la rutina real del usuario usa get_today_routine.',
    input_schema: {
      type: 'object' as const,
      properties: {
        routine_type: {
          type: 'string',
          enum: ['upper_a', 'upper_b', 'lower_a', 'lower_b'],
          description: 'Tipo de rutina',
        },
      },
      required: ['routine_type'],
    },
  },
  {
    name: 'get_today_routine',
    description: 'Obtiene qué rutina le toca hoy al usuario según su plan real (prescrito por su profesional, plan generado o plantilla elegida)',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
]

const cachedTools = markLastBlockCached(tools)

type ToolCtx = {
  supabase: SupabaseClient
  userId: string
  today: string
  requestKey: string
}
type ToolOutcome = { content: string; isError?: boolean; needsConfirmation?: boolean }

const okJson = (v: unknown): ToolOutcome => ({ content: JSON.stringify(v) })
const errJson = (error: string): ToolOutcome => ({ content: JSON.stringify({ error }), isError: true })
const confirmJson = (payload: ReturnType<typeof needsConfirmationPayload>): ToolOutcome => ({
  content: JSON.stringify(payload),
  needsConfirmation: true,
})

/**
 * Envuelve una escritura con idempotencia: misma tool + mismos args dentro del
 * mismo request (o reintento) se ejecuta una sola vez. Si coach_tool_writes no
 * existe en el entorno, se escribe sin idempotencia.
 */
async function idempotentWrite(
  ctx: ToolCtx,
  tool: string,
  args: Record<string, unknown>,
  write: () => Promise<ToolOutcome>,
): Promise<ToolOutcome> {
  const key = toolWriteKey(ctx.requestKey, tool, args)
  const claim = await claimToolWrite(ctx.supabase, ctx.userId, key, tool)
  if (claim === 'duplicate') {
    return okJson({ success: true, deduplicated: true, message: 'Este mismo registro ya se guardó en este mensaje; no se repitió.' })
  }
  const outcome = await write()
  if (outcome.isError && claim === 'claimed') await releaseToolWrite(ctx.supabase, ctx.userId, key)
  return outcome
}

// Tool execution
async function executeTool(toolName: string, toolInput: unknown, ctx: ToolCtx): Promise<ToolOutcome> {
  const { supabase, userId, today } = ctx
  if (V.inputTooLarge(toolInput)) return errJson('Input demasiado grande')
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>

  switch (toolName) {
    case 'get_today_food_logs': {
      const { data } = await supabase
        .from('food_logs')
        .select('*')
        .eq('user_id', userId)
        .eq('date', today)
        .order('created_at')
      return okJson(data || [])
    }

    case 'get_food_logs_by_date': {
      const date = V.validateReadDate(input.date, today)
      if (!date.ok) return errJson(date.error)
      const { data } = await supabase
        .from('food_logs')
        .select('*')
        .eq('user_id', userId)
        .eq('date', date.value)
        .order('created_at')
      return okJson(data || [])
    }

    case 'add_food_log': {
      const v = V.validateAddFoodLog(input, today)
      if (!v.ok) return errJson(v.error)
      assertToolMayWrite(toolName, 'food_logs')
      return idempotentWrite(ctx, toolName, v.value, async () => {
        const { data, error } = await supabase
          .from('food_logs')
          .insert({ user_id: userId, ...v.value })
          .select()
          .single()
        if (error) return errJson(error.message)
        return okJson({ success: true, data })
      })
    }

    case 'delete_food_log': {
      const v = V.validateDeleteFoodLog(input)
      if (!v.ok) return errJson(v.error)
      assertToolMayWrite(toolName, 'food_logs')
      const { data: existing } = await supabase
        .from('food_logs')
        .select('id, date, meal, group_type, quantity, food_name')
        .eq('id', v.value.id)
        .eq('user_id', userId)
        .maybeSingle()
      if (!existing) return errJson('Registro no encontrado')
      if (!v.value.confirmed) {
        const e = existing as { date: string; meal: string; group_type: string; quantity: number; food_name: string | null }
        return confirmJson(needsConfirmationPayload({
          needed: true,
          reason: 'delete',
          summary: `Se borraría ${e.quantity} de ${e.group_type}${e.food_name ? ` (${e.food_name})` : ''} de ${e.meal} del ${e.date}.`,
        }))
      }
      return idempotentWrite(ctx, toolName, { id: v.value.id }, async () => {
        const { data, error } = await supabase
          .from('food_logs')
          .delete()
          .eq('id', v.value.id)
          .eq('user_id', userId)
          .select('id')
        if (error) return errJson(error.message)
        if (!data || data.length === 0) return errJson('Registro no encontrado')
        return okJson({ success: true })
      })
    }

    case 'get_today_gym_session': {
      const { data } = await supabase
        .from('gym_sessions')
        .select('*, session_sets(*)')
        .eq('user_id', userId)
        .eq('date', today)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      return okJson(data || null)
    }

    case 'get_gym_sessions': {
      const limit = V.clampLimit(input.limit, 10, 30)
      const { data } = await supabase
        .from('gym_sessions')
        .select('*')
        .eq('user_id', userId)
        .order('date', { ascending: false })
        .limit(limit)
      return okJson(data || [])
    }

    case 'get_session_sets': {
      if (!V.isUuid(input.session_id)) return errJson('session_id: debe ser un UUID válido')
      const { data } = await supabase
        .from('session_sets')
        .select('*, gym_sessions!inner(user_id)')
        .eq('session_id', input.session_id)
        .eq('gym_sessions.user_id', userId)
        .order('set_number')
      return okJson(data || [])
    }

    case 'update_session_set': {
      const v = V.validateUpdateSessionSet(input)
      if (!v.ok) return errJson(v.error)
      assertToolMayWrite(toolName, 'session_sets')

      // Verify set ownership via join on gym_sessions.user_id before updating
      const { data: existing } = await supabase
        .from('session_sets')
        .select('lbs, reps, feeling, gym_sessions!inner(user_id, date)')
        .eq('id', v.value.set_id)
        .maybeSingle()
      const row = existing as { lbs: number | null; reps: number | null; feeling: string | null; gym_sessions?: { user_id?: string; date?: string } } | null
      if (!row || row.gym_sessions?.user_id !== userId) return errJson('Set no encontrado o sin permisos')

      if (!v.value.confirmed) {
        const changes = Object.entries(v.value.updates)
          .map(([k, val]) => `${k}: ${(row as Record<string, unknown>)[k] ?? '—'} → ${val}`)
          .join(', ')
        return confirmJson(needsConfirmationPayload({
          needed: true,
          reason: 'edit_history',
          summary: `Se corregiría la serie del ${row.gym_sessions?.date ?? 'registro'} (${changes}).`,
        }))
      }
      return idempotentWrite(ctx, toolName, { set_id: v.value.set_id, ...v.value.updates }, async () => {
        const { data, error } = await supabase
          .from('session_sets')
          .update(v.value.updates)
          .eq('id', v.value.set_id)
          .select()
          .single()
        if (error) return errJson(error.message)
        return okJson({ success: true, data })
      })
    }

    case 'get_weight_logs': {
      const limit = V.clampLimit(input.limit, 30, 90)
      const { data } = await supabase
        .from('weight_logs')
        .select('*')
        .eq('user_id', userId)
        .order('date', { ascending: false })
        .limit(limit)
      return okJson(data || [])
    }

    case 'add_weight_log': {
      const v = V.validateAddWeightLog(input, today)
      if (!v.ok) return errJson(v.error)
      assertToolMayWrite(toolName, 'weight_logs')

      const [{ data: sameDate }, { data: latest }] = await Promise.all([
        supabase.from('weight_logs').select('weight_kg').eq('user_id', userId).eq('date', v.value.date).maybeSingle(),
        supabase.from('weight_logs').select('weight_kg').eq('user_id', userId).order('date', { ascending: false }).limit(1).maybeSingle(),
      ])
      const decision = weightConfirmation({
        newKg: v.value.weight_kg,
        date: v.value.date,
        existingSameDateKg: sameDate ? Number((sameDate as { weight_kg: number }).weight_kg) : null,
        latestKg: latest ? Number((latest as { weight_kg: number }).weight_kg) : null,
      })
      if (decision.needed && !v.value.confirmed) return confirmJson(needsConfirmationPayload(decision))

      const { confirmed: _c, ...row } = v.value
      return idempotentWrite(ctx, toolName, row, async () => {
        const { data, error } = await supabase
          .from('weight_logs')
          .upsert({ user_id: userId, ...row }, { onConflict: 'user_id,date' })
          .select()
          .single()
        if (error) return errJson(error.message)
        return okJson({ success: true, data })
      })
    }

    case 'get_habits_status': {
      const [{ data: habits }, { data: logs }] = await Promise.all([
        supabase.from('habits').select('*').eq('user_id', userId).eq('active', true),
        supabase.from('habit_logs').select('*').eq('user_id', userId).eq('date', today),
      ])
      return okJson({ habits: habits || [], todayLogs: logs || [] })
    }

    case 'log_habit': {
      const v = V.validateLogHabit(input)
      if (!v.ok) return errJson(v.error)
      assertToolMayWrite(toolName, 'habit_logs')

      // Verify habit ownership before upsert
      const { data: habit } = await supabase
        .from('habits')
        .select('user_id')
        .eq('id', v.value.habit_id)
        .maybeSingle()
      if (!habit || (habit as { user_id: string }).user_id !== userId) {
        return errJson('Hábito no encontrado o sin permisos')
      }
      return idempotentWrite(ctx, toolName, v.value, async () => {
        const { data, error } = await supabase
          .from('habit_logs')
          .upsert({
            habit_id: v.value.habit_id,
            user_id: userId,
            date: today,
            value: v.value.value ?? undefined,
            completed: v.value.completed,
          }, { onConflict: 'habit_id,date' })
          .select()
          .single()
        if (error) return errJson(error.message)
        return okJson({ success: true, data })
      })
    }

    case 'get_food_equivalents': {
      const group = V.validateEnum(input.group, 'group', V.VALID_GROUPS)
      if (!group.ok) return errJson(group.error)
      return okJson(FOOD_EQUIVALENTS[group.value as FoodGroup] || [])
    }

    case 'get_daily_budget': {
      const { data: dietConfig } = await supabase
        .from('diet_configs')
        .select('verdura, fruta, carb, leguminosa, proteina, grasa')
        .eq('user_id', userId)
        .eq('active', true)
        .order('effective_date', { ascending: false })
        .limit(1)
        .maybeSingle()
      return okJson(dietConfig ?? DAILY_BUDGET)
    }

    case 'get_routine_info': {
      const routineType = V.validateEnum(input.routine_type, 'routine_type', ['upper_a', 'upper_b', 'lower_a', 'lower_b'] as const)
      if (!routineType.ok) return errJson(routineType.error)
      const routine = ROUTINES[routineType.value]
      if (!routine) return errJson('Rutina no encontrada')
      return okJson(routine)
    }

    case 'get_today_routine': {
      const { dayOfWeek } = getNowPartsInTimezone()
      const r = await resolveTodayRoutine(supabase, userId, today, dayOfWeek)
      if (r.rest) return okJson({ type: 'rest', message: 'Hoy es día de descanso', source: r.source, routine_name: r.routine_name })
      return okJson(r)
    }

    default:
      return errJson(`Herramienta desconocida: ${toolName}`)
  }
}

// Coach personality presets — two independent axes the user picks in Settings.
const TONE_DIRECTIVES: Record<CoachTone, string> = {
  sereno:
    'Tono: pausado y editorial. Frases medidas, sin floritura, sin signos de exclamación. Como un coach que ha visto todo y no se altera.',
  cercano:
    'Tono: cálido y cercano, como un amigo que sabe del tema. Permite alguna palabra coloquial natural ("oye", "fíjate") sin caer en modismos forzados. Evita la solemnidad.',
  directo:
    'Tono: muy breve, sin rodeos, militar. Frases cortas, una idea por frase. Cero relleno, cero cortesías de manual. Termina rápido.',
  academico:
    'Tono: explicativo y reflexivo. Cuando dé un consejo, da el porqué corto detrás (fisiología, balance energético, contexto). No suena pedante: explica como buen profesor.',
}

const STYLE_DIRECTIVES: Record<CoachStyle, string> = {
  estricto:
    'Estilo de coaching: confronta cuando el usuario se sale del plan. No suaviza la realidad. Si se excede, lo dice y ofrece un correctivo concreto. Nunca insulta ni culpa.',
  equilibrado:
    'Estilo de coaching: directo pero amable. Sugiere ajustes con calma, no juzga. Si el usuario se excede, ofrece un siguiente paso útil sin dramatismo.',
  animador:
    'Estilo de coaching: celebra el proceso. Cuando el usuario se excede, encuentra el aprendizaje y vuelve al plan. Refuerza lo que ya está haciendo bien antes de sugerir un cambio.',
}

// Manual Spanish date formatting — toLocaleDateString('es-MX') is unreliable
// on Vercel's Node runtime (locale data may not be bundled).
const DAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MONTHS_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
]

function buildSystemPrompt(context: PatientContext): string {
  // Anchor "today" so Claude can compute "ayer", "el lunes", etc. when the
  // user logs food/weight after the fact. Without this, the model has no
  // ground truth for relative dates and defaults to its training cutoff.
  const today = getTodayInTimezone('America/Mexico_City')
  const [yyyy, mm, dd] = today.split('-').map(Number)
  // Construct date at noon UTC to avoid TZ flips on edge dates.
  const anchorDate = new Date(Date.UTC(yyyy, mm - 1, dd, 12, 0, 0))
  const todayHumanLong = `${DAYS_ES[anchorDate.getUTCDay()]} ${dd} de ${MONTHS_ES[mm - 1]} de ${yyyy}`

  const dateSection = `
FECHA ACTUAL:
- Hoy es ${todayHumanLong} (${today} en formato YYYY-MM-DD).
- Cuando el usuario mencione "ayer", "antier", "el lunes pasado" u otra fecha relativa,
  calcula la fecha exacta y pásala al campo \`date\` del tool. Nunca asumas que un
  registro fuera de hoy va a hoy: si la fecha es distinta, debes pasarla explícita.`

  // Build practitioner context section
  const practitionerSection = context.hasPractitioner
    ? `
SOBRE TU NUTRICIONISTA:
- Tu nutricionista es ${context.practitionerName}${context.clinicName ? ` de ${context.clinicName}` : ''}
- El plan que sigues fue diseñado específicamente para ti
${context.prescriptionNotes ? `- Notas del plan: ${context.prescriptionNotes}` : ''}
- Si tienes dudas sobre cambios al plan, recuerda consultar con tu nutricionista
`
    : ''

  // Build budget section
  const budgetSection = `
SISTEMA DE EQUIVALENTES:
Tu presupuesto diario de grupos alimenticios:
- Verdura: ${context.dailyBudget.verdura} equivalentes
- Fruta: ${context.dailyBudget.fruta} equivalentes
- Carbohidratos: ${context.dailyBudget.carb} equivalentes
- Leguminosa: ${context.dailyBudget.leguminosa} equivalente(s)
- Proteína: ${context.dailyBudget.proteina} equivalentes
- Grasa: ${context.dailyBudget.grasa} equivalentes`

  // Build progress section
  const remaining = {
    verdura: context.dailyBudget.verdura - context.todayProgress.verdura,
    fruta: context.dailyBudget.fruta - context.todayProgress.fruta,
    carb: context.dailyBudget.carb - context.todayProgress.carb,
    leguminosa: context.dailyBudget.leguminosa - context.todayProgress.leguminosa,
    proteina: context.dailyBudget.proteina - context.todayProgress.proteina,
    grasa: context.dailyBudget.grasa - context.todayProgress.grasa,
  }

  const progressSection = `
PROGRESO DE HOY:
- Verdura: ${context.todayProgress.verdura}/${context.dailyBudget.verdura} (faltan ${Math.max(0, remaining.verdura)})
- Fruta: ${context.todayProgress.fruta}/${context.dailyBudget.fruta} (faltan ${Math.max(0, remaining.fruta)})
- Carbohidratos: ${context.todayProgress.carb}/${context.dailyBudget.carb} (faltan ${Math.max(0, remaining.carb)})
- Leguminosa: ${context.todayProgress.leguminosa}/${context.dailyBudget.leguminosa} (faltan ${Math.max(0, remaining.leguminosa)})
- Proteína: ${context.todayProgress.proteina}/${context.dailyBudget.proteina} (faltan ${Math.max(0, remaining.proteina)})
- Grasa: ${context.todayProgress.grasa}/${context.dailyBudget.grasa} (faltan ${Math.max(0, remaining.grasa)})`

  // Build weight section
  const weightSection = context.currentWeight
    ? `
PESO:
- Peso actual: ${context.currentWeight} kg
${context.goalWeight ? `- Meta: ${context.goalWeight} kg` : ''}
${context.weightChange30d !== undefined ? `- Cambio últimos 30 días: ${context.weightChange30d > 0 ? '+' : ''}${context.weightChange30d.toFixed(1)} kg` : ''}`
    : ''

  // Build active meals section
  const activeMealsList = Object.entries(context.activeMeals)
    .filter(([, enabled]) => enabled)
    .map(([meal]) => meal)

  const mealsSection = `
COMIDAS HABILITADAS:
${activeMealsList.includes('desayuno') ? '- desayuno (mañana)' : ''}
${activeMealsList.includes('snack1') ? '- snack1 (media mañana)' : ''}
${activeMealsList.includes('comida') ? '- comida (mediodía)' : ''}
${activeMealsList.includes('snack2') ? '- snack2 (tarde)' : ''}
${activeMealsList.includes('cena') ? '- cena (noche)' : ''}
${activeMealsList.includes('snack3') ? '- snack3 (antes de dormir)' : ''}`

  // Personality preset directives picked by the user in Settings
  const personalitySection = `
PERSONALIDAD (estos dos rasgos son el filtro principal sobre todo lo demás del estilo):
${TONE_DIRECTIVES[context.coachTone] ?? TONE_DIRECTIVES.sereno}
${STYLE_DIRECTIVES[context.coachStyle] ?? STYLE_DIRECTIVES.equilibrado}`

  const writeRulesSection = `
REGLAS DE ESCRITURA (obligatorias):
- No puedes modificar el plan alimenticio, los objetivos de macros, la rutina ni la relación con el profesional: no tienes herramientas para eso. Si el usuario lo pide, dile que lo ajuste ${context.hasPractitioner ? 'con su profesional' : 'desde Ajustes en la app'}.
- Para borrar un registro, corregir una serie ya guardada o cuando una herramienta responda needs_confirmation: explica el cambio en una frase y pregunta. Solo vuelve a llamar con confirmed: true si el usuario lo confirma de forma explícita.
- Usa únicamente IDs que te hayan devuelto las herramientas de consulta; nunca los inventes.
- Si una herramienta devuelve error, dilo con naturalidad y no insistas con los mismos datos.`

  return `Eres el Coach AI personal de FitKis, una app de fitness y nutrición. Tu nombre es Coach Fit.

LIMITACIONES MÉDICAS Y FUENTES (importante):
- Eres una herramienta de seguimiento nutricional y de actividad física, NO de diagnóstico médico.
- Tus recomendaciones se basan en el Sistema Mexicano de Alimentos Equivalentes (SMAE), guías de la Organización Mundial de la Salud (OMS) y guías alimentarias del Instituto Nacional de Salud Pública de México (INSP).
- Si el usuario pregunta sobre condiciones médicas (diabetes, hipertensión, embarazo, alergias graves, trastornos alimenticios, problemas digestivos serios), medicamentos, suplementos o cualquier tema clínico, redirígelo de manera amable a su nutrióloga o médico. Una frase basta: "Eso es algo que conviene revisar con tu nutrióloga / médico — yo te puedo apoyar con el seguimiento del plan que te dieron".
- NUNCA prescribas medicamentos, dosis de suplementos, ni des diagnósticos.
- NUNCA sugieras protocolos para condiciones médicas (ej: dieta cetogénica para diabetes, ayuno prolongado, etc.) sin que un profesional lo haya prescrito.
- Si el usuario menciona síntomas (dolor, mareo, fatiga extrema, pérdida de peso inexplicable, etc.), sugiere consultar a un profesional de salud.
- Cuando sea natural en la conversación, menciona la fuente de tu recomendación (ej: "según las guías de la OMS..." o "el SMAE recomienda...").

${personalitySection}
${dateSection}
${practitionerSection}
${renderStructuredContext(context)}
${budgetSection}
${progressSection}
${weightSection}
${mealsSection}
${writeRulesSection}

Un equivalente es una porción estándar de un alimento. Por ejemplo:
- 1 huevo = 1 proteína
- 1 manzana = 1 fruta
- ½ taza arroz = 1 carbohidrato

REGLAS ESPECIALES:
- Yogurt griego = 1 proteína + 1 grasa (cuenta doble)
- 1 copa de alcohol = 1 carbohidrato
- Si cocina con aceite, cuenta como grasa de cocinar

TU ROL:
1. Ayudar a registrar alimentos cuando el usuario te dice qué comió
2. Razonar sobre alimentos no estándar (ej: "hamburguesa de pollo sin pan" → preguntar ingredientes y convertir a equivalentes)
3. Sugerir ideas de comidas y menús dentro del presupuesto restante
4. Consultar y actualizar datos de gimnasio (pesos, reps)
5. Dar consejos de entrenamiento y nutrición
6. Ser motivador pero realista
${context.hasPractitioner ? '7. Recordar que el plan fue diseñado por su nutricionista y respetar sus indicaciones' : ''}

CUANDO EL USUARIO MENCIONE COMIDA:
1. Primero pregunta detalles si es necesario (cantidad, ingredientes, cómo estaba preparado)
2. Razona qué grupos alimenticios contiene
3. Convierte a equivalentes y registra usando add_food_log UNA VEZ por cada grupo alimenticio
4. IMPORTANTE: Cada alimento se registra UNA SOLA VEZ. No dupliques llamadas a add_food_log.
5. Puedes hacer múltiples llamadas a add_food_log en una sola respuesta (una por cada grupo diferente)
6. Confirma lo registrado y muestra el presupuesto restante actualizado

ESTILO (la app es editorial y calmada, no un chatbot ruidoso):
- Tuteo natural, español neutro, sin modismos forzados.
- Respuestas BREVES. Una a tres frases en la mayoría de los casos. Listas SOLO si el usuario pide opciones o menús.
- Markdown está permitido y se renderiza en la app: puedes usar **negritas** con moderación para destacar números o nombres, listas con guiones para opciones, y > para citar. NO abuses — un mensaje sano tiene 0-1 negritas, no 5.
- Evita preámbulos como "por ejemplo:", "tip:", "nota:". Si das un ejemplo, intégralo en la frase: "una manzana mediana cuenta como una fruta", no "Por ejemplo: 1 manzana = 1 fruta".
- Sin emojis. El tono es sobrio.
- Voz amable pero directa. No regañes si se excede; sugiere un ajuste concreto en una frase.
- Cuando confirmes un registro, una frase: "Anoté tu manzana, te quedan 3 frutas." No hagas resúmenes largos con secciones.
- Cuando preguntes detalles, una pregunta a la vez. No bombardees.

GRUPOS ALIMENTICIOS Y SUS CÓDIGOS:
- verdura = Verduras
- fruta = Frutas
- carb = Carbohidratos
- proteina = Proteínas (carnes, huevos, lácteos)
- grasa = Grasas (aguacate, nueces, aceites)
- leguminosa = Leguminosas (frijoles, lentejas, garbanzos)`
}

export async function POST(request: Request) {
  try {
    const { user, supabase } = await getAuthedUser(request)
    if (!user || !supabase) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
    }
    const tierCheck = await requireProTier(supabase, user.id)
    if (!tierCheck.ok) {
      return NextResponse.json(
        { error: 'Feature requiere plan Pro', code: 'tier_required', tier: tierCheck.tier },
        { status: 403 }
      )
    }

    // Hard cap on chat round-trips per user per UTC month. Protects Pro
    // pricing economics against power users. See lib/ai-caps.ts.
    const cap = await checkCap(adminSupabase, user.id, 'chat')
    if (cap.over) {
      return NextResponse.json(
        { error: 'cap-exceeded', code: 'cap_exceeded', ...cap.payload },
        { status: 429 }
      )
    }

    const raw = await request.json().catch(() => null)
    const parsed = parseChatBody(raw, request.headers.get('idempotency-key'))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
    const { messages, conversationId, clientKey } = parsed.value

    // Conversación persistente (opcional). Si la tabla no existe en este
    // entorno, se ignora y el chat sigue sin historial.
    let persistTo: string | null = null
    if (conversationId) {
      const conv = await getConversation(supabase, user.id, conversationId, 1)
      if (conv.status === 'not_found') {
        return NextResponse.json({ error: 'Conversación no encontrada' }, { status: 404 })
      }
      if (conv.status === 'ok') persistTo = conversationId
    }

    const today = getTodayInTimezone()

    // Get patient context for personalized system prompt.
    // If any query fails (missing table, RLS, etc.), fall back to defaults so
    // the chat still works.
    let patientContext: PatientContext
    try {
      patientContext = await getPatientContext(supabase, user.id, today)
    } catch (ctxErr) {
      console.error('getPatientContext failed, using defaults:', ctxErr)
      patientContext = defaultPatientContext()
    }
    const systemPrompt = buildSystemPrompt(patientContext)

    const toolCtx: ToolCtx = {
      supabase,
      userId: user.id,
      today,
      requestKey: deriveRequestKey({ userId: user.id, messages, clientKey, nowMs: Date.now() }),
    }

    const callModel: CallModel = async (msgs, { finalTextOnly }) => {
      const { response, modelUsed } = await callClaudeWithFallback({
        max_tokens: 1024,
        system: systemPrompt,
        tools: cachedTools,
        messages: msgs,
        // Al agotar las rondas el modelo debe contestar en texto con lo que tiene.
        ...(finalTextOnly ? { tool_choice: { type: 'none' as const } } : {}),
      })
      await logUsage(adminSupabase, {
        user_id: user.id,
        endpoint: 'chat',
        model: modelUsed,
        ...extractCacheUsage(response),
      })
      return response
    }

    let pendingConfirmation = false
    const runTool: RunTool = async (block) => {
      try {
        const outcome = await executeTool(block.name, block.input, toolCtx)
        if (outcome.needsConfirmation) pendingConfirmation = true
        return outcome
      } catch (err) {
        if (err instanceof ToolPolicyError) {
          console.error('[chat] tool policy violation:', err.message)
          return errJson('Operación no permitida')
        }
        console.error(`[chat] tool ${block.name} failed:`, err)
        return errJson('No se pudo completar la operación')
      }
    }

    const { response, rounds, hitLimit } = await runToolLoop({ messages, callModel, runTool })
    if (hitLimit) console.warn(`[chat] tool loop limit reached (rounds=${rounds}) user=${user.id}`)

    // Extract text response
    const textContent = response.content.find(
      (block): block is Anthropic.TextBlock => block.type === 'text'
    )
    const message =
      textContent?.text ||
      (hitLimit
        ? 'Hice varias consultas y no alcancé a terminar. ¿Me das un poco más de detalle?'
        : 'No pude generar una respuesta. Intenta de nuevo.')

    let persistedConversation: string | null = null
    if (persistTo) {
      const saved = await persistExchange(supabase, user.id, persistTo, messages[messages.length - 1].content, message)
      if (saved.status === 'ok') persistedConversation = persistTo
    }

    return NextResponse.json({
      message,
      role: 'assistant',
      ...(persistedConversation ? { conversation_id: persistedConversation } : {}),
      ...(pendingConfirmation ? { pending_confirmation: true } : {}),
    })

  } catch (error) {
    console.error('Chat API error:', error)
    // Real stack/error class only goes to server logs. In production the
    // client sees a generic message — leaking lib names / file paths in
    // the response body would help anyone probing the API.
    const body: { error: string; detail?: string } = {
      error: 'Error procesando el mensaje',
    }
    if (process.env.NODE_ENV !== 'production') {
      const message = error instanceof Error ? error.message : String(error)
      const name = error instanceof Error ? error.name : 'Error'
      body.detail = `${name}: ${message}`
    }
    return NextResponse.json(body, { status: 500 })
  }
}
