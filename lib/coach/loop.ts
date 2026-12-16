// lib/coach/loop.ts
//
// Loop de tool_use del coach con límites duros. Antes el loop era
// `while (stop_reason === 'tool_use')` sin tope: un modelo atorado o un
// prompt malicioso podía encadenar llamadas hasta el timeout de Vercel.
//
// Reglas:
//   * Máximo MAX_TOOL_ROUNDS rondas de herramientas por request.
//   * Máximo MAX_TOOL_CALLS herramientas ejecutadas en total (las llamadas
//     paralelas cuentan una por una); las que excedan reciben un tool_result
//     de error sin ejecutarse.
//   * Al agotar las rondas se hace UNA llamada final con tool_choice 'none'
//     para que el modelo responda en texto con lo que ya tiene.

import type Anthropic from '@anthropic-ai/sdk'

export const MAX_TOOL_ROUNDS = 6
export const MAX_TOOL_CALLS = 24

export type CallModel = (
  messages: Anthropic.MessageParam[],
  opts: { finalTextOnly: boolean },
) => Promise<Anthropic.Message>

export type RunTool = (block: Anthropic.ToolUseBlock) => Promise<{ content: string; isError?: boolean }>

export type ToolLoopResult = {
  response: Anthropic.Message
  rounds: number
  toolCalls: number
  /** true si se agotaron rondas o llamadas y se forzó la respuesta final. */
  hitLimit: boolean
}

export async function runToolLoop(args: {
  messages: Anthropic.MessageParam[]
  callModel: CallModel
  runTool: RunTool
  maxRounds?: number
  maxToolCalls?: number
}): Promise<ToolLoopResult> {
  const maxRounds = args.maxRounds ?? MAX_TOOL_ROUNDS
  const maxToolCalls = args.maxToolCalls ?? MAX_TOOL_CALLS
  let messages = [...args.messages]
  let rounds = 0
  let toolCalls = 0
  let hitLimit = false

  let response = await args.callModel(messages, { finalTextOnly: false })

  while (response.stop_reason === 'tool_use') {
    if (rounds >= maxRounds) {
      // Defensa extra: incluso con tool_choice none el modelo volvió a pedir
      // herramientas. Se corta aquí.
      hitLimit = true
      break
    }
    rounds++

    const toolUses = response.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
    )
    const results: Anthropic.ToolResultBlockParam[] = []
    for (const block of toolUses) {
      if (toolCalls >= maxToolCalls) {
        hitLimit = true
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify({ error: 'Límite de herramientas por mensaje alcanzado; no se ejecutó.' }),
          is_error: true,
        })
        continue
      }
      toolCalls++
      const r = await args.runTool(block)
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: r.content,
        ...(r.isError ? { is_error: true } : {}),
      })
    }

    // Todos los tool_result de la ronda van en UN solo mensaje user.
    messages = [
      ...messages,
      { role: 'assistant', content: response.content },
      { role: 'user', content: results },
    ]

    const finalTextOnly = rounds >= maxRounds || toolCalls >= maxToolCalls
    if (finalTextOnly) hitLimit = true
    response = await args.callModel(messages, { finalTextOnly })
  }

  return { response, rounds, toolCalls, hitLimit }
}
