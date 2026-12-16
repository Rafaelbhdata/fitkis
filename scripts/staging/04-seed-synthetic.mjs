#!/usr/bin/env node
// scripts/staging/04-seed-synthetic.mjs
//
// Seed SINTÉTICO para STAGING: 1 nutrióloga, 1 entrenador y 4 atletas
// (independiente · vinculado a nutrióloga · vinculado a entrenador · menor de
// edad con bandera de seguridad) con ~14 días de datos realistas.
//
// - Emails @fitkis-staging.test (TLD reservado, nunca entregable).
// - Contraseña de TODOS los usuarios: STAGING_SEED_PASSWORD (env, nunca en el repo).
// - Determinista (PRNG con semilla fija); fechas relativas a "hoy" en
//   America/Mexico_City (el día de hoy queda "en curso": solo lo ya pasado).
// - Tolerante al esquema: si una tabla/columna nueva (043–049) no existe, se
//   omite y se reporta, igual que el contrato pide al móvil.
// - Requiere los catálogos (03-copy-catalogs) para rutinas y alimentos SMAE;
//   sin ellos usa respaldos y omite lo que dependa de `exercises`.
//
// Uso:
//   node scripts/staging/04-seed-synthetic.mjs            # falla si ya hay usuarios del seed
//   node scripts/staging/04-seed-synthetic.mjs --reset    # borra los usuarios del seed y vuelve a sembrar
//   node scripts/staging/04-seed-synthetic.mjs --reset-only
//   node scripts/staging/04-seed-synthetic.mjs --days 21
//
// Variables: STAGING_SUPABASE_URL, STAGING_SERVICE_ROLE_KEY, STAGING_SEED_PASSWORD

import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { loadEnv, requireVars, assertStagingTarget, parseArgs, fail, shortRef } from './lib/env.mjs'
import { stagingAdmin, safeWrite, safeUpdate, isMissingTable } from './lib/clients.mjs'
import {
  SEED_DOMAIN, SEED_TAG, PROFESSIONALS, WEEK_SCHEDULE, ATHLETES, FOODS, LABELLED_FOODS, MEAL_TEMPLATES,
  SMAE_MACROS, GROUPS, JOURNAL_TEXTS, JOURNAL_QUESTIONS, CHECKIN_NOTES,
} from './lib/seed-data.mjs'

const args = parseArgs()
const env = loadEnv()
requireVars(env, ['STAGING_SUPABASE_URL', 'STAGING_SERVICE_ROLE_KEY', ...(args['reset-only'] ? [] : ['STAGING_SEED_PASSWORD'])])
const { stagingRef } = assertStagingTarget(env, { needApi: true })
if (!args['reset-only'] && env.STAGING_SEED_PASSWORD.length < 10) fail('STAGING_SEED_PASSWORD debe tener al menos 10 caracteres.')

const sb = stagingAdmin(env)
const DAYS = Math.max(3, Math.min(60, Number(args.days || 14)))
const BUCKETS = ['progress-photos', 'inbody-scans', 'plate-analysis']

// ─── PRNG determinista ──────────────────────────────────────────────────────
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = mulberry32(20261215)
const rnd = (min, max) => min + rand() * (max - min)
const rint = (min, max) => Math.floor(rnd(min, max + 1))
const pick = (arr) => arr[Math.floor(rand() * arr.length)]
const chance = (p) => rand() < p
const r1 = (n) => Math.round(n * 10) / 10
const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)

// ─── Fechas (America/Mexico_City, UTC-6 sin horario de verano desde 2022) ───
const TZ = 'America/Mexico_City'
const nowParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false,
}).formatToParts(new Date()).map((p) => [p.type, p.value]))
const TODAY = `${nowParts.year}-${nowParts.month}-${nowParts.day}`
const NOW_HOUR = Number(nowParts.hour) % 24
const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const dow = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay() // 0 = domingo
const ts = (iso, h, m = 0) => `${iso}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-06:00`
const DATES = Array.from({ length: DAYS }, (_, i) => addDays(TODAY, i - DAYS + 1))
const isToday = (iso) => iso === TODAY
const happened = (iso, hour) => !isToday(iso) || hour <= NOW_HOUR
const MEAL_HOURS = { desayuno: [8, 10], snack1: [11, 15], comida: [14, 40], snack2: [17, 30], cena: [20, 45] }

// ─── Registro de resultados ─────────────────────────────────────────────────
const results = new Map()
function record(table, res, n) {
  const cur = results.get(table) || { ok: 0, status: 'ok', dropped: new Set(), errors: [] }
  if (res.status === 'ok') cur.ok += n ?? (res.data?.length || 0)
  else if (res.status === 'unavailable') cur.status = cur.status === 'error' ? 'error' : 'unavailable'
  else { cur.status = 'error'; cur.errors.push(`${res.error?.code ?? ''} ${res.error?.message ?? ''}`.trim()) }
  for (const d of res.dropped || []) cur.dropped.add(d)
  results.set(table, cur)
  return res
}
// Ojo: en inserts por lote supabase-js manda NULL para las llaves que falten en
// alguna fila (defaultToNull). Toda fila de un lote debe traer las columnas
// NOT NULL / con DEFAULT relevante (p.ej. ids explícitos si una fila lo trae).
async function write(table, rows, opts = {}) {
  if (!rows.length) return { status: 'ok', data: [] }
  const out = []
  for (let i = 0; i < rows.length; i += 500) {
    const res = await safeWrite(sb, table, rows.slice(i, i + 500), opts)
    if (res.status !== 'ok') return record(table, res)
    out.push(...(res.data || []))
    record(table, { ...res, data: [] }, rows.slice(i, i + 500).length)
  }
  return { status: 'ok', data: out }
}
const available = async (table) => {
  const { error } = await sb.from(table).select('*', { head: true, count: 'exact' }).limit(1)
  return !isMissingTable(error)
}

