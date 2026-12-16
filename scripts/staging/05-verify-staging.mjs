#!/usr/bin/env node
// scripts/staging/05-verify-staging.mjs
//
// Humo de STAGING después de sembrar: inicia sesión como cada usuario
// sintético (anon key + contraseña) y comprueba
//   A) RLS: dueño / profesional vinculado / no vinculado / anon, journal privado,
//      escritura de dieta solo para nutrición, Storage por carpeta.
//   B) Compatibilidad con la app publicada (build #27): las consultas EXACTAS
//      de fitkis-mobile@master siguen funcionando con el esquema nuevo.
// Las escrituras de prueba se borran al final (con service role).
//
// Uso: node scripts/staging/05-verify-staging.mjs
// Variables: STAGING_SUPABASE_URL, STAGING_ANON_KEY, STAGING_SERVICE_ROLE_KEY, STAGING_SEED_PASSWORD

import { createClient } from '@supabase/supabase-js'
import { loadEnv, requireVars, assertStagingTarget, fail, shortRef } from './lib/env.mjs'
import { stagingAdmin } from './lib/clients.mjs'
import { ATHLETES, PROFESSIONALS } from './lib/seed-data.mjs'

const env = loadEnv()
requireVars(env, ['STAGING_SUPABASE_URL', 'STAGING_ANON_KEY', 'STAGING_SERVICE_ROLE_KEY', 'STAGING_SEED_PASSWORD'])
const { stagingRef } = assertStagingTarget(env, { needApi: true })
const admin = stagingAdmin(env)
const OPTS = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }

const results = []
const cleanup = []
function check(group, name, pass, detail = '') {
  results.push({ group, name, pass: !!pass, detail })
}

async function login(email) {
  const c = createClient(env.STAGING_SUPABASE_URL, env.STAGING_ANON_KEY, OPTS)
  const { data, error } = await c.auth.signInWithPassword({ email, password: env.STAGING_SEED_PASSWORD })
  if (error) fail(`No pude iniciar sesión como ${email}: ${error.message} (¿corriste 04-seed-synthetic?)`)
  return { c, id: data.user.id }
}
const rows = async (q) => { const { data, error } = await q; return { n: data?.length ?? 0, data, error } }

console.log(`Verificación de staging ${shortRef(stagingRef)}`)
const ana = await login(ATHLETES.ana.email)
const bruno = await login(ATHLETES.bruno.email)
const carla = await login(ATHLETES.carla.email)
const diego = await login(ATHLETES.diego.email)
const nutri = await login(PROFESSIONALS.nutri.email)
const coach = await login(PROFESSIONALS.coach.email)
const anon = createClient(env.STAGING_SUPABASE_URL, env.STAGING_ANON_KEY, OPTS)

