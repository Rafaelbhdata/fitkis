// lib/fatsecret.ts
//
// Cliente server-side de FatSecret Platform API (OAuth2 client credentials).
// El secreto NUNCA va al móvil: fitkis-mobile consume /api/foods/search.
//
// FatSecret es OPCIONAL: si faltan credenciales o el proveedor rechaza la IP,
// las funciones lanzan FatSecretError con un `kind` claro y la ruta responde
// 503 (el cliente cae a la búsqueda SMAE local). Nunca 500 genérico.
//
// Notas operativas:
// - FatSecret exige whitelist de IP en su panel (error code 21 si no). Las
//   funciones serverless de Vercel salen por IPs dinámicas y compartidas, así
//   que en producción el whitelist no es viable sin una IP fija (proxy de
//   salida / Vercel Secure Compute) o sin que FatSecret quite la restricción
//   en el plan contratado. NO se relaja ninguna restricción del proveedor
//   desde aquí.
// - region/language (MX/es) es feature Premier: con el plan gratuito se
//   ignora y devuelve el dataset de EE. UU. Se controla con FATSECRET_REGION.

const TOKEN_URL = 'https://oauth.fatsecret.com/connect/token'
const API_URL = 'https://platform.fatsecret.com/rest'
const REQUEST_TIMEOUT_MS = 8000
/** Tras un rechazo de IP no se vuelve a intentar durante este tiempo (por instancia). */
const IP_BLOCK_COOLDOWN_MS = 60_000

export type FatSecretErrorKind = 'not_configured' | 'ip_not_allowed' | 'auth' | 'timeout' | 'upstream'

export class FatSecretError extends Error {
  constructor(public readonly kind: FatSecretErrorKind, message: string) {
    super(message)
    this.name = 'FatSecretError'
  }
}

let cachedToken: { value: string; expiresAt: number } | null = null
let ipBlockedUntil = 0

export function isFatSecretConfigured(): boolean {
  return !!process.env.FATSECRET_CLIENT_ID && !!process.env.FATSECRET_CLIENT_SECRET
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (e) {
    const name = (e as { name?: string })?.name
    if (name === 'TimeoutError' || name === 'AbortError') throw new FatSecretError('timeout', 'FatSecret no respondió a tiempo')
    throw new FatSecretError('upstream', 'No se pudo conectar con FatSecret')
  }
}

async function getToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value

  const id = process.env.FATSECRET_CLIENT_ID
  const secret = process.env.FATSECRET_CLIENT_SECRET
  if (!id || !secret) throw new FatSecretError('not_configured', 'Faltan FATSECRET_CLIENT_ID / FATSECRET_CLIENT_SECRET')

  const res = await fetchWithTimeout(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
    },
    body: 'grant_type=client_credentials&scope=basic',
  })
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string }
  if (!res.ok || !json.access_token) {
    // Solo el status y el código de error del proveedor: nunca el secreto.
    throw new FatSecretError('auth', `FatSecret token: ${res.status} ${json.error ?? ''}`.trim())
  }
  cachedToken = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 }
  return cachedToken.value
}

export interface FatSecretFood {
  id: string
  name: string
  brand: string | null
  type: 'Generic' | 'Brand'
  // Porción a la que se refieren los macros, tal como la reporta FatSecret
  // ("100g", "1 medium", "1 serving"...).
  serving: string
  calories: number | null
  fat_g: number | null
  carbs_g: number | null
  protein_g: number | null
  url: string
}

// food_description viene como texto:
// "Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g"
export function parseFoodDescription(desc: string) {
  const serving = desc.match(/^Per\s+(.+?)\s+-/i)?.[1] ?? ''
  const num = (label: string) => {
    const m = desc.match(new RegExp(`${label}:\\s*([\\d.]+)`, 'i'))
    return m ? parseFloat(m[1]) : null
  }
  return {
    serving,
    calories: num('Calories'),
    fat_g: num('Fat'),
    carbs_g: num('Carbs'),
    protein_g: num('Protein'),
  }
}

/** Traduce el `error` del cuerpo de FatSecret a un FatSecretError. */
export function classifyFatSecretError(err: { code?: number | string; message?: string }): FatSecretError {
  const code = Number(err.code)
  if (code === 21) return new FatSecretError('ip_not_allowed', 'FatSecret rechazó la IP del servidor (código 21)')
  if (code === 13 || code === 14 || code === 9) return new FatSecretError('auth', `FatSecret auth (código ${code})`)
  return new FatSecretError('upstream', `FatSecret ${err.code ?? '?'}: ${err.message ?? 'error'}`)
}

export async function searchFoods(query: string, maxResults = 20): Promise<FatSecretFood[]> {
  if (!isFatSecretConfigured()) throw new FatSecretError('not_configured', 'FatSecret no está configurado')
  if (Date.now() < ipBlockedUntil) throw new FatSecretError('ip_not_allowed', 'FatSecret rechazó la IP del servidor (en espera)')

  const token = await getToken()
  const params = new URLSearchParams({
    search_expression: query,
    format: 'json',
    max_results: String(maxResults),
  })
  const region = process.env.FATSECRET_REGION
  if (region) {
    params.set('region', region)
    params.set('language', process.env.FATSECRET_LANGUAGE ?? 'es')
  }

  // Código 21 (IP no permitida) llega intermitente mientras FatSecret
  // propaga cambios del whitelist entre sus nodos: un solo reintento.
  let json: { error?: { code?: number; message?: string }; foods?: { food?: unknown } } = {}
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetchWithTimeout(`${API_URL}/foods/search/v1?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    json = await res.json().catch(() => ({ error: { code: res.status, message: 'respuesta no JSON' } }))
    if (json.error?.code !== 21) break
  }
  if (json.error) {
    const e = classifyFatSecretError(json.error)
    if (e.kind === 'ip_not_allowed') ipBlockedUntil = Date.now() + IP_BLOCK_COOLDOWN_MS
    if (e.kind === 'auth') cachedToken = null
    throw e
  }

  // Con 1 resultado FatSecret devuelve objeto en vez de arreglo.
  const raw = json.foods?.food
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []

  return (list as Record<string, string>[]).map((f) => ({
    id: f.food_id,
    name: f.food_name,
    brand: f.brand_name ?? null,
    type: f.food_type as FatSecretFood['type'],
    url: f.food_url,
    ...parseFoodDescription(f.food_description ?? ''),
  }))
}

/** Respuesta HTTP para cada tipo de error (la usa /api/foods/search). */
export function fatSecretErrorResponse(e: unknown): { status: number; body: { error: string; code: string } } {
  const kind: FatSecretErrorKind = e instanceof FatSecretError ? e.kind : 'upstream'
  switch (kind) {
    case 'not_configured':
      return { status: 503, body: { error: 'La búsqueda externa de alimentos no está disponible.', code: 'fatsecret_not_configured' } }
    case 'ip_not_allowed':
      return { status: 503, body: { error: 'La búsqueda externa de alimentos no está disponible en este momento.', code: 'fatsecret_ip_not_allowed' } }
    case 'auth':
      return { status: 503, body: { error: 'La búsqueda externa de alimentos no está disponible en este momento.', code: 'fatsecret_auth' } }
    case 'timeout':
      return { status: 504, body: { error: 'La búsqueda de alimentos tardó demasiado. Intenta de nuevo.', code: 'fatsecret_timeout' } }
    default:
      return { status: 502, body: { error: 'No se pudo consultar la base de alimentos.', code: 'fatsecret_upstream' } }
  }
}