// ─── Reset ──────────────────────────────────────────────────────────────────
async function listSeedUsers() {
  const users = []
  for (let page = 1; page < 50; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) fail(`listUsers: ${error.message}`)
    users.push(...data.users.filter((u) => (u.email || '').toLowerCase().endsWith(`@${SEED_DOMAIN}`)))
    if (data.users.length < 1000) break
  }
  return users
}

async function resetSeed() {
  const users = await listSeedUsers()
  if (!users.length) { console.log('  (no hay usuarios del seed)'); return }
  const ids = users.map((u) => u.id)
  // 1) Archivos en las carpetas de cada usuario
  for (const bucket of BUCKETS) {
    for (const id of ids) {
      const { data: files } = await sb.storage.from(bucket).list(id, { limit: 1000 })
      if (files?.length) await sb.storage.from(bucket).remove(files.map((f) => `${id}/${f.name}`))
    }
  }
  // 2) Atletas primero (sus diet_configs referencian practitioners sin CASCADE), luego profesionales
  const { data: pracs } = await sb.from('practitioners').select('user_id').in('user_id', ids)
  const pracIds = new Set((pracs || []).map((p) => p.user_id))
  const ordered = [...users.filter((u) => !pracIds.has(u.id)), ...users.filter((u) => pracIds.has(u.id))]
  for (const u of ordered) {
    const { error } = await sb.auth.admin.deleteUser(u.id)
    console.log(`  ${error ? '✖' : '✔'} borrado ${u.email}${error ? ` → ${error.message}` : ''}`)
    if (error) fail('No pude borrar un usuario del seed (¿FK sin ON DELETE CASCADE?).')
  }
}

// ─── Usuarios ───────────────────────────────────────────────────────────────
async function createUser(email, name) {
  const { data, error } = await sb.auth.admin.createUser({
    email, password: env.STAGING_SEED_PASSWORD, email_confirm: true,
    user_metadata: { display_name: name, seed: SEED_TAG },
  })
  if (error) fail(`createUser ${email}: ${error.message}`)
  return data.user.id
}

async function upsertProfile(userId, patch) {
  const res = await safeWrite(sb, 'user_profiles', { user_id: userId, ...patch, updated_at: new Date().toISOString() },
    { mode: 'upsert', onConflict: 'user_id' })
  return record('user_profiles', res, 1)
}

// ─── Catálogos ──────────────────────────────────────────────────────────────
let FOOD_ROWS = new Map()
async function loadFoods() {
  const names = Object.values(FOODS).flatMap((f) => f.names)
  const { data } = await sb.from('food_equivalents').select('name,portion,weight_g,verdura,fruta,carb,proteina,grasa,leguminosa').in('name', names)
  FOOD_ROWS = new Map((data || []).map((r) => [r.name, r]))
  const found = Object.values(FOODS).filter((f) => f.names.some((n) => FOOD_ROWS.has(n))).length
  console.log(`  alimentos SMAE encontrados en catálogo: ${found}/${Object.keys(FOODS).length} (el resto usa respaldo)`)
}
function smaeFood(key) {
  const spec = FOODS[key]
  const row = spec.names.map((n) => FOOD_ROWS.get(n)).find(Boolean)
  if (row) return { name: row.name, portion: row.portion, weight_g: row.weight_g, groups: Object.fromEntries(GROUPS.map((g) => [g, Number(row[g] || 0)])) }
  return { name: spec.names[0], portion: spec.fb.portion, weight_g: spec.fb.weight_g, groups: Object.fromEntries(GROUPS.map((g) => [g, Number(spec.fb[g] || 0)])) }
}

const routineCache = new Map()
async function loadRoutine(templateKey) {
  if (routineCache.has(templateKey)) return routineCache.get(templateKey)
  const [{ data: bp }, { data: rows }] = await Promise.all([
    sb.from('routine_blueprints').select('template_key,schedule').eq('template_key', templateKey).maybeSingle(),
    sb.from('routine_blueprint_exercises')
      .select('day_key,order_index,exercise_db_id,sets,reps,rest_seconds,tip_es,exercise:exercises(id,name,equipment)')
      .eq('template_key', templateKey).order('day_key').order('order_index'),
  ])
  const byDay = {}
  for (const r of rows || []) (byDay[r.day_key] ||= []).push(r)
  const out = bp ? { schedule: bp.schedule, byDay } : null
  routineCache.set(templateKey, out)
  return out
}

