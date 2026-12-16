// scripts/staging/lib/clients.mjs
//
// Clientes y utilidades compartidas:
//   - stagingAdmin(env): cliente con service role de STAGING (único que escribe).
//   - prodReader(env):   objeto de SOLO LECTURA sobre producción (no expone el
//                        cliente; solo readAll/count de tablas de catálogo).
//   - safeInsert/safeUpsert: tolerantes a tablas/columnas que aún no existen
//                        (mismo criterio que el contrato DATABASE_CHANGES §5).
//   - runSupabaseCli:   ejecuta la CLI de Supabase sin imprimir secretos.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { redact, REPO_ROOT } from './env.mjs'

const NO_SESSION = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }

export function stagingAdmin(env) {
  return createClient(env.STAGING_SUPABASE_URL, env.STAGING_SERVICE_ROLE_KEY, NO_SESSION)
}

export function stagingAnon(env) {
  return createClient(env.STAGING_SUPABASE_URL, env.STAGING_ANON_KEY, NO_SESSION)
}

// Tablas de catálogo: sin datos personales. Es la ÚNICA lista que se lee de prod.
export const CATALOG_TABLES = {
  exercises: { pk: 'id' },
  food_equivalents: { pk: 'id' },
  routine_blueprints: { pk: 'template_key' },
  routine_blueprint_exercises: { pk: 'id' },
  daily_quotes: { pk: 'date' },
}

export function prodReader(env) {
  const client = createClient(env.PROD_SUPABASE_URL, env.PROD_SERVICE_ROLE_KEY, NO_SESSION)
  const guard = (table) => {
    if (!CATALOG_TABLES[table]) throw new Error(`Lectura de prod no permitida para "${table}" (solo catálogos).`)
  }
  return Object.freeze({
    async count(table) {
      guard(table)
      const { count, error } = await client.from(table).select('*', { count: 'exact', head: true })
      if (error) throw new Error(`${table}: ${error.code} ${error.message}`)
      return count ?? 0
    },
    async readAll(table, pageSize = 1000) {
      guard(table)
      const pk = CATALOG_TABLES[table].pk
      const rows = []
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await client.from(table).select('*').order(pk).range(from, from + pageSize - 1)
        if (error) throw new Error(`${table}: ${error.code} ${error.message}`)
        rows.push(...data)
        if (data.length < pageSize) break
      }
      return rows
    },
  })
}

