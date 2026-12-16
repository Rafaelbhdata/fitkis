#!/usr/bin/env node
// scripts/staging/01-apply-migrations.mjs
//
// Aplica TODAS las migraciones del repo (supabase/migrations) a la BD de
// STAGING, en el orden en que la CLI de Supabase las aplica (orden léxico del
// nombre de archivo), registrando el historial en supabase_migrations.schema_migrations.
//
// Herramienta: Supabase CLI (`supabase db push --db-url`). No requiere psql ni
// Docker para el push. No instala nada.
//
// Uso:
//   node scripts/staging/01-apply-migrations.mjs --dry-run      # qué se aplicaría
//   node scripts/staging/01-apply-migrations.mjs                # aplica
//   node scripts/staging/01-apply-migrations.mjs --migrations-dir ../wt-web-a/supabase/migrations
//   node scripts/staging/01-apply-migrations.mjs --allow-skipped  # continúa aunque haya archivos que la CLI ignora
//
// Variables: STAGING_DB_URL (obligatoria), STAGING_SUPABASE_URL (opcional, solo para el guard).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadEnv, requireVars, assertStagingTarget, parseArgs, fail, shortRef, refFromDbUrl, REPO_ROOT } from './lib/env.mjs'
import { runSupabaseCli, checkSupabaseCli, cliEnvFor } from './lib/clients.mjs'

const args = parseArgs()
const env = loadEnv()
requireVars(env, ['STAGING_DB_URL'])
const { stagingRef } = assertStagingTarget(env, { needDb: true, needApi: !!env.STAGING_SUPABASE_URL })

const cliOpts = { extraEnv: cliEnvFor(refFromDbUrl(env.STAGING_DB_URL)) }
const cliVersion = checkSupabaseCli(env)
if (!cliVersion) fail('No encontré la CLI de Supabase. Define SUPABASE_BIN o instala la CLI (no la instalo yo).')
console.log(`Supabase CLI ${cliVersion} · destino: staging ${shortRef(stagingRef)}${args['dry-run'] ? ' · DRY-RUN' : ''}`)

const srcDir = path.resolve(REPO_ROOT, args['migrations-dir'] || 'supabase/migrations')
if (!fs.existsSync(srcDir)) fail(`No existe ${srcDir}`)

// Mismo patrón que la CLI: <versión numérica>_<nombre>.sql
const VALID = /^([0-9]+)_(.*)\.sql$/
const all = fs.readdirSync(srcDir).filter((f) => f.endsWith('.sql')).sort()
const valid = all.filter((f) => VALID.test(f))
const skipped = all.filter((f) => !VALID.test(f))

const byVersion = new Map()
for (const f of valid) {
  const v = f.match(VALID)[1]
  byVersion.set(v, [...(byVersion.get(v) || []), f])
}
const dupes = [...byVersion.entries()].filter(([, fs_]) => fs_.length > 1)
if (dupes.length) fail(`Versiones duplicadas (la CLI falla): ${dupes.map(([v, f]) => `${v} → ${f.join(', ')}`).join(' | ')}`)

console.log(`\nMigraciones en ${path.relative(REPO_ROOT, srcDir) || srcDir} (orden de aplicación):`)
valid.forEach((f, i) => console.log(`  ${String(i + 1).padStart(2)}. ${f}`))
if (skipped.length) {
  console.log('\n⚠ La CLI IGNORA estos archivos (sin prefijo numérico):')
  skipped.forEach((f) => console.log(`   - ${f}`))
  if (!args['allow-skipped']) {
    fail('Hay migraciones que la CLI no aplicaría (p.ej. schedule_overrides.sql, de la que depende 012). ' +
      'Renómbralas con prefijo numérico (Frente A) o usa --allow-skipped si sabes que no hacen falta.')
  }
}

// Workdir temporal con SOLO las migraciones válidas y un config mínimo, para
// no depender de que el repo tenga supabase/config.toml ni de un `supabase link`.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fitkis-staging-push-'))
fs.mkdirSync(path.join(work, 'supabase', 'migrations'), { recursive: true })
fs.writeFileSync(path.join(work, 'supabase', 'config.toml'), 'project_id = "fitkis-staging-push"\n')
for (const f of valid) fs.copyFileSync(path.join(srcDir, f), path.join(work, 'supabase', 'migrations', f))

try {
  console.log('\n→ Historial actual (local vs remoto):')
  const list = runSupabaseCli(['migration', 'list', '--db-url', env.STAGING_DB_URL, '--workdir', work], env, cliOpts)
  console.log(indent(list.stdout || list.stderr))
  if (list.code !== 0) fail('`supabase migration list` falló (¿URL/credenciales? ¿IPv6? usa el Session pooler).')

  const pushArgs = ['db', 'push', '--db-url', env.STAGING_DB_URL, '--include-all', '--workdir', work, '--yes']
  if (args['dry-run']) pushArgs.push('--dry-run')
  console.log(`→ supabase db push${args['dry-run'] ? ' --dry-run' : ''} --include-all`)
  const push = runSupabaseCli(pushArgs, env, cliOpts)
  console.log(indent([push.stdout, push.stderr].filter(Boolean).join('\n')))
  if (push.code !== 0) fail('El push falló. La BD queda con las migraciones previas a la que falló (cada archivo corre en su propia transacción).')

  if (!args['dry-run']) {
    const after = runSupabaseCli(['migration', 'list', '--db-url', env.STAGING_DB_URL, '--workdir', work], env, cliOpts)
    console.log('→ Historial después del push:')
    console.log(indent(after.stdout || after.stderr))
  }
  console.log(`✔ Listo (${valid.length} migraciones en el repo).`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}

function indent(s) {
  return String(s || '').trim().split(/\r?\n/).map((l) => `   ${l}`).join('\n') + '\n'
}