// ─── Imagen PNG mínima (para fotos de progreso) ─────────────────────────────
function makePng(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 3 + 1) + 1 + x * 3
    const shade = Math.round(((x + y) / (w + h)) * 40)
    raw[o] = clamp(r - shade, 0, 255); raw[o + 1] = clamp(g - shade, 0, 255); raw[o + 2] = clamp(b - shade, 0, 255)
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// ─── Profesionales ──────────────────────────────────────────────────────────
async function seedProfessionals() {
  const out = {}
  for (const [key, p] of Object.entries(PROFESSIONALS)) {
    const userId = await createUser(p.email, p.name)
    await upsertProfile(userId, {
      role: 'practitioner', display_name: p.name, tier: 'pro',
      onboarding_completed_at: ts(addDays(TODAY, -60), 9), gym_onboarding_completed_at: ts(addDays(TODAY, -60), 9),
    })
    const res = await write('practitioners', [{
      user_id: userId, display_name: p.name, license_number: p.license_number, specialty: p.specialty,
      clinic_name: p.clinic_name, address: p.address, schedule: WEEK_SCHEDULE, default_duration: 50,
      kind: p.kind, active: true,
    }], { select: true })
    if (res.status !== 'ok' || !res.data[0]) fail(`No pude crear el practitioner ${key}: ${JSON.stringify(results.get('practitioners')?.errors)}`)
    out[key] = { userId, practitionerId: res.data[0].id, ...p }
    console.log(`  ✔ ${p.kind.padEnd(13)} ${p.email}`)
  }
  return out
}

