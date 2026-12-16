import fs from 'fs'
import path from 'path'
import { TOOL_WRITE_TABLES, PROTECTED_TABLES, assertToolMayWrite, ToolPolicyError } from '@/lib/coach/policy'
import { weightConfirmation, needsConfirmationPayload, WEIGHT_CHANGE_CONFIRM_KG } from '@/lib/coach/confirmation'

describe('coach policy — el coach nunca escribe el plan prescrito', () => {
  it('ninguna tool tiene permiso sobre tablas protegidas', () => {
    for (const tables of Object.values(TOOL_WRITE_TABLES)) {
      for (const t of tables) expect(PROTECTED_TABLES).not.toContain(t)
    }
    expect(PROTECTED_TABLES).toEqual(expect.arrayContaining(['diet_configs', 'patient_routines', 'user_profiles']))
  })

  it('assertToolMayWrite falla cerrado', () => {
    expect(() => assertToolMayWrite('add_food_log', 'food_logs')).not.toThrow()
    expect(() => assertToolMayWrite('add_food_log', 'diet_configs')).toThrow(ToolPolicyError)
    expect(() => assertToolMayWrite('add_weight_log', 'food_logs')).toThrow(ToolPolicyError)
    expect(() => assertToolMayWrite('get_daily_budget', 'diet_configs')).toThrow(ToolPolicyError)
    expect(() => assertToolMayWrite('tool_inventada', 'food_logs')).toThrow(ToolPolicyError)
  })

  it('el código del chat solo LEE diet_configs / patient_routines (análisis estático)', () => {
    const root = path.join(__dirname, '..', '..')
    const files = [
      path.join(root, 'app', 'api', 'chat', 'route.ts'),
      ...fs.readdirSync(path.join(root, 'lib', 'coach')).map((f) => path.join(root, 'lib', 'coach', f)),
    ]
    const offenders: string[] = []
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8')
      const re = /\.from\(\s*['"](diet_configs|patient_routines|patient_routine_exercises|practitioner_patients)['"]\s*\)([\s\S]{0,40})/g
      let m: RegExpExecArray | null
      while ((m = re.exec(src))) {
        if (!/^\s*\.select\(/.test(m[2])) offenders.push(`${path.basename(f)}: ${m[1]}${m[2].split('\n')[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('coach confirmation — cambios relevantes de peso', () => {
  it('sobrescribir el peso del día pide confirmación', () => {
    const d = weightConfirmation({ newKg: 79, date: '2026-12-15', existingSameDateKg: 80, latestKg: 80 })
    expect(d).toMatchObject({ needed: true, reason: 'overwrite_weight' })
  })
  it('mismo valor del día no pide confirmación (idempotente)', () => {
    expect(weightConfirmation({ newKg: 80, date: '2026-12-15', existingSameDateKg: 80, latestKg: 80 })).toEqual({ needed: false })
  })
  it(`un cambio de más de ${WEIGHT_CHANGE_CONFIRM_KG} kg contra el último registro pide confirmación`, () => {
    expect(weightConfirmation({ newKg: 70, date: '2026-12-15', existingSameDateKg: null, latestKg: 80 })).toMatchObject({ reason: 'large_weight_change' })
    expect(weightConfirmation({ newKg: 78, date: '2026-12-15', existingSameDateKg: null, latestKg: 80 })).toEqual({ needed: false })
    expect(weightConfirmation({ newKg: 78, date: '2026-12-15', existingSameDateKg: null, latestKg: null })).toEqual({ needed: false })
  })
  it('el payload indica que no se guardó nada', () => {
    const p = needsConfirmationPayload({ needed: true, reason: 'delete', summary: 'x' })
    expect(p.status).toBe('needs_confirmation')
    expect(p.instructions).toMatch(/No se guardó nada/)
  })
})