/** Columnas por tabla según el esquema expuesto por PostgREST (OpenAPI). */
export async function fetchSchemaColumns(env) {
  const res = await fetch(`${env.STAGING_SUPABASE_URL.replace(/\/$/, '')}/rest/v1/`, {
    headers: { apikey: env.STAGING_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.STAGING_SERVICE_ROLE_KEY}` },
  })
  if (!res.ok) throw new Error(`No pude leer el esquema de staging (HTTP ${res.status}).`)
  const spec = await res.json()
  const out = {}
  for (const [name, def] of Object.entries(spec.definitions || {})) out[name] = Object.keys(def.properties || {})
  return out
}

const MISSING_TABLE = new Set(['PGRST205', '42P01'])
const MISSING_COLUMN = new Set(['PGRST204', '42703'])

export function isMissingTable(error) {
  return !!error && MISSING_TABLE.has(error.code)
}

/**
 * Escritura tolerante. Si la tabla no existe → { status: 'unavailable' }.
 * Si una columna no existe → la quita de todas las filas y reintenta
 * (reporta qué columnas se descartaron). Cualquier otro error → { status: 'error' }.
 */
export async function safeWrite(sb, table, rows, { mode = 'insert', onConflict, select = false } = {}) {
  let payload = Array.isArray(rows) ? rows.map((r) => ({ ...r })) : [{ ...rows }]
  if (payload.length === 0) return { status: 'ok', data: [], dropped: [] }
  const dropped = []
  for (let attempt = 0; attempt < 25; attempt++) {
    let q = mode === 'upsert'
      ? sb.from(table).upsert(payload, onConflict ? { onConflict } : undefined)
      : sb.from(table).insert(payload)
    if (select) q = q.select()
    const { data, error } = await q
    if (!error) return { status: 'ok', data: data ?? [], dropped }
    if (isMissingTable(error)) return { status: 'unavailable', dropped, error }
    if (MISSING_COLUMN.has(error.code)) {
      const m = String(error.message).match(/'([^']+)' column|column "?([a-z0-9_]+)"? (?:of relation|does not exist)/i)
      const col = m && (m[1] || m[2])
      if (col && payload.some((r) => col in r)) {
        dropped.push(col)
        payload = payload.map(({ [col]: _omit, ...rest }) => rest)
        continue
      }
    }
    return { status: 'error', dropped, error }
  }
  return { status: 'error', dropped, error: { message: 'demasiados reintentos' } }
}

export async function safeUpdate(sb, table, patch, match) {
  let body = { ...patch }
  const dropped = []
  for (let attempt = 0; attempt < 25; attempt++) {
    let q = sb.from(table).update(body)
    for (const [k, v] of Object.entries(match)) q = q.eq(k, v)
    const { error } = await q
    if (!error) return { status: 'ok', dropped }
    if (isMissingTable(error)) return { status: 'unavailable', dropped, error }
    if (MISSING_COLUMN.has(error.code)) {
      const m = String(error.message).match(/'([^']+)' column|column "?([a-z0-9_]+)"? (?:of relation|does not exist)/i)
      const col = m && (m[1] || m[2])
      if (col && col in body) {
        dropped.push(col)
        delete body[col]
        if (Object.keys(body).length === 0) return { status: 'ok', dropped }
        continue
      }
    }
    return { status: 'error', dropped, error }
  }
  return { status: 'error', dropped, error: { message: 'demasiados reintentos' } }
}

/**
 * Resuelve cómo invocar la CLI de Supabase SIN shell (en Windows, cmd.exe
 * expandiría los `%XX` de un password percent-encoded).
 *   1. SUPABASE_BIN (ruta a un ejecutable o a supabase.js)
 *   2. Instalación global de npm: %APPDATA%/npm/node_modules/supabase/dist/supabase.js
 *   3. `supabase` en el PATH (macOS/Linux)
 */
function resolveSupabaseCli() {
  const custom = process.env.SUPABASE_BIN
  if (custom) return custom.endsWith('.js') ? [process.execPath, [custom]] : [custom, []]
  const candidates = []
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'supabase', 'dist', 'supabase.js'))
  candidates.push(path.join(REPO_ROOT, 'node_modules', 'supabase', 'dist', 'supabase.js'))
  for (const c of candidates) if (fs.existsSync(c)) return [process.execPath, [c]]
  return ['supabase', []]
}

/** Ejecuta `supabase <args>`; devuelve { code, stdout, stderr } ya redactados. */
export function runSupabaseCli(args, env, { input, cwd, extraEnv = {} } = {}) {
  const [cmd, pre] = resolveSupabaseCli()
  const r = spawnSync(cmd, [...pre, ...args], {
    encoding: 'utf8',
    input,
    cwd,
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1', ...extraEnv },
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.error) return { code: 127, stdout: '', stderr: String(r.error.message) }
  return { code: r.status ?? 1, stdout: redact(r.stdout, env), stderr: redact(r.stderr, env) }
}

/**
 * Entorno extra para la CLI según el destino. Un Postgres LOCAL (supabase start)
 * no habla TLS y la CLI exige TLS con --db-url: PGSSLMODE=disable solo en local.
 * Contra Supabase en la nube NUNCA se desactiva TLS.
 */
export function cliEnvFor(dbRef) {
  return dbRef === 'local' ? { PGSSLMODE: 'disable' } : {}
}

/** Comprueba que la CLI de Supabase existe (sin instalar nada). Devuelve la versión o null. */
export function checkSupabaseCli(env) {
  const r = runSupabaseCli(['--version'], env)
  if (r.code !== 0) return null
  const m = (r.stdout + r.stderr).match(/\d+\.\d+\.\d+/)
  return m ? m[0] : 'desconocida'
}

export function summarize(label, res, extra = '') {
  const tag = res.status === 'ok' ? '✔' : res.status === 'unavailable' ? '○' : '✖'
  const dropped = res.dropped?.length ? ` (columnas ausentes omitidas: ${res.dropped.join(', ')})` : ''
  const err = res.status === 'error' ? ` → ${res.error?.code ?? ''} ${res.error?.message ?? ''}` : ''
  const unav = res.status === 'unavailable' ? ' (tabla no existe en este entorno — se omite)' : ''
  console.log(`  ${tag} ${label}${extra}${dropped}${unav}${err}`)
}

/** Filas de la salida `-o json` de `supabase db query`. */
export function parseJsonRows(stdout) {
  const s = String(stdout)
  const start = s.search(/[[{]/)
  if (start < 0) return []
  const parsed = JSON.parse(s.slice(start))
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? parsed.data ?? [])
}
