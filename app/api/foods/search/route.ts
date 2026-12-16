// app/api/foods/search/route.ts
//
// GET /api/foods/search?q=<texto>&limit=<n>
// Búsqueda de alimentos con macros vía FatSecret. Lo consume fitkis-mobile
// (Bearer JWT) y el portal (cookie). Requiere usuario autenticado para no
// exponer nuestra cuota de FatSecret.
//
// FatSecret es opcional: sin credenciales o con la IP rechazada responde 503
// con `code` (fatsecret_not_configured | fatsecret_ip_not_allowed |
// fatsecret_auth), 504 en timeout y 502 en otros errores del proveedor. El
// móvil trata cualquier !ok como "usa SMAE local". Ver lib/fatsecret.ts sobre
// las IPs de Vercel.

import { NextResponse } from 'next/server'
import { getAuthedUser } from '@/lib/api-auth'
import { searchFoods, fatSecretErrorResponse, FatSecretError } from '@/lib/fatsecret'

// La app nativa no necesita CORS. Solo en desarrollo dejamos pasar a
// fitkis-mobile corriendo en el navegador (expo start --web).
function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin') ?? ''
  if (process.env.NODE_ENV !== 'development') return {}
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  }
}

export function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) })
}

export async function GET(request: Request) {
  const headers = corsHeaders(request)
  const { user } = await getAuthedUser(request)
  if (!user) return NextResponse.json({ error: 'No autorizado' }, { status: 401, headers })

  const { searchParams } = new URL(request.url)
  const q = searchParams.get('q')?.trim()
  if (!q || q.length < 2) {
    return NextResponse.json({ error: 'Parámetro q requerido (mín. 2 caracteres)' }, { status: 400, headers })
  }
  const limit = Math.min(Math.max(parseInt(searchParams.get('limit') ?? '20', 10) || 20, 1), 50)

  if (q.length > 100) {
    return NextResponse.json({ error: 'Búsqueda demasiado larga (máx. 100 caracteres)' }, { status: 400, headers })
  }

  try {
    const foods = await searchFoods(q, limit)
    return NextResponse.json({ foods, source: 'fatsecret' }, { headers })
  } catch (e) {
    const { status, body } = fatSecretErrorResponse(e)
    const kind = e instanceof FatSecretError ? e.kind : 'unknown'
    console.error(`[foods/search] ${kind}:`, e instanceof Error ? e.message : String(e))
    return NextResponse.json(body, { status, headers })
  }
}
