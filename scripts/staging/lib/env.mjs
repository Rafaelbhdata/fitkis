// scripts/staging/lib/env.mjs
//
// Carga y valida la configuración de staging. Reglas:
//   - Los secretos se leen de un archivo ignorado por git (.env.staging.local
//     por defecto, o el que indique STAGING_ENV_FILE) o del entorno del proceso.
//     Nunca se escriben en el repo ni se imprimen.
//   - assertStagingTarget() aborta si el destino de escritura se parece en
//     cualquier forma al proyecto de producción.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')

// Defensa en profundidad: prefijo del ref del proyecto de producción de FitKis.
// No es un secreto (va embebido en cada build publicado). Si un destino de
// escritura empieza con esto, los scripts se niegan a correr.
const KNOWN_PROD_REF_PREFIXES = ['lfch']

export function parseEnvFile(file) {
  if (!fs.existsSync(file)) return {}
  const out = {}
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const i = line.indexOf('=')
    if (i < 0) continue
    const k = line.slice(0, i).trim()
    let v = line.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    out[k] = v
  }
  return out
}

/** Carga .env.staging.local (o STAGING_ENV_FILE) + entorno del proceso (gana el proceso). */
export function loadEnv() {
  const file = process.env.STAGING_ENV_FILE
    ? path.resolve(REPO_ROOT, process.env.STAGING_ENV_FILE)
    : path.join(REPO_ROOT, '.env.staging.local')
  const fromFile = parseEnvFile(file)
  const env = { ...fromFile }
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('STAGING_') || k.startsWith('PROD_')) env[k] = v
  }
  env.__file = path.relative(REPO_ROOT, file) || file
  env.__fileExists = fs.existsSync(file)

  // .env.local del web = producción. Solo se usa (a) como respaldo de PROD_*
  // para la copia de catálogos y (b) para que el guard conozca el ref real de prod.
  const webLocal = parseEnvFile(path.join(REPO_ROOT, '.env.local'))
  env.__prodRefFromWebLocal = refFromUrl(webLocal.NEXT_PUBLIC_SUPABASE_URL)
  if (!env.PROD_SUPABASE_URL && webLocal.NEXT_PUBLIC_SUPABASE_URL) {
    env.PROD_SUPABASE_URL = webLocal.NEXT_PUBLIC_SUPABASE_URL
    env.__prodFrom = '.env.local'
  }
  if (!env.PROD_SERVICE_ROLE_KEY && webLocal.SUPABASE_SERVICE_ROLE_KEY) {
    env.PROD_SERVICE_ROLE_KEY = webLocal.SUPABASE_SERVICE_ROLE_KEY
    env.__prodFrom = '.env.local'
  }
  env.__prodServiceKeyFromWebLocal = webLocal.SUPABASE_SERVICE_ROLE_KEY || null
  return env
}

export function requireVars(env, names) {
  const missing = names.filter((n) => !env[n])
  if (missing.length) {
    fail(`Faltan variables en ${env.__file}${env.__fileExists ? '' : ' (el archivo no existe)'}: ${missing.join(', ')}\n` +
      '  Copia scripts/staging/.env.staging.example a .env.staging.local y llénalo.')
  }
}

export function refFromUrl(u) {
  if (!u) return null
  try {
    const host = new URL(u).hostname
    if (isLocalHost(host)) return 'local'
    return host.split('.')[0]
  } catch {
    return null
  }
}

/** Ref dentro de un connection string de Postgres (pooler: user postgres.<ref>; directo: db.<ref>.supabase.co). */
export function refFromDbUrl(dbUrl) {
  if (!dbUrl) return null
  try {
    const u = new URL(dbUrl)
    if (isLocalHost(u.hostname)) return 'local'
    const user = decodeURIComponent(u.username || '')
    if (user.includes('.')) return user.split('.').slice(1).join('.')
    const m = u.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/)
    if (m) return m[1]
    return u.hostname
  } catch {
    return null
  }
}

function refFromJwt(key) {
  if (!key || key.split('.').length !== 3) return null
  try {
    const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'))
    return payload.ref || null
  } catch {
    return null
  }
}

export function isLocalHost(h) {
  return ['localhost', '127.0.0.1', '0.0.0.0', '::1', 'host.docker.internal'].includes(h)
}

