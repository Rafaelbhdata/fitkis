#!/usr/bin/env node
// scripts/staging/02-storage.mjs
//
// Crea/asegura los buckets privados (progress-photos, inbody-scans,
// plate-analysis) y sus policies en STAGING. Idempotente.
//
// Herramienta: `supabase db query --db-url -f` (CLI ≥ 2.x, sin psql) para el
// SQL, y la Storage API con service role para verificar.
//
// Uso: node scripts/staging/02-storage.mjs
// Variables: STAGING_DB_URL, STAGING_SUPABASE_URL, STAGING_SERVICE_ROLE_KEY

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv, requireVars, assertStagingTarget, refFromDbUrl, fail, shortRef } from './lib/env.mjs'
import { stagingAdmin, runSupabaseCli, checkSupabaseCli, cliEnvFor, parseJsonRows } from './lib/clients.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const env = loadEnv()
requireVars(env, ['STAGING_DB_URL', 'STAGING_SUPABASE_URL', 'STAGING_SERVICE_ROLE_KEY'])
const { stagingRef } = assertStagingTarget(env, { needDb: true, needApi: true })
if (!checkSupabaseCli(env)) fail('No encontré la CLI de Supabase (define SUPABASE_BIN).')
const cliOpts = { extraEnv: cliEnvFor(refFromDbUrl(env.STAGING_DB_URL)) }

console.log(`Storage en staging ${shortRef(stagingRef)}`)
const sqlFile = path.join(here, 'sql', 'storage.sql')
const r = runSupabaseCli(['db', 'query', '--db-url', env.STAGING_DB_URL, '-f', sqlFile], env, cliOpts)
if (r.code !== 0) fail(`Falló storage.sql:\n${r.stderr || r.stdout}`)
console.log('  ✔ storage.sql aplicado')

// Verificación 1: buckets vía Storage API (service role)
const sb = stagingAdmin(env)
const { data: buckets, error } = await sb.storage.listBuckets()
if (error) fail(`listBuckets: ${error.message}`)
for (const id of ['progress-photos', 'inbody-scans', 'plate-analysis']) {
  const b = buckets.find((x) => x.id === id)
  console.log(`  ${b && !b.public ? '✔' : '✖'} bucket ${id}${b ? (b.public ? ' (¡PÚBLICO!)' : ' (privado)') : ' (no existe)'}`)
}

// Verificación 2: policies sobre storage.objects
const pq = runSupabaseCli([
  'db', 'query', '--db-url', env.STAGING_DB_URL, '-o', 'json',
  "select policyname, cmd from pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname",
], env, cliOpts)
if (pq.code !== 0) fail(`No pude leer pg_policies:\n${pq.stderr}`)
const rows = parseJsonRows(pq.stdout)
console.log(`  policies en storage.objects (${rows.length}):`)
for (const p of rows) console.log(`    - [${p.cmd}] ${p.policyname}`)
const expected = [
  'users read own progress photos', 'users upload own progress photos', 'users delete own progress photos',
  'users read own inbody scans', 'users upload own inbody scans', 'users delete own inbody scans',
  'practitioners read patient inbody scans',
  'users read own plate photos', 'users upload own plate photos', 'users delete own plate photos',
]
const missing = expected.filter((n) => !rows.some((p) => p.policyname === n))
if (missing.length) fail(`Faltan policies: ${missing.join(', ')}`)
console.log('✔ Storage listo.')

