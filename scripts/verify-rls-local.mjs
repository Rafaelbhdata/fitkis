#!/usr/bin/env node
// scripts/verify-rls-local.mjs
//
// Verificación reproducible de RLS de las migraciones Athlete 360 (043–049)
// contra el Supabase LOCAL. Nunca contra producción: aborta si la URL no es
// localhost/127.0.0.1.
//
// Uso (desde la raíz del repo web, con `npx supabase start` corriendo):
//   node scripts/verify-rls-local.mjs
// Las llaves se leen de `npx supabase status -o env` (o de las variables
// LOCAL_SUPABASE_URL / LOCAL_SUPABASE_ANON_KEY / LOCAL_SUPABASE_SERVICE_ROLE_KEY).
//
// Escenario:
//   A = atleta dueño de los datos · B = otro atleta · P = profesional con
//   relación ACTIVA con A · Q = profesional sin relación · anon = sin sesión.

import { execSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'

// ─── Config ────────────────────────────────────────────────────────────────
function loadLocalEnv() {
  if (process.env.LOCAL_SUPABASE_URL) {
    return {
      url: process.env.LOCAL_SUPABASE_URL,
      anon: process.env.LOCAL_SUPABASE_ANON_KEY,
      service: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY,
    }
  }
  const out = execSync('npx supabase status -o env', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const env = Object.fromEntries(
    out.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => {
      const i = l.indexOf('=')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, '')]
    }),
  )
  return { url: env.API_URL, anon: env.ANON_KEY, service: env.SERVICE_ROLE_KEY }
}

const { url, anon, service } = loadLocalEnv()
if (!url || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) {
  console.error(`ABORTADO: la URL "${url}" no es local. Este script solo corre contra Supabase local.`)
  process.exit(2)
}
if (!anon || !service) {
  console.error('ABORTADO: faltan llaves locales (¿corre `npx supabase start`?).')
  process.exit(2)
}

const opts = { auth: { autoRefreshToken: false, persistSession: false } }
const admin = createClient(url, service, opts)
const anonClient = createClient(url, anon, opts)

// ─── Helpers ───────────────────────────────────────────────────────────────
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const stamp = Date.now()
const createdUserIds = []

async function makeUser(tag) {
  const email = `rls-${tag}-${stamp}@example.test`
  const password = `Pw-${stamp}-${tag}!`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error) throw new Error(`createUser ${tag}: ${error.message}`)
  createdUserIds.push(data.user.id)
  const client = createClient(url, anon, opts)
  const { error: signErr } = await client.auth.signInWithPassword({ email, password })
  if (signErr) throw new Error(`signIn ${tag}: ${signErr.message}`)
  return { id: data.user.id, client }
}

async function selectCount(client, table, filter) {
  let q = client.from(table).select('*', { count: 'exact', head: true })
  if (filter) q = filter(q)
  const { count, error } = await q
  return { count: count ?? 0, error }
}

const today = new Date().toISOString().slice(0, 10)

