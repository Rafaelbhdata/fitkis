// app/api/foods/search/route.ts
//
// GET /api/foods/search?q=<texto>&limit=<n>
// Búsqueda de alimentos con macros vía FatSecret. Lo consume fitkis-mobile
// (Bearer JWT) y el portal (cookie). Requiere usuario autenticado para no
// exponer nuestra cuota de FatSecret.

import { NextResponse } from 'next/server'
import { getAuthedUser } from '@/lib/api-auth'
import { searchFoods } from '@/lib/fatsecret'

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

  try {
    const foods = await searchFoods(q, limit)
    return NextResponse.json({ foods, source: 'fatsecret' }, { headers })
  } catch (e) {
    console.error('[foods/search]', e)
    return NextResponse.json({ error: 'No se pudo consultar la base de alimentos' }, { status: 502, headers })
  }
}