// ─── Atleta ─────────────────────────────────────────────────────────────────
async function seedAthlete(key, a, pros) {
  const userId = await createUser(a.email, a.name)
  const dob = a.dob ?? addDays(TODAY, -Math.round(a.age_years * 365.25) - 40)
  const linkedPro = a.scenario === 'nutrition' ? pros.nutri : a.scenario === 'training' ? pros.coach : null
  const onboardedAt = ts(addDays(DATES[0], -7), 19)

  // Perfil
  await upsertProfile(userId, {
    role: 'user', tier: 'pro', display_name: a.name,
    sex: a.sex, dob, gender: a.gender, birth_date: dob,
    height_cm: a.height_cm, goal_weight_kg: a.goal_weight_kg,
    diet_type: a.diet_type, allergies: a.allergies,
    onboarding_completed_at: onboardedAt, gym_onboarding_completed_at: onboardedAt,
    active_template_key: a.template,
    gym_goal: a.gym.goal, gym_experience: a.gym.experience, gym_days_per_week: a.gym.days,
    gym_session_minutes: a.gym.minutes, gym_equipment: a.gym.equipment, gym_injuries: a.gym.injuries,
    coach_tone: a.coach_tone, coach_style: a.coach_style,
    hydration_target_ml: a.hydration_target_ml,
    activity_level: a.activity_level, units: 'metric', locale: 'es-MX',
    primary_sport: a.primary_sport, secondary_sports: a.secondary_sports, goals_secondary: a.goals_secondary,
    target_date: a.target_in_days ? addDays(TODAY, a.target_in_days) : null,
    goal_type: a.goal_type,
    goal_baseline_weight_kg: a.weight_start,
  })

  // Vínculo con profesional
  if (linkedPro) {
    await write('practitioner_patients', [{
      practitioner_id: linkedPro.practitionerId, patient_id: userId, status: 'active',
      invited_at: ts(addDays(TODAY, -35), 10), accepted_at: ts(addDays(TODAY, -34), 21),
    }])
  }

  // Dieta
  const d = a.diet
  const dietBase = {
    user_id: userId, ...d.equivalents,
    active_meals: d.active_meals ?? { desayuno: true, snack1: true, comida: true, snack2: true, cena: true, snack3: true },
    plan_mode: d.plan_mode ?? null,
    kcal_target: d.kcal ?? null, protein_g_target: d.protein ?? null, carbs_g_target: d.carbs ?? null,
    fat_g_target: d.fat ?? null, fiber_g_target: d.fiber ?? null, target_source: d.target_source ?? null,
  }
  if (d.prescribed) {
    const mealBudgets = {
      desayuno: { verdura: 1, fruta: 1, carb: 2, leguminosa: 0, proteina: 3, grasa: 1 },
      snack1: { verdura: 0, fruta: 1, carb: 1, leguminosa: 0, proteina: 1, grasa: 1 },
      comida: { verdura: 2, fruta: 0, carb: 2, leguminosa: 1, proteina: 3, grasa: 2 },
      snack2: { verdura: 0, fruta: 1, carb: 0, leguminosa: 0, proteina: 1, grasa: 1 },
      cena: { verdura: 2, fruta: 0, carb: 2, leguminosa: 1, proteina: 2, grasa: 1 },
      snack3: { verdura: 0, fruta: 0, carb: 0, leguminosa: 0, proteina: 0, grasa: 0 },
    }
    await write('diet_configs', [
      { ...dietBase, effective_date: addDays(TODAY, -40), version: 1, active: false, prescribed_by: linkedPro.practitionerId,
        plan_mode: 'equivalents', kcal_target: null, protein_g_target: null, carbs_g_target: null, fat_g_target: null, fiber_g_target: null,
        target_source: 'professional', notes: 'Plan inicial (staging).' },
      { ...dietBase, effective_date: addDays(TODAY, -10), version: 2, active: true, prescribed_by: linkedPro.practitionerId,
        meal_budgets: mealBudgets, notes: 'Ajuste tras consulta: subir proteína, sin snack nocturno (staging).',
        calc_meta: { formula: 'professional', version: 1, inputs: { weight_kg: a.weight_start }, assumptions: ['prescrito por profesional'], computed_at: ts(addDays(TODAY, -10), 12) } },
    ])
  } else {
    await write('diet_configs', [{
      ...dietBase, effective_date: addDays(DATES[0], -7), version: 1, active: true, prescribed_by: null,
      calc_meta: d.kcal ? {
        formula: 'mifflin_st_jeor', version: 1,
        inputs: { sex: a.sex, weight_kg: a.weight_start, height_cm: a.height_cm, activity_level: a.activity_level, goal: a.goal_type },
        assumptions: ['déficit moderado 15%', 'proteína 1.8 g/kg'], computed_at: onboardedAt,
      } : null,
    }])
  }

  // Peso
  const weights = []
  DATES.forEach((date, i) => {
    if (i % 3 !== 0 && i !== DATES.length - 1) return
    if (isToday(date) && NOW_HOUR < 7) return
    const t = i / Math.max(1, DATES.length - 1)
    const row = { user_id: userId, date, weight_kg: r1(a.weight_start + (a.weight_end - a.weight_start) * t + rnd(-0.25, 0.25)), notes: null }
    if (a.scenario === 'nutrition' && (i === 0 || i === DATES.length - 1)) {
      const bf = i === 0 ? 27.4 : 26.6
      Object.assign(row, { body_fat_percentage: bf, body_fat_mass_kg: r1(row.weight_kg * bf / 100), muscle_mass_kg: i === 0 ? 37.9 : 38.2, notes: 'InBody en consulta (staging)' })
    }
    weights.push(row)
  })
  await write('weight_logs', weights)

  // Hábitos
  const habitRes = await write('habits', a.habits.map((h) => ({ user_id: userId, ...h, active: true, created_at: onboardedAt })), { select: true })
  const habitLogs = []
  for (const h of habitRes.data || []) {
    for (const date of DATES) {
      if (isToday(date) && NOW_HOUR < 12) continue
      const tv = Number(h.target_value || 0)
      if (h.type === 'quantity') {
        const factor = rnd(0.55, 1.2) * (chance(a.adherence) ? 1 : 0.6)
        let value = tv * factor
        value = h.unit === 'pasos' ? Math.round(value / 50) * 50 : h.unit === 'litros' ? Math.round(value * 4) / 4 : Math.round(value)
        habitLogs.push({ habit_id: h.id, user_id: userId, date, value, completed: value >= tv, created_at: ts(date, 21) })
      } else if (h.type === 'daily_check') {
        if (chance(0.9)) habitLogs.push({ habit_id: h.id, user_id: userId, date, completed: chance(a.adherence), created_at: ts(date, 21) })
      } else if (chance(tv / 7 + 0.05)) {
        habitLogs.push({ habit_id: h.id, user_id: userId, date, completed: true, created_at: ts(date, 22) })
      }
    }
  }
  await write('habit_logs', habitLogs)

  // Comidas: food_entries (macros) + food_logs (equivalentes, lo único que lee la app publicada)
  const entriesAvailable = await available('food_entries')
  const entries = []
  const logs = []
  const meals = a.diet.active_meals ? Object.keys(MEAL_HOURS).filter((m) => a.diet.active_meals[m]) : Object.keys(MEAL_HOURS)
  DATES.forEach((date, dayIdx) => {
    for (const meal of meals) {
      const [hh, mm] = MEAL_HOURS[meal]
      if (!happened(date, hh)) continue
      if (!chance(meal.startsWith('snack') ? a.adherence - 0.15 : a.adherence + 0.08)) continue
      const tpl = pick(MEAL_TEMPLATES[meal])
      // Registros viejos (sin entry_id) en los primeros días del atleta vinculado:
      // prueban la regla de agregación (macros SMAE solo para filas sin entry_id).
      const legacy = !entriesAvailable || (a.scenario === 'nutrition' && dayIdx < 3)
      tpl.forEach(([foodKey, baseServings], k) => {
        const servings = baseServings * (chance(0.2) ? pick([0.5, 1.5]) : 1)
        const createdAt = ts(date, hh, mm + k)
        const lab = LABELLED_FOODS[foodKey]
        let name, eq, entry
        if (lab) {
          name = lab.name
          eq = Object.fromEntries(Object.entries(lab.eq).map(([g, v]) => [g, v * servings]))
          entry = {
            name, grams: lab.grams ? r1(lab.grams * servings) : null, servings, serving_label: lab.serving_label,
            kcal: r1(lab.kcal * servings), protein_g: r1(lab.protein_g * servings), carbs_g: r1(lab.carbs_g * servings),
            fat_g: r1(lab.fat_g * servings), fiber_g: lab.fiber_g == null ? null : r1(lab.fiber_g * servings),
            source: lab.source, external_id: lab.external_id, estimation_method: lab.estimation_method,
          }
        } else {
          const f = smaeFood(foodKey)
          name = f.name
          eq = Object.fromEntries(GROUPS.filter((g) => f.groups[g]).map((g) => [g, f.groups[g] * servings]))
          const m = GROUPS.reduce((acc, g) => {
            const q = eq[g] || 0
            acc.kcal += SMAE_MACROS[g].kcal * q; acc.p += SMAE_MACROS[g].p * q; acc.c += SMAE_MACROS[g].c * q; acc.f += SMAE_MACROS[g].f * q
            return acc
          }, { kcal: 0, p: 0, c: 0, f: 0 })
          entry = {
            name, grams: f.weight_g ? r1(f.weight_g * servings) : null, servings, serving_label: f.portion,
            kcal: r1(m.kcal), protein_g: r1(m.p), carbs_g: r1(m.c), fat_g: r1(m.f), fiber_g: null,
            source: 'smae', external_id: null, estimation_method: 'smae_average',
          }
        }
        const entryId = legacy ? null : crypto.randomUUID()
        if (entryId) entries.push({ id: entryId, user_id: userId, date, meal, ...entry, created_at: createdAt })
        for (const [group_type, quantity] of Object.entries(eq)) {
          if (!quantity) continue
          logs.push({ user_id: userId, date, meal, group_type, quantity: r1(quantity), food_name: name, entry_id: entryId, created_at: createdAt })
        }
      })
    }
  })
  if (entriesAvailable) {
    const er = await write('food_entries', entries)
    if (er.status !== 'ok') logs.forEach((l) => { l.entry_id = null })
  } else {
    record('food_entries', { status: 'unavailable' })
    logs.forEach((l) => { delete l.entry_id })
  }
  await write('food_logs', logs)

  // Gym
  await seedGym(userId, a, linkedPro)

  // Cardio
  const cardio = []
  DATES.forEach((date, i) => {
    const wd = dow(date)
    const add = (row) => cardio.push({ user_id: userId, date, status: 'done', created_at: ts(date, 7), ...row })
    if (!happened(date, 8)) return
    if (a.cardio === 'run') {
      if (wd === 2) add({ kind: 'run', session_type: 'easy', distance_km: r1(rnd(5.5, 6.5)), duration_s: rint(33, 38) * 60, rpe: rint(3, 5) })
      if (wd === 4) add({ kind: 'run', session_type: 'intervals', distance_km: r1(rnd(6, 7)), duration_s: rint(38, 44) * 60, rpe: rint(7, 8), intervals: { modality: 'run', work_s: 90, rest_s: 90, rounds: 6 } })
      if (wd === 6) add(chance(0.85)
        ? { kind: 'run', session_type: 'long', distance_km: r1(rnd(10, 13)), duration_s: rint(60, 80) * 60, rpe: rint(5, 7) }
        : { kind: 'run', session_type: 'long', status: 'skipped', notes: 'Molestia en el tobillo, se pospone (staging).' })
    } else if (a.cardio === 'hiit') {
      if (wd === 2 || wd === 4) add({ kind: 'hiit', session_type: 'emom', duration_s: 20 * 60, rpe: rint(7, 9), intervals: { modality: 'emom', work_s: 40, rest_s: 20, rounds: 20 } })
      if (wd === 6) add({ kind: 'bike', session_type: null, distance_km: r1(rnd(12, 16)), duration_s: rint(30, 40) * 60, rpe: rint(4, 6) })
    } else if (a.cardio === 'bike') {
      if (wd === 0 || wd === 3) add({ kind: 'bike', session_type: null, distance_km: r1(rnd(15, 25)), duration_s: rint(40, 60) * 60, rpe: rint(5, 7) })
    } else if (a.cardio === 'swim') {
      if (wd === 2 || wd === 4) add({ kind: 'swim', session_type: null, distance_km: r1(rnd(1.2, 1.8)), duration_s: rint(40, 50) * 60, rpe: rint(5, 7), notes: 'Entrenamiento del equipo escolar (staging).' })
    }
  })
  // Una sesión planeada para mañana (estado "planned")
  cardio.push({ user_id: userId, date: addDays(TODAY, 1), status: 'planned', kind: a.cardio === 'swim' ? 'swim' : a.cardio === 'hiit' ? 'hiit' : a.cardio, session_type: a.cardio === 'run' ? 'tempo' : null, created_at: ts(TODAY, 6) })
  await write('cardio_sessions', cardio)

  // Check-ins diarios
  const checkins = []
  DATES.forEach((date) => {
    if (!happened(date, 8) || !chance(a.adherence + 0.05)) return
    const sleep = r1(clamp(rnd(5.6, 8.4) + (a.scenario === 'minor' ? 0.8 : 0), 4, 10))
    const q = clamp(Math.round((sleep - 4) / 1.2 + rnd(-0.6, 0.6)), 1, 5)
    checkins.push({
      user_id: userId, date, sleep_hours: sleep, sleep_quality: q,
      energy: clamp(q + rint(-1, 1), 1, 5), stress: rint(1, a.scenario === 'nutrition' ? 5 : 4),
      fatigue: rint(1, 4), soreness: rint(1, 4), recovery: clamp(q + rint(-1, 0), 1, 5), mood: rint(2, 5),
      notes: chance(0.2) ? pick(CHECKIN_NOTES) : null, created_at: ts(date, 7, 30), updated_at: ts(date, 7, 30),
    })
  })
  await write('daily_checkins', checkins)

  // Hidratación
  const hydration = []
  const target = a.hydration_target_ml ?? 2000
  DATES.forEach((date) => {
    let total = 0
    const goal = target * rnd(0.6, 1.1)
    let hour = 7
    while (total < goal && hour < 22) {
      hour += rint(1, 3)
      if (!happened(date, hour)) break
      const ml = pick([250, 330, 500, 500, 600, 750])
      hydration.push({ user_id: userId, date, ml, logged_at: ts(date, Math.min(hour, 23), rint(0, 59)), source: 'manual' })
      total += ml
    }
  })
  await write('hydration_logs', hydration)

  // Suplementos
  if (a.supplements.length) {
    const supRows = a.supplements.map((s) => ({
      user_id: userId, name: s.name, dose: s.dose, unit: s.unit, schedule_time: s.schedule_time, frequency: s.frequency,
      days_of_week: s.days_of_week ?? null, source: s.source,
      prescribed_by: s.source === 'professional' ? linkedPro?.practitionerId ?? null : null,
      notes: s.source === 'professional' ? 'Indicado en consulta (staging).' : null, active: true, created_at: onboardedAt,
    }))
    const supRes = await write('supplements', supRows, { select: true })
    const supLogs = []
    for (const s of supRes.data || []) {
      const hour = s.schedule_time ? Number(String(s.schedule_time).slice(0, 2)) : 12
      for (const date of DATES) {
        if (!happened(date, hour)) continue
        const due = s.frequency === 'daily' || (s.frequency === 'training_days' && (s.days_of_week || []).includes(dow(date)))
        if (s.frequency === 'as_needed') {
          if (chance(0.3)) supLogs.push({ supplement_id: s.id, user_id: userId, date, taken: true, taken_at: ts(date, 7, 15) })
        } else if (due) {
          supLogs.push({ supplement_id: s.id, user_id: userId, date, taken: chance(a.adherence), taken_at: ts(date, hour, rint(0, 40)) })
        }
      }
    }
    await write('supplement_logs', supLogs)
  }

  // Journal privado (UNIQUE user_id+date) + preguntas usadas
  const journal = []
  const used = []
  let qIdx = 0
  DATES.forEach((date, i) => {
    if (i % 2 === 0 || !happened(date, 22)) return
    const kind = ['evening', 'morning', 'free'][journal.length % 3]
    const questions = []
    if (qIdx + 1 < JOURNAL_QUESTIONS.length) {
      for (const idx of [qIdx, qIdx + 1]) {
        questions.push({ index: idx, question: JOURNAL_QUESTIONS[idx], answer: pick(['Dormir bien.', 'Preparar la comida.', 'La sesión de pierna.', 'Mi familia.', 'Caminar al trabajo.']) })
        used.push({ user_id: userId, question_index: idx, date_used: date })
      }
      qIdx += 2
    }
    journal.push({ user_id: userId, date, kind, free_text: pick(JOURNAL_TEXTS[kind]), questions, skips_used: 0, created_at: ts(date, 22), updated_at: ts(date, 22) })
  })
  await write('journal_entries', journal)
  await write('journal_used_questions', used)

  // Evaluación inicial
  const assessment = {
    user_id: userId, version: 1, status: 'completed',
    data: {
      personal: { birth_date: dob, sex: a.sex, height_cm: a.height_cm, ...(a.scenario === 'minor' ? { guardian_consent: false } : {}) },
      goals: { primary: a.goal_type, secondary: a.goals_secondary, target_date: a.target_in_days ? addDays(TODAY, a.target_in_days) : null },
      body: { weight_kg: a.weight_start, waist_cm: a.sex === 'M' ? 92 : 74 },
      health: { conditions: [], injuries: a.gym.injuries, medications: [], parq: { chest_pain: false, dizziness: false, heart_condition: false } },
      lifestyle: { sleep_hours_avg: 7, stress_level: a.scenario === 'nutrition' ? 4 : 3, work: a.scenario === 'minor' ? 'estudiante' : 'oficina' },
      nutrition: { diet_type: a.diet_type, allergies: a.allergies, meals_per_day: a.diet.active_meals ? 5 : 4 },
      training: { experience: a.gym.experience, days_per_week: a.gym.days, minutes: a.gym.minutes, equipment: a.gym.equipment, sports: [a.primary_sport, ...a.secondary_sports] },
    },
    completed_sections: ['personal', 'goals', 'body', 'health', 'lifestyle', 'nutrition', 'training'],
    safety_flags: a.safety_flags ?? [],
    created_at: onboardedAt, updated_at: onboardedAt, completed_at: onboardedAt,
  }
  await write('athlete_assessments', [assessment])

  // Preferencias de notificación (tabla de deriva)
  await write('notification_prefs', [{
    user_id: userId, daily_reminder_enabled: true, daily_reminder_time: '20:30', streak_alert_enabled: false,
    streak_alert_time: '21:45', gym_reminder_enabled: a.scenario === 'training', gym_reminder_time: '07:30',
  }], { mode: 'upsert', onConflict: 'user_id' })

  // Extras por escenario
  if (a.scenario === 'independent') {
    await write('training_plan_versions', [{
      // blueprint_key (047 de Frente A; el contrato original decía blueprint_id uuid, que no
      // puede referenciar routine_blueprints). La plantilla también va en inputs.template_key.
      user_id: userId, version: 1, source: 'template_engine', blueprint_key: a.template,
      inputs: { template_key: a.template, goal: a.gym.goal, days_per_week: a.gym.days, equipment: a.gym.equipment, experience: a.gym.experience },
      rationale: { summary: 'Full body 3 días: frecuencia 3x por grupo con volumen moderado para recomposición.' }, active: true, created_at: onboardedAt,
    }])
    const conv = crypto.randomUUID()
    const cr = await write('coach_conversations', [{ id: conv, user_id: userId, title: 'Dudas sobre proteína', created_at: ts(addDays(TODAY, -2), 21), updated_at: ts(addDays(TODAY, -2), 21, 5) }])
    if (cr.status === 'ok') {
      await write('coach_messages', [
        { conversation_id: conv, user_id: userId, role: 'user', content: '¿Cuánta proteína debería comer al día?', created_at: ts(addDays(TODAY, -2), 21) },
        { conversation_id: conv, user_id: userId, role: 'assistant', content: 'Con tu objetivo y peso, un rango de 1.6–2.2 g/kg al día es razonable; tu meta actual es 125 g. Esto es orientativo y no sustituye la valoración de un profesional de la salud. (staging)', created_at: ts(addDays(TODAY, -2), 21, 1) },
      ])
    }
    // Fotos de progreso (archivo real en Storage, carpeta del usuario)
    const photos = []
    for (const [type, color] of [['front', [214, 196, 180]], ['side', [196, 206, 214]]]) {
      const path = `${userId}/${DATES[0]}_${type}_seed.png`
      const { error } = await sb.storage.from('progress-photos').upload(path, makePng(64, 96, color), { contentType: 'image/png', upsert: true })
      if (error) { record('storage:progress-photos', { status: 'error', error }); continue }
      record('storage:progress-photos', { status: 'ok' }, 1)
      photos.push({ user_id: userId, date: DATES[0], photo_type: type, photo_url: path })
    }
    await write('progress_photos', photos)
  }

  console.log(`  ✔ ${a.scenario.padEnd(13)} ${a.email}`)
  return { userId, ...a, dob }
}

