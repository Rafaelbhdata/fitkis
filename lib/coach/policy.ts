// lib/coach/policy.ts
//
// Qué puede escribir cada tool del coach. Regla de producto: el coach NUNCA
// escribe en el plan prescrito (diet_configs, rutinas del profesional) ni en
// la relación con el profesional. Cualquier escritura pasa por
// assertToolMayWrite(), que falla cerrado.

export const TOOL_WRITE_TABLES = {
  add_food_log: ['food_logs'],
  delete_food_log: ['food_logs'],
  update_session_set: ['session_sets'],
  add_weight_log: ['weight_logs'],
  log_habit: ['habit_logs'],
} as const satisfies Record<string, readonly string[]>

export type WriteToolName = keyof typeof TOOL_WRITE_TABLES

/** Tablas que ninguna tool puede escribir, aunque alguien edite el mapa de arriba. */
export const PROTECTED_TABLES: readonly string[] = [
  'diet_configs',
  'patient_routines',
  'patient_routine_exercises',
  'practitioner_patients',
  'practitioners',
  'user_profiles',
  'appointments',
  'consultation_notes',
  'training_plan_versions',
  'supplements',
]

/** Tools que siempre piden confirmación explícita (`confirmed: true`). */
export const ALWAYS_CONFIRM_TOOLS: ReadonlySet<string> = new Set(['delete_food_log', 'update_session_set'])

export function isWriteTool(name: string): name is WriteToolName {
  return Object.prototype.hasOwnProperty.call(TOOL_WRITE_TABLES, name)
}

export class ToolPolicyError extends Error {}

export function assertToolMayWrite(tool: string, table: string): void {
  if (PROTECTED_TABLES.includes(table)) {
    throw new ToolPolicyError(`La tool ${tool} no puede escribir en ${table} (protegida)`)
  }
  const allowed: readonly string[] = isWriteTool(tool) ? TOOL_WRITE_TABLES[tool] : []
  if (!allowed.includes(table)) {
    throw new ToolPolicyError(`La tool ${tool} no tiene permiso de escritura en ${table}`)
  }
}