// ─── A) RLS ─────────────────────────────────────────────────────────────────
{
  let r = await rows(ana.c.from('food_entries').select('id').eq('user_id', ana.id))
  check('RLS', 'atleta lee sus food_entries', r.n > 0, `${r.n} filas ${r.error?.code ?? ''}`)
  r = await rows(ana.c.from('food_logs').select('id').eq('user_id', bruno.id))
  check('RLS', 'atleta NO lee food_logs de otro atleta', r.n === 0, `${r.n} filas`)
  const ins = await ana.c.from('food_logs').insert({ user_id: bruno.id, date: '2026-01-01', meal: 'comida', group_type: 'fruta', quantity: 1 })
  check('RLS', 'atleta NO escribe food_logs de otro', !!ins.error, ins.error?.code ?? 'insert permitido')

  for (const t of ['food_logs', 'food_entries', 'daily_checkins', 'hydration_logs', 'supplements', 'athlete_assessments', 'weight_logs', 'cardio_sessions']) {
    r = await rows(nutri.c.from(t).select('*').eq('user_id', bruno.id).limit(5))
    check('RLS', `nutrióloga vinculada lee ${t} del paciente`, r.n > 0, `${r.n} filas ${r.error?.code ?? ''}`)
  }
  r = await rows(nutri.c.from('food_logs').select('id').eq('user_id', ana.id).limit(5))
  check('RLS', 'nutrióloga NO lee atleta no vinculado', r.n === 0, `${r.n} filas`)
  r = await rows(nutri.c.from('journal_entries').select('id').eq('user_id', bruno.id))
  const own = await rows(bruno.c.from('journal_entries').select('id'))
  check('RLS', 'journal privado: profesional vinculado NO lo lee', r.n === 0 && own.n > 0, `prof ${r.n} · dueño ${own.n}`)

  r = await rows(coach.c.from('gym_sessions').select('id').eq('user_id', carla.id))
  check('RLS', 'entrenador vinculado lee gym_sessions', r.n > 0, `${r.n} filas`)
  r = await rows(coach.c.from('patient_routines').select('id').eq('user_id', carla.id))
  check('RLS', 'entrenador lee la rutina que prescribió', r.n > 0, `${r.n} filas`)
  const dc = await coach.c.from('diet_configs').insert({ user_id: carla.id, effective_date: '2030-01-01', active: false })
  check('RLS', 'entrenador NO prescribe dieta (solo nutrición)', !!dc.error, dc.error?.code ?? 'insert permitido')
  const dn = await nutri.c.from('diet_configs').insert({ user_id: bruno.id, effective_date: '2030-01-01', active: false, notes: 'probe verify' }).select('id')
  check('RLS', 'nutrióloga SÍ prescribe dieta a su paciente', !dn.error, dn.error?.code ?? 'ok')
  if (dn.data?.[0]) cleanup.push(['diet_configs', dn.data[0].id])

  const conv = await carla.c.from('coach_conversations').insert({ user_id: carla.id, title: 'probe verify' }).select('id')
  if (conv.data?.[0]) cleanup.push(['coach_conversations', conv.data[0].id])
  r = await rows(coach.c.from('coach_conversations').select('id').eq('user_id', carla.id))
  check('RLS', 'conversaciones del coach IA: solo el dueño', !conv.error && r.n === 0, `prof ${r.n} ${conv.error?.code ?? ''}`)

  r = await rows(anon.from('practitioners').select('id'))
  check('RLS', 'anon NO lee la tabla practitioners (049)', r.n === 0, `${r.n} filas`)
  r = await rows(anon.from('practitioners_public').select('id, display_name'))
  check('RLS', 'anon lee practitioners_public (booking)', r.n >= 2, `${r.n} filas ${r.error?.code ?? ''}`)
  r = await rows(ana.c.from('practitioners').select('id').eq('kind', 'nutricion'))
  check('RLS', 'atleta NO vinculado no ve practitioners', r.n === 0, `${r.n} filas`)

  r = await rows(diego.c.from('athlete_assessments').select('safety_flags').eq('user_id', diego.id))
  check('Seguridad', 'menor: bandera "minor" en su evaluación', (r.data?.[0]?.safety_flags || []).includes('minor'), JSON.stringify(r.data?.[0]?.safety_flags))
  const { data: dp } = await diego.c.from('diet_configs').select('kcal_target, plan_mode').eq('active', true)
  check('Seguridad', 'menor: sin meta calórica automática', (dp || []).every((x) => x.kcal_target == null), JSON.stringify(dp))

  // Storage
  const { data: photos } = await ana.c.from('progress_photos').select('photo_url').limit(1)
  const path = photos?.[0]?.photo_url
  const s1 = path ? await ana.c.storage.from('progress-photos').createSignedUrl(path, 60) : { error: { message: 'sin foto' } }
  check('Storage', 'atleta abre su foto de progreso', !s1.error, s1.error?.message ?? 'ok')
  if (s1.data?.signedUrl) {
    const resp = await fetch(s1.data.signedUrl)
    check('Storage', 'la URL firmada descarga la imagen', resp.ok && (resp.headers.get('content-type') || '').startsWith('image/'), `HTTP ${resp.status}`)
  }
  const s2 = path ? await bruno.c.storage.from('progress-photos').createSignedUrl(path, 60) : { error: null }
  check('Storage', 'otro atleta NO abre esa foto', !!s2.error, s2.error?.message ?? 'URL emitida')
  const up = await bruno.c.storage.from('progress-photos').upload(`${ana.id}/intruso.png`, new Uint8Array([1, 2, 3]), { contentType: 'image/png' })
  check('Storage', 'NO se sube a la carpeta de otro', !!up.error, up.error?.message ?? 'subida permitida')
  const up2 = await bruno.c.storage.from('inbody-scans').upload(`${bruno.id}/probe.jpg`, new Uint8Array([255, 216, 255]), { contentType: 'image/jpeg', upsert: true })
  check('Storage', 'atleta sube a su carpeta de inbody-scans', !up2.error, up2.error?.message ?? 'ok')
  if (!up2.error) cleanup.push(['storage:inbody-scans', `${bruno.id}/probe.jpg`])
}

