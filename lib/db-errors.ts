// lib/db-errors.ts
//
// Producción puede ir detrás de las migraciones (prod != repo). Estos códigos
// significan "la tabla/columna/función todavía no existe en este entorno":
// el llamador debe degradar con elegancia (feature no disponible), nunca 500.

const MISSING_SCHEMA_CODES = new Set([
  'PGRST205', // PostgREST: tabla no encontrada en el schema cache
  '42P01',    // Postgres: undefined_table
  'PGRST204', // PostgREST: columna no encontrada en el schema cache
  '42703',    // Postgres: undefined_column
  'PGRST202', // PostgREST: función no encontrada
  '42883',    // Postgres: undefined_function
])

export type DbErrorLike = { code?: string | null; message?: string | null } | null | undefined

export function isMissingSchemaError(err: DbErrorLike): boolean {
  return !!err?.code && MISSING_SCHEMA_CODES.has(err.code)
}

export function isUniqueViolation(err: DbErrorLike): boolean {
  return err?.code === '23505'
}
