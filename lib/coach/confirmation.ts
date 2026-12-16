// lib/coach/confirmation.ts
//
// Cambios relevantes (borrar registros, sobrescribir/alterar peso, editar
// series ya registradas) requieren confirmación explícita del usuario. La
// tool responde `needs_confirmation` y el modelo debe preguntar; solo cuando
// el usuario confirma, la vuelve a llamar con `confirmed: true`.

/** Cambio de peso respecto al último registro que se considera "sospechoso". */
export const WEIGHT_CHANGE_CONFIRM_KG = 3

export type ConfirmationDecision =
  | { needed: false }
  | { needed: true; reason: 'delete' | 'edit_history' | 'overwrite_weight' | 'large_weight_change'; summary: string }

export function weightConfirmation(args: {
  newKg: number
  date: string
  existingSameDateKg: number | null
  latestKg: number | null
}): ConfirmationDecision {
  const { newKg, date, existingSameDateKg, latestKg } = args
  if (existingSameDateKg !== null && Math.abs(existingSameDateKg - newKg) > 0.001) {
    return {
      needed: true,
      reason: 'overwrite_weight',
      summary: `Ya hay un peso de ${existingSameDateKg} kg el ${date}; se reemplazaría por ${newKg} kg.`,
    }
  }
  if (existingSameDateKg === null && latestKg !== null && Math.abs(latestKg - newKg) > WEIGHT_CHANGE_CONFIRM_KG) {
    return {
      needed: true,
      reason: 'large_weight_change',
      summary: `El último peso registrado es ${latestKg} kg; ${newKg} kg es un cambio de más de ${WEIGHT_CHANGE_CONFIRM_KG} kg.`,
    }
  }
  return { needed: false }
}

/** Respuesta estándar de una tool que necesita confirmación (va al modelo). */
export function needsConfirmationPayload(decision: Extract<ConfirmationDecision, { needed: true }>) {
  return {
    status: 'needs_confirmation',
    reason: decision.reason,
    summary: decision.summary,
    instructions:
      'No se guardó nada. Explica el cambio al usuario en una frase y pregúntale si lo confirma. ' +
      'Solo si responde que sí, vuelve a llamar esta herramienta con los mismos datos y confirmed: true.',
  }
}