// ─── B) Compatibilidad con build #27 (consultas literales de fitkis-mobile@master) ─
{
  let q = await bruno.c.from('practitioner_patients')
    .select('id, accepted_at, invited_at, practitioners ( id, display_name, clinic_name, specialty, address )')
    .eq('patient_id', bruno.id).eq('status', 'active').maybeSingle()
  check('Build #27', 'useActivePractitioner (embed practitioners)', !q.error && q.data?.practitioners?.display_name, q.error?.message ?? q.data?.practitioners?.display_name)

  q = await bruno.c.from('practitioner_patients').select('practitioners ( display_name )')
    .eq('patient_id', bruno.id).in('status', ['pending', 'active']).order('created_at', { ascending: false })
  check('Build #27', 'usePractitionerNoticeName', !q.error && q.data?.[0]?.practitioners?.display_name, q.error?.message ?? 'ok')

  const { data: rel } = await bruno.c.from('practitioner_patients').select('practitioner_id').eq('patient_id', bruno.id).maybeSingle()
  q = await bruno.c.from('practitioners').select('id, display_name, specialty, clinic_name, schedule, default_duration')
    .eq('id', rel?.practitioner_id).eq('active', true).maybeSingle()
  check('Build #27', 'agendar/[id]: paciente vinculado lee su profesional', !q.error && q.data?.id, q.error?.message ?? (q.data ? 'ok' : 'null'))

  q = await bruno.c.from('diet_configs').select('id, prescribed_by, practitioners:prescribed_by ( display_name )')
    .eq('user_id', bruno.id).eq('active', true).order('effective_date', { ascending: false }).limit(1).maybeSingle()
  check('Build #27', 'onboarding/diet: dieta prescrita con nombre', !q.error && q.data?.practitioners?.display_name, q.error?.message ?? 'ok')

  q = await ana.c.from('user_profiles').select('tier').eq('user_id', ana.id).maybeSingle()
  check('Build #27', 'useTier (user_profiles.tier)', !q.error && q.data?.tier, q.error?.message ?? q.data?.tier)

  q = await ana.c.from('notification_prefs').select('*').eq('user_id', ana.id).maybeSingle()
  check('Build #27', 'notification_prefs', !q.error && q.data, q.error?.message ?? 'ok')

  q = await ana.c.from('routine_blueprint_exercises')
    .select('template_key, day_key, order_index, exercise_db_id, sets, reps, rest_seconds, tip_es, exercise:exercises ( id, name, gif_url, body_part, target, equipment, secondary_muscles, instructions, instructions_es )')
    .eq('template_key', ATHLETES.ana.template).order('day_key').order('order_index')
  check('Build #27', 'useUserRoutine (embed exercises)', !q.error && q.data?.length && q.data[0].exercise, q.error?.message ?? `${q.data?.length} filas`)

  const { data: oneSet } = await carla.c.from('session_sets').select('exercise_id, gym_sessions!inner(routine_type)').limit(1)
  const ex = oneSet?.[0]
  q = ex ? await carla.c.from('session_sets').select('*, gym_sessions!inner(*)')
    .eq('exercise_id', ex.exercise_id).eq('gym_sessions.routine_type', ex.gym_sessions.routine_type).order('set_number') : { error: { message: 'sin sets' } }
  check('Build #27', 'checkProgression (session_sets!inner gym_sessions)', !q.error && q.data?.length, q.error?.message ?? `${q.data?.length} filas`)

  q = await ana.c.from('food_logs').insert({ user_id: ana.id, date: '2026-01-02', meal: 'snack1', group_type: 'fruta', quantity: 1, food_name: 'probe verify' }).select('id')
  check('Build #27', 'insert food_logs con la forma vieja (sin entry_id)', !q.error, q.error?.message ?? 'ok')
  if (q.data?.[0]) cleanup.push(['food_logs', q.data[0].id])

  q = await ana.c.from('gym_sessions').insert({ user_id: ana.id, date: '2026-01-02', routine_type: 'fb_a', cardio_minutes: null, cardio_speed: null }).select().maybeSingle()
  check('Build #27', 'insert gym_sessions con rutina nueva (fb_a, 047)', !q.error, q.error?.message ?? 'ok')
  if (q.data?.id) cleanup.push(['gym_sessions', q.data.id])

  q = await ana.c.from('food_equivalents').select('*').limit(3)
  check('Build #27', 'food_equivalents legible', !q.error && q.data?.length === 3, q.error?.message ?? 'ok')

  q = await bruno.c.from('appointments').select('id, starts_at, duration_minutes, status, notes').eq('practitioner_id', rel?.practitioner_id).order('starts_at', { ascending: true })
  check('Build #27', 'useNextAppointment', !q.error && q.data?.length, q.error?.message ?? `${q.data?.length} filas`)
}

// ─── Limpieza de escrituras de prueba ───────────────────────────────────────
for (const [table, id] of cleanup) {
  if (table.startsWith('storage:')) await admin.storage.from(table.slice(8)).remove([id])
  else await admin.from(table).delete().eq('id', id)
}

// ─── Reporte ────────────────────────────────────────────────────────────────
let failed = 0
let group = ''
for (const r of results) {
  if (r.group !== group) { group = r.group; console.log(`\n${group}`) }
  if (!r.pass) failed++
  console.log(`  ${r.pass ? '✔' : '✖'} ${r.name}${r.detail ? `  (${String(r.detail).slice(0, 120)})` : ''}`)
}
console.log(`\n${results.length - failed}/${results.length} comprobaciones OK.`)
if (failed) fail(`${failed} comprobación(es) fallaron.`)