// ─── Gym (sesiones reales a partir de la rutina) ────────────────────────────
const LEGACY_TYPES = ['upper_a', 'lower_a', 'upper_b', 'lower_b']
function baseLoad(exId, equipment, sex) {
  const e = String(equipment || '').toLowerCase()
  const h = hash(exId)
  let lo, hi
  if (e.includes('barbell') || e.includes('smith')) [lo, hi] = [65, 135]
  else if (e.includes('dumbbell')) [lo, hi] = [15, 40]
  else if (e.includes('cable')) [lo, hi] = [30, 80]
  else if (e.includes('machine') || e.includes('lever') || e.includes('sled')) [lo, hi] = [50, 140]
  else if (e.includes('kettlebell')) [lo, hi] = [20, 35]
  else return null // peso corporal / banda
  const v = lo + (h % (hi - lo + 1))
  return Math.round((sex === 'F' ? v * 0.65 : v) / 5) * 5
}
function parseReps(reps) {
  const s = String(reps || '').trim()
  const m = s.match(/^(\d+)\s*[-–]\s*(\d+)/)
  if (m) return rint(Number(m[1]), Number(m[2]))
  if (/^\d+$/.test(s)) return Number(s)
  if (/amrap/i.test(s)) return rint(10, 15)
  return null // "30s", etc.
}

