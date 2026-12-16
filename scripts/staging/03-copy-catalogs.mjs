#!/usr/bin/env node
// scripts/staging/03-copy-catalogs.mjs
//
// Copia los CATÁLOGOS (sin datos personales) de PRODUCCIÓN a STAGING:
//   exercises → food_equivalents → routine_blueprints → routine_blueprint_exercises → daily_quotes
//
// - Producción: SOLO LECTURA. El objeto prodReader no expone el cliente ni
//   métodos de escritura y rechaza cualquier tabla fuera de CATALOG_TABLES.
// - Staging: upsert por PK (idempotente). Columnas que existan en prod pero no
//   en staging se descartan y se reportan (deriva).
// - Nunca se leen tablas de usuarios.
//
// Uso:
//   node scripts/staging/03-copy-catalogs.mjs               # copia todo
//   node scripts/staging/03-copy-catalogs.mjs --only exercises,food_equivalents
//   node scripts/staging/03-copy-catalogs.mjs --count-only  # solo compara conteos
//
// Variables: PROD_SUPABASE_URL, PROD_SERVICE_ROLE_KEY (si faltan, se toman de
// .env.local del web), STAGING_SUPABASE_URL, STAGING_SERVICE_ROLE_KEY.

import { loadEnv, requireVars, assertStagingTarget, parseArgs, fail, shortRef, refFromUrl } from './lib/env.mjs'
import { stagingAdmin, prodReader, fetchSchemaColumns, CATALOG_TABLES } from './lib/clients.mjs'

const ORDER = ['exercises', 'food_equivalents', 'routine_blueprints', 'routine_blueprint_exercises', 'daily_quotes']

const args = parseArgs()
const env = loadEnv()
requireVars(env, ['PROD_SUPABASE_URL', 'PROD_SERVICE_ROLE_KEY', 'STAGING_SUPABASE_URL', 'STAGING_SERVICE_ROLE_KEY'])
const { stagingRef } = assertStagingTarget(env, { needApi: true })
if (refFromUrl(env.PROD_SUPABASE_URL) === stagingRef) fail('Origen y destino son el mismo proyecto.')

const only = args.only ? String(args.only).split(',').map((s) => s.trim()) : ORDER
for (const t of only) if (!CATALOG_TABLES[t]) fail(`"${t}" no es un catálogo permitido (${ORDER.join(', ')}).`)
const tables = ORDER.filter((t) => only.includes(t))

console.log(`Catálogos: prod ${shortRef(refFromUrl(env.PROD_SUPABASE_URL))} (solo lectura${env.__prodFrom ? `, credenciales de ${env.__prodFrom}` : ''}) → staging ${shortRef(stagingRef)}`)

const prod = prodReader(env)
const staging = stagingAdmin(env)
const schema = await fetchSchemaColumns(env)

let failures = 0
for (const table of tables) {
  const pk = CATALOG_TABLES[table].pk
  if (!schema[table]) {
    console.log(`  ○ ${table}: no existe en staging (¿faltan migraciones?) — se omite`)
    failures++
    continue
  }
  const prodCount = await prod.count(table)
  if (args['count-only']) {
    const { count } = await staging.from(table).select('*', { count: 'exact', head: true })
    console.log(`  ${prodCount === count ? '✔' : '≠'} ${table}: prod ${prodCount} · staging ${count ?? '?'}`)
    continue
  }
  const rows = await prod.readAll(table)
  const stagingCols = new Set(schema[table])
  const prodCols = rows[0] ? Object.keys(rows[0]) : []
  const dropped = prodCols.filter((c) => !stagingCols.has(c))
  const clean = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => stagingCols.has(k))))

  let written = 0
  for (let i = 0; i < clean.length; i += 500) {
    const chunk = clean.slice(i, i + 500)
    const { error } = await staging.from(table).upsert(chunk, { onConflict: pk })
    if (error) {
      console.log(`  ✖ ${table}: error en lote ${i / 500 + 1}: ${error.code} ${error.message}`)
      failures++
      break
    }
    written += chunk.length
  }
  const { count: after } = await staging.from(table).select('*', { count: 'exact', head: true })
  const ok = after >= prodCount && written === rows.length
  if (!ok) failures++
  console.log(`  ${ok ? '✔' : '✖'} ${table}: prod ${prodCount} · leídas ${rows.length} · escritas ${written} · staging ahora ${after}` +
    (dropped.length ? ` · columnas solo-prod descartadas: ${dropped.join(', ')}` : ''))
}

if (failures) fail(`${failures} catálogo(s) con problemas.`)
console.log('✔ Catálogos copiados.')