// ─── Escenario ─────────────────────────────────────────────────────────────
async function main() {
  const A = await makeUser('athlete-a')
  const B = await makeUser('athlete-b')
  const P = await makeUser('pro-p')
  const Q = await makeUser('pro-q')

  // Profesionales (vía service role: el alta real la hace el onboarding web).
  const { data: pracP, error: ePracP } = await admin.from('practitioners')
    .insert({ user_id: P.id, display_name: 'Pro P', license_number: 'LIC-P', address: 'Calle Privada 1', active: true })
    .select('id').single()
  if (ePracP) throw new Error(`practitioner P: ${ePracP.message}`)
  const { data: pracQ, error: ePracQ } = await admin.from('practitioners')
    .insert({ user_id: Q.id, display_name: 'Pro Q', license_number: 'LIC-Q', active: true })
    .select('id').single()
  if (ePracQ) throw new Error(`practitioner Q: ${ePracQ.message}`)
  const { error: eRel } = await admin.from('practitioner_patients')
    .insert({ practitioner_id: pracP.id, patient_id: A.id, status: 'active', accepted_at: new Date().toISOString() })
  if (eRel) throw new Error(`relation P→A: ${eRel.message}`)

  // ── 1. El dueño escribe en todas las tablas nuevas ──────────────────────
  const writes = {}
  const ins = async (table, row) => {
    const { data, error } = await A.client.from(table).insert(row).select().single()
    writes[table] = data
    check(`dueño INSERT ${table}`, !error, error?.message)
    return data
  }
  const entry = await ins('food_entries', {
    user_id: A.id, date: today, meal: 'comida', name: 'Pechuga de pollo', grams: 150,
    kcal: 248, protein_g: 46.5, carbs_g: 0, fat_g: 5.4, source: 'fatsecret', estimation_method: 'database',
  })
  await ins('food_logs', { user_id: A.id, date: today, meal: 'comida', group_type: 'proteina', quantity: 4, food_name: 'Pechuga', entry_id: entry?.id })
  await ins('daily_checkins', { user_id: A.id, date: today, sleep_hours: 7.5, sleep_quality: 4, energy: 3, stress: 2 })
  await ins('hydration_logs', { user_id: A.id, date: today, ml: 500 })
  const supp = await ins('supplements', { user_id: A.id, name: 'Creatina', dose: 5, unit: 'g' })
  await ins('supplement_logs', { supplement_id: supp?.id, user_id: A.id, date: today })
  await ins('journal_entries', { user_id: A.id, date: today, free_text: 'nota privada', kind: 'evening' })
  await ins('athlete_assessments', { user_id: A.id, data: { goals: { primary: 'fuerza' } }, completed_sections: ['goals'] })
  await ins('cardio_sessions', { user_id: A.id, date: today, kind: 'run', distance_km: 5, duration_s: 1680, rpe: 6 })
  await ins('training_plan_versions', { user_id: A.id, version: 1, source: 'template_engine', inputs: { days: 3 } })
  const conv = await ins('coach_conversations', { user_id: A.id, title: 'Prueba' })
  await ins('coach_messages', { conversation_id: conv?.id, user_id: A.id, role: 'user', content: 'hola' })
  await ins('coach_tool_writes', { user_id: A.id, idempotency_key: `k-${stamp}-0123456789abcdef`, tool: 'add_food_log' })

  // gym_sessions: el CHECK flexible acepta rutinas nuevas y rechaza > 64.
  const { error: eFb } = await A.client.from('gym_sessions').insert({ user_id: A.id, date: today, routine_type: 'fb_a' })
  check('gym_sessions acepta routine_type "fb_a" (CHECK legacy eliminado)', !eFb, eFb?.message)
  const { error: eLong } = await A.client.from('gym_sessions').insert({ user_id: A.id, date: today, routine_type: 'x'.repeat(65) })
  check('gym_sessions rechaza routine_type de 65 caracteres', !!eLong, eLong?.code)

  const ownerTables = [
    'food_entries', 'daily_checkins', 'hydration_logs', 'supplements', 'supplement_logs',
    'journal_entries', 'athlete_assessments', 'cardio_sessions', 'training_plan_versions',
    'coach_conversations', 'coach_messages', 'coach_tool_writes',
  ]

  // ── 2. Dueño ve lo suyo; B no ve nada de A ──────────────────────────────
  for (const t of ownerTables) {
    const own = await selectCount(A.client, t, (q) => q.eq('user_id', A.id))
    check(`dueño SELECT ${t}`, own.count >= 1 && !own.error, `filas=${own.count}`)
    const other = await selectCount(B.client, t, (q) => q.eq('user_id', A.id))
    check(`otro atleta NO ve ${t} de A`, other.count === 0, `filas=${other.count}`)
  }

  // ── 3. B no puede escribir a nombre de A ni colgarse de sus filas ───────
  const { error: eBIns } = await B.client.from('daily_checkins').insert({ user_id: A.id, date: '2026-01-01', energy: 3 })
  check('otro atleta NO inserta daily_checkins con user_id de A', !!eBIns, eBIns?.code)
  const { data: bUpd } = await B.client.from('daily_checkins').update({ energy: 1 }).eq('user_id', A.id).select()
  check('otro atleta NO actualiza daily_checkins de A', (bUpd ?? []).length === 0, `filas=${(bUpd ?? []).length}`)
  const { error: eBFk } = await B.client.from('food_logs')
    .insert({ user_id: B.id, date: today, meal: 'cena', group_type: 'fruta', quantity: 1, entry_id: entry?.id })
  check('FK compuesta: B NO cuelga food_logs de la food_entry de A', !!eBFk, eBFk?.code)
  const { error: eBSupp } = await B.client.from('supplement_logs')
    .insert({ supplement_id: supp?.id, user_id: B.id, date: '2026-03-03' })
  check('FK compuesta: B NO registra toma del suplemento de A', eBSupp?.code === '23503', eBSupp?.code)
  const { error: eBMsg } = await B.client.from('coach_messages')
    .insert({ conversation_id: conv?.id, user_id: B.id, role: 'user', content: 'intruso' })
  check('FK compuesta: B NO escribe en la conversación de A', !!eBMsg, eBMsg?.code)

  // ── 4. Profesional vinculado: lee bienestar/nutrición, NO journal/coach ─
  const proReadable = [
    'food_entries', 'daily_checkins', 'hydration_logs', 'supplements', 'supplement_logs',
    'athlete_assessments', 'cardio_sessions', 'training_plan_versions', 'food_logs',
  ]
  for (const t of proReadable) {
    const r = await selectCount(P.client, t, (q) => q.eq('user_id', A.id))
    check(`profesional vinculado LEE ${t}`, r.count >= 1 && !r.error, `filas=${r.count}`)
    const rq = await selectCount(Q.client, t, (q) => q.eq('user_id', A.id))
    check(`profesional NO vinculado NO lee ${t}`, rq.count === 0, `filas=${rq.count}`)
  }
  for (const t of ['journal_entries', 'coach_conversations', 'coach_messages', 'coach_tool_writes']) {
    const r = await selectCount(P.client, t, (q) => q.eq('user_id', A.id))
    check(`profesional vinculado NO lee ${t} (privado)`, r.count === 0, `filas=${r.count}`)
  }
  const { error: ePIns } = await P.client.from('daily_checkins').insert({ user_id: A.id, date: '2026-02-02', energy: 5 })
  check('profesional vinculado NO escribe daily_checkins del atleta', !!ePIns, ePIns?.code)
  const { data: pUpd } = await P.client.from('supplements').update({ dose: 99 }).eq('user_id', A.id).select()
  check('profesional vinculado NO modifica supplements del atleta', (pUpd ?? []).length === 0, `filas=${(pUpd ?? []).length}`)

  // ── 4b. Compatibilidad: app publicada (build #27) y portal ──────────────
  const { error: eLegacyFood } = await A.client.from('food_logs')
    .insert({ user_id: A.id, date: today, meal: 'snack1', group_type: 'fruta', quantity: 1, food_name: 'Manzana' })
  check('compat: food_logs sin entry_id (forma actual de la app)', !eLegacyFood, eLegacyFood?.message)
  const { error: eFav } = await A.client.from('favorite_meals').insert({ user_id: A.id, name: 'Fav', meal: null, items: [] })
  check('compat: favorite_meals con meal NULL (como en prod)', !eFav, eFav?.message)
  const { data: gs } = await A.client.from('gym_sessions').select('id').eq('user_id', A.id).limit(1).single()
  const { data: setRow, error: eSet } = await A.client.from('session_sets')
    .insert({ session_id: gs?.id, exercise_id: '0025', set_number: 1, lbs: 80, reps: 8 }).select('unit, rpe').single()
  check('compat: session_sets sin unit/rpe → unit = lb', !eSet && setRow?.unit === 'lb' && setRow?.rpe === null, eSet?.message ?? `unit=${setRow?.unit}`)
  const { error: eJLegacy } = await A.client.from('journal_entries').insert({ user_id: A.id, date: '2026-01-15', free_text: 'sin kind' })
  check('compat: journal_entries sin kind', !eJLegacy, eJLegacy?.message)
  const { error: eDiet } = await P.client.from('diet_configs')
    .insert({ user_id: A.id, effective_date: today, prescribed_by: pracP.id, proteina: 8, active: true })
  check('portal: nutrióloga vinculada prescribe diet_configs', !eDiet, eDiet?.message)
  const { data: dietRow } = await A.client.from('diet_configs').select('plan_mode, kcal_target').eq('user_id', A.id).limit(1).single()
  check('compat: diet_configs nuevo con plan_mode NULL (= equivalentes)', dietRow?.plan_mode === null && dietRow?.kcal_target === null)
  const { error: eW } = await P.client.from('weight_logs').insert({ user_id: A.id, date: today, weight_kg: 80, muscle_mass_kg: 35 })
  check('portal: nutrióloga registra weight_logs con composición', !eW, eW?.message)
  const prof = await selectCount(P.client, 'user_profiles', (q) => q.eq('user_id', A.id))
  check('portal: nutrióloga lee user_profiles del paciente', prof.count === 1, `filas=${prof.count}`)
  const { error: eAct } = await A.client.from('user_profiles').update({ activity_level: 'moderate' }).eq('user_id', A.id)
  check('contrato: activity_level acepta "moderate"', !eAct, eAct?.message)
  const { error: eActBad } = await A.client.from('user_profiles').update({ activity_level: 'extreme' }).eq('user_id', A.id)
  check('contrato: activity_level rechaza valores fuera de la lista', eActBad?.code === '23514', eActBad?.code)
  const { data: tpv } = await A.client.from('training_plan_versions').select('blueprint_key, inputs').eq('user_id', A.id).single()
  check('contrato: training_plan_versions.blueprint_key existe (NULL) e inputs se guarda', tpv?.blueprint_key === null && tpv?.inputs?.days === 3)
  const { data: profRow } = await A.client.from('user_profiles').select('tier, units, hydration_target_ml').eq('user_id', A.id).single()
  check('compat: user_profiles nuevo → tier pro, units metric, hydration_target_ml NULL',
    profRow?.tier === 'pro' && profRow?.units === 'metric' && profRow?.hydration_target_ml === null, JSON.stringify(profRow))

  // ── 5. practitioners / practitioners_public ─────────────────────────────
  const anonPrac = await selectCount(anonClient, 'practitioners')
  check('anon NO lee la tabla practitioners', anonPrac.count === 0, `filas=${anonPrac.count}`)
  const { data: pub, error: ePub } = await anonClient.from('practitioners_public').select('*').eq('id', pracP.id).maybeSingle()
  check('anon lee practitioners_public del profesional activo', !!pub && !ePub, ePub?.message)
  const leaked = pub ? ['user_id', 'license_number', 'address', 'inactivity_threshold_days', 'min_adherence_pct'].filter((k) => k in pub) : []
  check('practitioners_public NO expone columnas sensibles', pub && leaked.length === 0, leaked.join(',') || `cols=${pub ? Object.keys(pub).join(',') : ''}`)
  // Lo que pide la app móvil publicada (agendar/[id].tsx) para su profesional.
  const { data: aPrac, error: eAPrac } = await A.client.from('practitioners')
    .select('id, display_name, specialty, clinic_name, schedule, default_duration').eq('id', pracP.id).eq('active', true).maybeSingle()
  check('paciente vinculado lee su profesional (contrato de agendar/[id].tsx)', !!aPrac && !eAPrac, eAPrac?.message)
  const { data: emb, error: eEmb } = await A.client.from('practitioner_patients')
    .select('id, status, practitioners ( id, display_name, clinic_name, specialty, address )').eq('patient_id', A.id).eq('status', 'active').maybeSingle()
  check('paciente vinculado: embed practitioner_patients → practitioners (useActivePractitioner)', !!emb?.practitioners && !eEmb, eEmb?.message)
  // Invitación PENDIENTE (bandeja de /api/invitations): el paciente ve al profesional que lo invitó.
  await admin.from('practitioner_patients').insert({ practitioner_id: pracQ.id, patient_id: B.id, status: 'pending' })
  const { data: inv, error: eInv } = await B.client.from('practitioner_patients')
    .select('id, status, practitioners ( id, display_name, clinic_name, specialty, address )').eq('patient_id', B.id).eq('status', 'pending')
  check('invitación pendiente: el paciente ve al profesional que lo invitó (/api/invitations)', !eInv && inv?.[0]?.practitioners?.id === pracQ.id, eInv?.message)
  await B.client.from('daily_checkins').insert({ user_id: B.id, date: today, energy: 4 })
  const ownB = await selectCount(B.client, 'daily_checkins', (q) => q.eq('user_id', B.id))
  const pendingRead = ownB.count === 1
    ? await selectCount(Q.client, 'daily_checkins', (q) => q.eq('user_id', B.id))
    : { count: -1 }
  check('invitación pendiente: el profesional aún NO lee datos del paciente', pendingRead.count === 0, `filas=${pendingRead.count}`)
  const { data: bPrac } = await B.client.from('practitioners').select('id').eq('id', pracP.id).maybeSingle()
  check('atleta NO vinculado NO lee la fila de practitioners', !bPrac)
  const { data: pOwn } = await P.client.from('practitioners').select('id, license_number').eq('user_id', P.id).maybeSingle()
  check('profesional sigue leyendo su propia fila', !!pOwn)
  const { data: rpcRows, error: eRpc } = await P.client.rpc('get_practitioner_patients', { practitioner_uuid: pracP.id })
  check('get_practitioner_patients: P ve a su paciente', !eRpc && (rpcRows ?? []).some((r) => r.patient_id === A.id), eRpc?.message)
  const { data: rpcQ } = await Q.client.rpc('get_practitioner_patients', { practitioner_uuid: pracP.id })
  check('get_practitioner_patients: Q NO ve pacientes de P', (rpcQ ?? []).length === 0, `filas=${(rpcQ ?? []).length}`)

  // ── 6. appointment_slots: solo lectura para anon ────────────────────────
  const { data: appt, error: eAppt } = await admin.from('appointments')
    .insert({ practitioner_id: pracP.id, patient_name: 'Paciente', patient_email: 'p@example.test', starts_at: `${today}T18:00:00Z`, duration_minutes: 60 })
    .select('id, starts_at').single()
  if (eAppt) throw new Error(`appointment: ${eAppt.message}`)
  const anonSlots = await selectCount(anonClient, 'appointment_slots', (q) => q.eq('practitioner_id', pracP.id))
  check('anon LEE appointment_slots', anonSlots.count === 1, `filas=${anonSlots.count}`)
  const { error: eSlotUpd } = await anonClient.from('appointment_slots')
    .update({ duration_minutes: 1 }).eq('practitioner_id', pracP.id)
  const { data: apptAfter } = await admin.from('appointments').select('duration_minutes').eq('id', appt.id).single()
  check('anon NO modifica citas vía appointment_slots', !!eSlotUpd && apptAfter.duration_minutes === 60, eSlotUpd?.code)
  const { error: eSlotDel } = await anonClient.from('appointment_slots').delete().eq('practitioner_id', pracP.id)
  const { data: apptStill } = await admin.from('appointments').select('id').eq('id', appt.id).maybeSingle()
  check('anon NO borra citas vía appointment_slots', !!eSlotDel && !!apptStill, eSlotDel?.code)

  // ── 7. booking_rate_limits: solo service role ───────────────────────────
  const { error: eRlAnon } = await anonClient.from('booking_rate_limits').insert({ scope: 'ip', key_hash: 'a'.repeat(64) })
  check('anon NO escribe booking_rate_limits', !!eRlAnon, eRlAnon?.code)
  const { error: eRlAuth } = await A.client.from('booking_rate_limits').select('id').limit(1)
  check('authenticated NO lee booking_rate_limits', !!eRlAuth, eRlAuth?.code)
  const { error: eRlSvc } = await admin.from('booking_rate_limits').insert({ scope: 'email', key_hash: 'b'.repeat(64) })
  check('service role escribe booking_rate_limits', !eRlSvc, eRlSvc?.message)
}

try {
  await main()
} catch (e) {
  check('escenario', false, e instanceof Error ? e.message : String(e))
} finally {
  for (const id of createdUserIds) await admin.auth.admin.deleteUser(id).catch(() => {})
  await admin.from('booking_rate_limits').delete().in('key_hash', ['b'.repeat(64)])
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} verificaciones OK`)
process.exit(failed.length ? 1 : 0)