async function seedGym(userId, a, linkedPro) {
  const routine = await loadRoutine(a.template)
  if (!routine || !Object.keys(routine.byDay).length) {
    record('gym_sessions', { status: 'error', error: { message: `sin rutina "${a.template}" en catálogo (¿corriste 03-copy-catalogs?)` } })
    return
  }
  // Rutina prescrita por el entrenador (patient_routines tiene prioridad en la app)
  if (a.scenario === 'training' && linkedPro) {
    const routineId = crypto.randomUUID()
    const pr = await write('patient_routines', [{
      id: routineId, user_id: userId, prescribed_by: linkedPro.practitionerId, name: 'Bloque fuerza + running (staging)',
      schedule: routine.schedule, notes: 'Semanas 1–4. Mantener RIR 2 en básicos. Running martes/jueves/sábado.',
      version: 1, active: true, created_at: ts(addDays(TODAY, -20), 10), updated_at: ts(addDays(TODAY, -20), 10),
    }])
    if (pr.status === 'ok') {
      const ex = Object.entries(routine.byDay).flatMap(([day_key, rows]) => rows.map((r) => ({
        routine_id: routineId, day_key, order_index: r.order_index, exercise_db_id: r.exercise_db_id,
        sets: r.sets, reps: r.reps, rest_seconds: r.rest_seconds ?? 90,
        tip_es: r.order_index === 0 ? 'Calienta con 2 series ligeras antes de las efectivas.' : r.tip_es ?? null,
      })))
      await write('patient_routine_exercises', ex)
    }
  }

  const sessions = []
  const sets = []
  const lastWeight = new Map()
  const countByDay = {}
  for (const date of DATES) {
    const dayKey = routine.schedule?.[String(dow(date))]
    if (!dayKey || dayKey === 'rest' || !routine.byDay[dayKey]) continue
    if (!happened(date, 19) || !chance(a.adherence)) continue
    const n = (countByDay[dayKey] = (countByDay[dayKey] || 0) + 1)
    const id = crypto.randomUUID()
    sessions.push({
      id, user_id: userId, date, routine_type: dayKey,
      cardio_minutes: chance(0.3) ? rint(10, 15) : null, cardio_speed: null,
      notes: chance(0.15) ? 'Me sentí fuerte hoy (staging).' : null, created_at: ts(date, 19),
    })
    for (const r of routine.byDay[dayKey]) {
      const base = baseLoad(r.exercise_db_id, r.exercise?.equipment, a.sex)
      const lbs = base == null ? null : base + Math.floor((n - 1) / 2) * 5
      for (let s = 1; s <= r.sets; s++) {
        const reps = parseReps(r.reps)
        const rir = rint(1, 3)
        sets.push({
          session_id: id, exercise_id: r.exercise_db_id, set_number: s, lbs, reps,
          feeling: s === r.sets ? pick(['perfecto', 'dificil', 'perfecto', 'ligero']) : null,
          rpe: 10 - rir, rir, unit: 'lb', created_at: ts(date, 19, s),
        })
      }
      if (lbs != null) lastWeight.set(r.exercise_db_id, lbs)
    }
  }
  let res = await write('gym_sessions', sessions)
  if (res.status === 'error' && /check/i.test(results.get('gym_sessions')?.errors.join(' ') || '')) {
    // CHECK legacy (sin 047): solo acepta upper/lower → se reetiqueta para no perder el seed.
    const g = results.get('gym_sessions'); g.status = 'ok'; g.errors = []; g.dropped.add('routine_type→legacy (CHECK viejo)')
    sessions.forEach((s, i) => { s.routine_type = LEGACY_TYPES[i % 4] })
    res = await write('gym_sessions', sessions)
  }
  if (res.status === 'ok') await write('session_sets', sets)
  await write('user_exercise_weights', [...lastWeight.entries()].map(([exercise_id, weight_lbs]) => ({ user_id: userId, exercise_id, weight_lbs })),
    { mode: 'upsert', onConflict: 'user_id,exercise_id' })
}

