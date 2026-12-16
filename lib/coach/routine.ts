// lib/coach/routine.ts
//
// "¿Qué rutina toca hoy?" para el coach, con la misma prioridad que el móvil:
//   override del día (schedule_overrides) sobre el day_key, y la fuente:
//   patient_routines activa (profesional) > training_plan_versions activa >
//   user_profiles.active_template_key (routine_blueprints) > calendario legacy.
// Antes la tool usaba siempre el calendario fijo Upper/Lower de constants.ts
// (mismo bug C6 de la auditoría): respuestas falsas para rutinas nuevas.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ROUTINE_SCHEDULE, ROUTINES } from '@/lib/constants'
import { isMissingSchemaError } from '@/lib/db-errors'

export type TodayRoutine = {
  source: 'professional' | 'plan' | 'template' | 'legacy'
  routine_name: string | null
  day_key: string | null
  rest: boolean
  overridden: boolean
  exercises: { name: string; sets: number; reps: string; rest_seconds: number | null }[]
}

type ExerciseRow = { sets: number; reps: string; rest_seconds: number | null; exercises: { name: string } | { name: string }[] | null }

function mapExercises(rows: ExerciseRow[] | null): TodayRoutine['exercises'] {
  return (rows ?? []).slice(0, 12).map((r) => {
    const ex = Array.isArray(r.exercises) ? r.exercises[0] : r.exercises
    return { name: ex?.name ?? 'Ejercicio', sets: r.sets, reps: r.reps, rest_seconds: r.rest_seconds }
  })
}

function dayKeyFrom(schedule: unknown, dayOfWeek: number): string | null {
  if (!schedule || typeof schedule !== 'object') return null
  const v = (schedule as Record<string, unknown>)[String(dayOfWeek)]
  return typeof v === 'string' && v ? v : null
}

export async function resolveTodayRoutine(
  supabase: SupabaseClient,
  userId: string,
  today: string,
  dayOfWeek: number,
): Promise<TodayRoutine> {
  const { data: override } = await supabase
    .from('schedule_overrides')
    .select('routine_type')
    .eq('user_id', userId)
    .eq('date', today)
    .maybeSingle()
  const overrideKey = (override as { routine_type?: string | null } | null)?.routine_type ?? null

  const finish = (
    source: TodayRoutine['source'],
    routineName: string | null,
    scheduledKey: string | null,
    exercises: TodayRoutine['exercises'],
  ): TodayRoutine => {
    const dayKey = overrideKey ?? scheduledKey
    return {
      source,
      routine_name: routineName,
      day_key: dayKey,
      rest: !dayKey || dayKey === 'rest',
      overridden: !!overrideKey,
      exercises: !dayKey || dayKey === 'rest' ? [] : exercises,
    }
  }

  // 1. Rutina prescrita por el profesional
  const { data: pr } = await supabase
    .from('patient_routines')
    .select('id, name, schedule')
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle()
  if (pr) {
    const p = pr as { id: string; name: string; schedule: unknown }
    const key = overrideKey ?? dayKeyFrom(p.schedule, dayOfWeek)
    const { data: ex } = key && key !== 'rest'
      ? await supabase
          .from('patient_routine_exercises')
          .select('sets, reps, rest_seconds, exercises ( name )')
          .eq('routine_id', p.id)
          .eq('day_key', key)
          .order('order_index')
      : { data: [] }
    return finish('professional', p.name, dayKeyFrom(p.schedule, dayOfWeek), mapExercises(ex as ExerciseRow[] | null))
  }

  // 2. Plan versionado (047) o 3. plantilla elegida en el perfil
  let templateKey: string | null = null
  let source: TodayRoutine['source'] = 'template'
  const plan = await supabase
    .from('training_plan_versions')
    .select('blueprint_key, inputs')
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle()
  const planRow = plan.data as { blueprint_key?: string | null; inputs?: { template_key?: unknown } | null } | null
  const planKey =
    planRow?.blueprint_key ??
    (typeof planRow?.inputs?.template_key === 'string' ? planRow.inputs.template_key : null)
  if (!plan.error && planKey) {
    templateKey = planKey
    source = 'plan'
  } else if (plan.error && !isMissingSchemaError(plan.error)) {
    console.error('[coach/routine] training_plan_versions:', plan.error.code)
  }
  if (!templateKey) {
    const { data: prof } = await supabase.from('user_profiles').select('active_template_key').eq('user_id', userId).maybeSingle()
    templateKey = (prof as { active_template_key?: string | null } | null)?.active_template_key ?? null
  }
  if (templateKey) {
    const { data: bp } = await supabase
      .from('routine_blueprints')
      .select('template_key, name, schedule')
      .eq('template_key', templateKey)
      .maybeSingle()
    if (bp) {
      const b = bp as { template_key: string; name: string; schedule: unknown }
      const key = overrideKey ?? dayKeyFrom(b.schedule, dayOfWeek)
      const { data: ex } = key && key !== 'rest'
        ? await supabase
            .from('routine_blueprint_exercises')
            .select('sets, reps, rest_seconds, exercises ( name )')
            .eq('template_key', b.template_key)
            .eq('day_key', key)
            .order('order_index')
        : { data: [] }
      return finish(source, b.name, dayKeyFrom(b.schedule, dayOfWeek), mapExercises(ex as ExerciseRow[] | null))
    }
  }

  // 4. Calendario legacy Upper/Lower
  const legacyKey = ROUTINE_SCHEDULE[dayOfWeek] ?? 'rest'
  const key = overrideKey ?? legacyKey
  const legacy = ROUTINES[key]
  return finish(
    'legacy',
    legacy ? 'Upper/Lower' : null,
    legacyKey,
    legacy ? legacy.exercises.map((e) => ({ name: e.name, sets: e.sets, reps: String(e.reps), rest_seconds: null })) : [],
  )
}