export function shortRef(ref) {
  if (!ref) return '?'
  if (ref === 'local') return 'local'
  return `${ref.slice(0, 4)}…`
}

/**
 * Aborta si el destino de ESCRITURA (staging) coincide con producción.
 * Comprueba URL, DB URL, claim `ref` del service role y la key en sí.
 */
export function assertStagingTarget(env, { needDb = false, needApi = true } = {}) {
  const prodRefs = new Set(
    [refFromUrl(env.PROD_SUPABASE_URL), env.__prodRefFromWebLocal].filter(Boolean),
  )
  const targets = []
  if (needApi) targets.push(['STAGING_SUPABASE_URL', refFromUrl(env.STAGING_SUPABASE_URL)])
  if (needDb) targets.push(['STAGING_DB_URL', refFromDbUrl(env.STAGING_DB_URL)])
  if (needApi && env.STAGING_SERVICE_ROLE_KEY) {
    const jwtRef = refFromJwt(env.STAGING_SERVICE_ROLE_KEY)
    if (jwtRef) targets.push(['STAGING_SERVICE_ROLE_KEY (claim ref)', jwtRef])
  }
  for (const [name, ref] of targets) {
    if (!ref) fail(`${name} no es una URL válida.`)
    if (prodRefs.has(ref)) fail(`${name} apunta a PRODUCCIÓN (${shortRef(ref)}). Abortado.`)
    if (KNOWN_PROD_REF_PREFIXES.some((p) => ref.startsWith(p))) {
      fail(`${name} empieza con un prefijo de ref de PRODUCCIÓN (${shortRef(ref)}). Abortado.`)
    }
    if (ref === 'local' && env.STAGING_ALLOW_LOCAL !== '1') {
      fail(`${name} es local. Para probar contra Supabase local define STAGING_ALLOW_LOCAL=1.`)
    }
  }
  if (needApi && env.STAGING_SERVICE_ROLE_KEY) {
    if (env.STAGING_SERVICE_ROLE_KEY === env.PROD_SERVICE_ROLE_KEY ||
        env.STAGING_SERVICE_ROLE_KEY === env.__prodServiceKeyFromWebLocal) {
      fail('STAGING_SERVICE_ROLE_KEY es la misma key que producción. Abortado.')
    }
  }
  // API y DB deben ser el mismo proyecto (evita migrar uno y sembrar otro).
  if (needApi && needDb) {
    const a = refFromUrl(env.STAGING_SUPABASE_URL)
    const d = refFromDbUrl(env.STAGING_DB_URL)
    if (a !== 'local' && d !== 'local' && a !== d) {
      fail(`STAGING_SUPABASE_URL (${shortRef(a)}) y STAGING_DB_URL (${shortRef(d)}) son proyectos distintos.`)
    }
  }
  return { stagingRef: refFromUrl(env.STAGING_SUPABASE_URL) || refFromDbUrl(env.STAGING_DB_URL) }
}

/** Reemplaza cualquier secreto conocido en un texto antes de imprimirlo. */
export function redact(text, env) {
  let out = String(text ?? '')
  const secrets = [
    env.STAGING_DB_URL, env.STAGING_SERVICE_ROLE_KEY, env.STAGING_ANON_KEY, env.PROD_SERVICE_ROLE_KEY,
    env.STAGING_SEED_PASSWORD, env.__prodServiceKeyFromWebLocal,
  ].filter((s) => s && s.length > 6)
  try {
    const pw = env.STAGING_DB_URL ? decodeURIComponent(new URL(env.STAGING_DB_URL).password) : ''
    if (pw && pw.length > 3) secrets.push(pw, encodeURIComponent(pw))
  } catch { /* noop */ }
  for (const s of secrets) out = out.split(s).join('<redactado>')
  return out.replace(/postgres(?:ql)?:\/\/[^\s'"]+/g, 'postgresql://<redactado>')
}

export function fail(msg) {
  console.error(`\n✖ ${msg}\n`)
  process.exit(1)
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=')
      if (v !== undefined) args[k] = v
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[k] = argv[++i]
      else args[k] = true
    } else args._.push(a)
  }
  return args
}