// ─── Agenda, notas y biblioteca de los profesionales ────────────────────────
async function seedClinic(pros, athletes) {
  const bruno = athletes.bruno
  const carla = athletes.carla
  const pastId = crypto.randomUUID()
  await write('appointments', [
    { id: pastId, practitioner_id: pros.nutri.practitionerId, patient_id: bruno.userId, patient_name: bruno.name, patient_email: bruno.email,
      starts_at: ts(addDays(TODAY, -10), 10), duration_minutes: 50, status: 'scheduled', notes: 'Seguimiento mensual (staging)' },
    { id: crypto.randomUUID(), practitioner_id: pros.nutri.practitionerId, patient_id: bruno.userId, patient_name: bruno.name, patient_email: bruno.email,
      starts_at: ts(addDays(TODAY, 3), 11), duration_minutes: 50, status: 'scheduled', notes: 'Revisión de composición corporal (staging)' },
    { id: crypto.randomUUID(), practitioner_id: pros.coach.practitionerId, patient_id: carla.userId, patient_name: carla.name, patient_email: carla.email,
      starts_at: ts(addDays(TODAY, 2), 18), duration_minutes: 50, status: 'scheduled', notes: 'Test de 5 km (staging)' },
  ])
  await write('consultation_notes', [{
    practitioner_id: pros.nutri.practitionerId, patient_id: bruno.userId, appointment_id: pastId, note_date: addDays(TODAY, -10),
    body: 'Buena adherencia entre semana; fines de semana con exceso de carbohidrato. Se sube proteína a 10 eq y se elimina snack nocturno. Omega 3 y vitamina D. (staging)',
    tags: ['ajuste_plan', 'suplementos'],
  }])
  await write('library_templates', [
    { practitioner_id: pros.nutri.practitionerId, kind: 'plan', title: 'Recomposición 2300 kcal (staging)', body: 'Plan base para hombres activos.',
      plan_equivs: { verdura: 5, fruta: 3, carb: 7, leguminosa: 2, proteina: 10, grasa: 6 } },
    { practitioner_id: pros.nutri.practitionerId, kind: 'mensaje', title: 'Recordatorio de hidratación', body: 'Recuerda tu meta de agua de hoy 💧 (staging)' },
    { practitioner_id: pros.coach.practitionerId, kind: 'mensaje', title: 'Previo a test', body: 'Mañana test: cena ligera y a dormir temprano. (staging)' },
  ])
}

