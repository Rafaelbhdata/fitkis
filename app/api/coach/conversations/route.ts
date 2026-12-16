// app/api/coach/conversations/route.ts
//
// GET  /api/coach/conversations          → { conversations: [{ id, title, created_at, updated_at }] }
// POST /api/coach/conversations { title? } → { conversation }
//
// Historial persistente del Coach (migración 048). RLS solo dueño. Si la
// tabla no existe en el entorno: 503 { code: 'feature_unavailable' } para que
// el móvil muestre "Disponible pronto" y siga con el chat en memoria.

import { NextResponse } from 'next/server'
import { getAuthedUser } from '@/lib/api-auth'
import { createConversation, listConversations, type Result } from '@/lib/coach/conversations'

function failure(r: Exclude<Result<unknown>, { status: 'ok' }>) {
  if (r.status === 'unavailable') {
    return NextResponse.json({ error: 'Disponible pronto', code: 'feature_unavailable' }, { status: 503 })
  }
  if (r.status === 'not_found') return NextResponse.json({ error: 'No encontrado' }, { status: 404 })
  return NextResponse.json({ error: 'No se pudo completar la operación' }, { status: 500 })
}

export async function GET(request: Request) {
  const { user, supabase } = await getAuthedUser(request)
  if (!user || !supabase) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const r = await listConversations(supabase, user.id)
  if (r.status !== 'ok') return failure(r)
  return NextResponse.json({ conversations: r.data })
}

export async function POST(request: Request) {
  const { user, supabase } = await getAuthedUser(request)
  if (!user || !supabase) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const body = (await request.json().catch(() => null)) as { title?: unknown } | null
  const title = typeof body?.title === 'string' ? body.title.slice(0, 500) : null
  const r = await createConversation(supabase, user.id, title)
  if (r.status !== 'ok') return failure(r)
  return NextResponse.json({ conversation: r.data }, { status: 201 })
}
