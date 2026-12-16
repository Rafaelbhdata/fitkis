// lib/cors.ts
//
// CORS acotado para /api/*. La app nativa (fitkis-mobile en iOS/Android) no
// manda header Origin y el portal llama a su mismo origen, así que ninguno de
// los dos necesita CORS. La única excepción es la versión web de fitkis-mobile
// publicada en EAS Hosting (vista previa navegable para el Product Owner):
// corre en otro dominio y llama a este API con `Authorization: Bearer <jwt>`.
//
// Reglas:
//  - Solo orígenes EXACTOS de la lista (constante + CORS_ALLOWED_ORIGINS
//    opcional, separada por comas). Nada de comodines ni `null`.
//  - Sin `Access-Control-Allow-Credentials`: el cliente web usa Bearer, no
//    cookies, así que la cookie de sesión del portal nunca viaja cross-origin.
//  - Un origen no permitido no recibe ningún header CORS (el navegador
//    bloquea la respuesta); la petición sigue su curso normal sin cambios.
//
// Lógica pura (sin next/server) para poder probarla en jest y usarla en el
// middleware (edge runtime).

/** Orígenes permitidos por defecto. Agregar aquí solo dominios propios. */
export const DEFAULT_CORS_ALLOWED_ORIGINS: readonly string[] = [
  'https://fitkis-mobile.expo.app', // fitkis-mobile web (EAS Hosting, producción)
]

export const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS'
export const CORS_ALLOW_HEADERS = 'Authorization, Content-Type'
/** Cache del preflight en el navegador (segundos). */
export const CORS_MAX_AGE = '600'

/**
 * Normaliza un origen a `scheme://host[:port]` en minúsculas. Devuelve null si
 * no es un origen http(s) válido o trae ruta, query, usuario o comodines.
 */
export function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null
  const raw = value.trim()
  if (!raw || raw.includes('*')) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  // Rechaza "https://host/" escrito con ruta distinta de la raíz.
  if (raw.replace(/\/+$/, '').toLowerCase() !== url.origin.toLowerCase()) return null
  return url.origin.toLowerCase()
}

/** Constante + `CORS_ALLOWED_ORIGINS` (coma-separado). Entradas inválidas se ignoran. */
export function getAllowedOrigins(envValue: string | undefined = process.env.CORS_ALLOWED_ORIGINS): Set<string> {
  const out = new Set<string>()
  for (const o of DEFAULT_CORS_ALLOWED_ORIGINS) {
    const n = normalizeOrigin(o)
    if (n) out.add(n)
  }
  for (const part of (envValue ?? '').split(',')) {
    const n = normalizeOrigin(part)
    if (n) out.add(n)
  }
  return out
}

/** El header Origin debe coincidir EXACTO (sin normalizar mayúsculas ni barra final). */
export function isAllowedOrigin(origin: string | null | undefined, allowed: Set<string> = getAllowedOrigins()): boolean {
  if (!origin) return false
  const n = normalizeOrigin(origin)
  return n !== null && n === origin && allowed.has(n)
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

/** Headers para respuestas normales (no preflight) a un origen permitido. */
export function corsResponseHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
  }
}

/** Headers para el preflight OPTIONS de un origen permitido. */
export function corsPreflightHeaders(origin: string): Record<string, string> {
  return {
    ...corsResponseHeaders(origin),
    'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Max-Age': CORS_MAX_AGE,
  }
}

export type CorsDecision =
  /** No aplica: no es /api, sin Origin, u origen no permitido. Seguir sin tocar nada. */
  | { kind: 'none' }
  /** Preflight de un origen permitido: responder 204 con estos headers. */
  | { kind: 'preflight'; headers: Record<string, string> }
  /** Petición real de un origen permitido: agregar estos headers a la respuesta. */
  | { kind: 'response'; headers: Record<string, string> }

export function decideCors(
  req: { method: string; pathname: string; origin: string | null },
  allowed: Set<string> = getAllowedOrigins(),
): CorsDecision {
  if (!isApiPath(req.pathname)) return { kind: 'none' }
  if (!isAllowedOrigin(req.origin, allowed)) return { kind: 'none' }
  const origin = req.origin as string
  if (req.method.toUpperCase() === 'OPTIONS') {
    return { kind: 'preflight', headers: corsPreflightHeaders(origin) }
  }
  return { kind: 'response', headers: corsResponseHeaders(origin) }
}