// ─── Main ───────────────────────────────────────────────────────────────────
console.log(`Seed sintético → staging ${shortRef(stagingRef)} · hoy ${TODAY} (${TZ}) · ${DAYS} días`)

const existing = await listSeedUsers()
if (args.reset || args['reset-only']) {
  console.log('→ Reset de usuarios del seed')
  await resetSeed()
  if (args['reset-only']) { console.log('✔ Reset completo.'); process.exit(0) }
} else if (existing.length) {
  fail(`Ya hay ${existing.length} usuario(s) @${SEED_DOMAIN}. Usa --reset para recrearlos.`)
}

console.log('→ Catálogos disponibles')
await loadFoods()

console.log('→ Profesionales')
const pros = await seedProfessionals()

console.log('→ Atletas')
const athletes = {}
for (const [key, a] of Object.entries(ATHLETES)) athletes[key] = await seedAthlete(key, a, pros)

console.log('→ Agenda / notas / biblioteca')
await seedClinic(pros, athletes)

// Resumen
console.log('\nResumen por tabla:')
let hardErrors = 0
for (const [table, r] of [...results.entries()].sort()) {
  const tag = r.status === 'ok' ? '✔' : r.status === 'unavailable' ? '○' : '✖'
  if (r.status === 'error') hardErrors++
  console.log(`  ${tag} ${table.padEnd(28)} ${String(r.ok).padStart(5)} filas` +
    (r.status === 'unavailable' ? '  (tabla no existe aquí: omitida)' : '') +
    (r.dropped.size ? `  columnas omitidas: ${[...r.dropped].join(', ')}` : '') +
    (r.errors.length ? `  → ${[...new Set(r.errors)].join(' | ')}` : ''))
}
console.log('\nCuentas (contraseña = STAGING_SEED_PASSWORD):')
for (const p of Object.values(pros)) console.log(`  · ${p.email.padEnd(42)} profesional (${p.kind}) → portal web /login`)
for (const a of Object.values(athletes)) console.log(`  · ${a.email.padEnd(42)} atleta (${a.scenario}) → app móvil`)
if (hardErrors) fail(`${hardErrors} tabla(s) con errores (ver arriba).`)
console.log('\n✔ Seed listo.')
