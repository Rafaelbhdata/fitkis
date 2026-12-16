import type Anthropic from '@anthropic-ai/sdk'
import { runToolLoop, MAX_TOOL_ROUNDS, MAX_TOOL_CALLS, type CallModel } from '@/lib/coach/loop'

function msg(stop: Anthropic.Message['stop_reason'], content: unknown[]): Anthropic.Message {
  return { id: 'm', type: 'message', role: 'assistant', model: 'test', stop_reason: stop, stop_sequence: null, content, usage: {} } as unknown as Anthropic.Message
}
const toolUse = (id: string, name = 'get_today_food_logs') => ({ type: 'tool_use', id, name, input: {} })
const text = (t: string) => ({ type: 'text', text: t })

describe('coach tool loop — límite de iteraciones', () => {
  it(`corta a ${MAX_TOOL_ROUNDS} rondas y fuerza una respuesta final sin tools`, async () => {
    const calls: { finalTextOnly: boolean; messages: number }[] = []
    let n = 0
    const callModel: CallModel = async (messages, opts) => {
      calls.push({ finalTextOnly: opts.finalTextOnly, messages: messages.length })
      if (opts.finalTextOnly) return msg('end_turn', [text('resumen final')])
      return msg('tool_use', [toolUse(`t${n++}`)])
    }
    const runTool = jest.fn(async () => ({ content: '[]' }))

    const r = await runToolLoop({ messages: [{ role: 'user', content: 'hola' }], callModel, runTool })

    expect(r.rounds).toBe(MAX_TOOL_ROUNDS)
    expect(r.hitLimit).toBe(true)
    expect(runTool).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS)
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS + 1)
    expect(calls.slice(0, -1).every((c) => !c.finalTextOnly)).toBe(true)
    expect(calls[calls.length - 1].finalTextOnly).toBe(true)
    expect(r.response.content[0]).toEqual(text('resumen final'))
  })

  it('si el modelo insiste en tools aun con tool_choice none, el loop termina igual', async () => {
    const callModel: CallModel = async () => msg('tool_use', [toolUse('x')])
    const r = await runToolLoop({ messages: [{ role: 'user', content: 'hola' }], callModel, runTool: async () => ({ content: '{}' }), maxRounds: 2 })
    expect(r.rounds).toBe(2)
    expect(r.hitLimit).toBe(true)
    expect(r.response.stop_reason).toBe('tool_use')
  })

  it('flujo normal: una ronda, todos los tool_result en UN mensaje user', async () => {
    const seen: Anthropic.MessageParam[][] = []
    let first = true
    const callModel: CallModel = async (messages) => {
      seen.push(messages)
      if (first) {
        first = false
        return msg('tool_use', [text('reviso'), toolUse('a'), toolUse('b', 'get_habits_status')])
      }
      return msg('end_turn', [text('listo')])
    }
    const r = await runToolLoop({
      messages: [{ role: 'user', content: 'qué comí' }],
      callModel,
      runTool: async (b) => ({ content: `ok-${b.id}`, isError: b.id === 'b' }),
    })
    expect(r.rounds).toBe(1)
    expect(r.hitLimit).toBe(false)
    const second = seen[1]
    expect(second).toHaveLength(3)
    const results = second[2].content as Anthropic.ToolResultBlockParam[]
    expect(results.map((x) => x.tool_use_id)).toEqual(['a', 'b'])
    expect(results[0].is_error).toBeUndefined()
    expect(results[1].is_error).toBe(true)
  })

  it(`no ejecuta más de ${MAX_TOOL_CALLS} herramientas por request (llamadas paralelas)`, async () => {
    const blocks = Array.from({ length: MAX_TOOL_CALLS + 6 }, (_, i) => toolUse(`p${i}`))
    let first = true
    const finals: boolean[] = []
    const callModel: CallModel = async (_m, opts) => {
      finals.push(opts.finalTextOnly)
      if (first) {
        first = false
        return msg('tool_use', blocks)
      }
      return msg('end_turn', [text('ok')])
    }
    const runTool = jest.fn(async () => ({ content: '{}' }))
    const r = await runToolLoop({ messages: [{ role: 'user', content: 'x' }], callModel, runTool })
    expect(runTool).toHaveBeenCalledTimes(MAX_TOOL_CALLS)
    expect(r.toolCalls).toBe(MAX_TOOL_CALLS)
    expect(r.hitLimit).toBe(true)
    expect(finals).toEqual([false, true])
  })
})
