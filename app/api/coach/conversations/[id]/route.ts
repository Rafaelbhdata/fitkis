// app/api/coach/conversations/[id]/route.ts
//
// GET    /api/coach/conversations/:id → { conversation, messages: [{ id, role, content, created_at }] }
// DELETE /api/coach/conversations/:id → { ok: true }
//
// Solo el dueño (RLS + filtro explícito por user_id). 503 si la tabla no
// existe en el entorno.

import { NextResponse } from 'next/server'
import { getAuthedUser } from '@/lib/api-auth'
import { deleteConversation, getConversation } from '@/lib/coach/conversations'
import { isUuid } from '@/lib/coach/validation'

type Params = { params: { id: string } }

function unavailable() {
  return NextResponse.json({ error: 'Disponible pronto', code: 'feature_unavailable' }, { status: 503 })
}

export async function GET(request: Request, { params }: Params) {
  const { user, supabase } = await getAuthedUser(request)
  if (!user || !supabase) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  if (!isUuid(params.id)) return NextResponse.json({ error: 'id inválido' }, { status: 400 })
  const r = await getConversation(supabase, user.id, params.id)
  if (r.status === 'unavailable') return unavailable()
  if (r.status === 'not_found') return NextResponse.json({ error: 'Conversación no encontrada' }, { status: 404 })
  if (r.status === 'error') return NextResponse.json({ error: 'No se pudo cargar la conversación' }, { status: 500 })
  return NextResponse.json(r.data)
}

export async function DELETE(request: Request, { params }: Params) {
  const { user, supabase } = await getAuthedUser(request)
  if (!user || !supabase) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  if (!isUuid(params.id)) return NextResponse.json({ error: 'id inválido' }, { status: 400 })
  const r = await deleteConversation(supabase, user.id, params.id)
  if (r.status === 'unavailable') return unavailable()
  if (r.status === 'not_found') return NextResponse.json({ error: 'Conversación no encontrada' }, { status: 404 })
  if (r.status === 'error') return NextResponse.json({ error: 'No se pudo borrar la conversación' }, { status: 500 })
  return NextResponse.json({ ok: true })
}
