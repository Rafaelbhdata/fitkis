import {
  validateLogDate,
  validateReadDate,
  validateAddFoodLog,
  validateDeleteFoodLog,
  validateUpdateSessionSet,
  validateAddWeightLog,
  validateLogHabit,
  isISODate,
  inputTooLarge,
  clampLimit,
  MAX_PAST_DAYS,
} from '@/lib/coach/validation'

const TODAY = '2026-12-15'
const UUID = '3f2b9c1e-8a4d-4f6b-9c2e-1a2b3c4d5e6f'

describe('coach validation — fechas', () => {
  it('usa hoy por default', () => {
    expect(validateLogDate(undefined, TODAY)).toEqual({ ok: true, value: TODAY })
    expect(validateLogDate('', TODAY)).toEqual({ ok: true, value: TODAY })
  })
  it('rechaza fechas futuras', () => {
    expect(validateLogDate('2026-12-16', TODAY).ok).toBe(false)
  })
  it(`rechaza más de ${MAX_PAST_DAYS} días atrás y acepta el límite`, () => {
    expect(validateLogDate('2026-10-16', TODAY).ok).toBe(true) // 60 días
    expect(validateLogDate('2026-10-15', TODAY).ok).toBe(false) // 61 días
  })
  it('rechaza formatos y fechas de calendario inválidas', () => {
    expect(isISODate('2026-02-30')).toBe(false)
    expect(isISODate('15/12/2026')).toBe(false)
    expect(validateLogDate('2026-13-01', TODAY).ok).toBe(false)
    expect(validateLogDate(20261215, TODAY).ok).toBe(false)
  })
  it('las lecturas aceptan ±1 año', () => {
    expect(validateReadDate('2026-01-01', TODAY).ok).toBe(true)
    expect(validateReadDate('2020-01-01', TODAY).ok).toBe(false)
  })
})

describe('coach validation — tools que escriben', () => {
  it('add_food_log válido normaliza el nombre y la fecha', () => {
    const r = validateAddFoodLog({ meal: 'comida', group_type: 'proteina', quantity: 2, food_name: '  Pollo\u0007 ' }, TODAY)
    expect(r).toEqual({ ok: true, value: { meal: 'comida', group_type: 'proteina', quantity: 2, food_name: 'Pollo', date: TODAY } })
  })
  it('add_food_log rechaza comida, grupo o cantidad inválidos', () => {
    expect(validateAddFoodLog({ meal: 'brunch', group_type: 'proteina', quantity: 1 }, TODAY).ok).toBe(false)
    expect(validateAddFoodLog({ meal: 'cena', group_type: 'dulce', quantity: 1 }, TODAY).ok).toBe(false)
    expect(validateAddFoodLog({ meal: 'cena', group_type: 'fruta', quantity: 0 }, TODAY).ok).toBe(false)
    expect(validateAddFoodLog({ meal: 'cena', group_type: 'fruta', quantity: 25 }, TODAY).ok).toBe(false)
    expect(validateAddFoodLog({ meal: 'cena', group_type: 'fruta', quantity: '2' }, TODAY).ok).toBe(false)
    expect(validateAddFoodLog({ meal: 'cena', group_type: 'fruta', quantity: 1, food_name: 'x'.repeat(121) }, TODAY).ok).toBe(false)
    expect(validateAddFoodLog(null, TODAY).ok).toBe(false)
    expect(validateAddFoodLog(['cena'], TODAY).ok).toBe(false)
  })
  it('delete_food_log exige UUID y solo cuenta confirmed === true', () => {
    expect(validateDeleteFoodLog({ id: 'abc' }).ok).toBe(false)
    expect(validateDeleteFoodLog({ id: "1'; drop table food_logs;--" }).ok).toBe(false)
    expect(validateDeleteFoodLog({ id: UUID })).toEqual({ ok: true, value: { id: UUID, confirmed: false } })
    expect(validateDeleteFoodLog({ id: UUID, confirmed: 'true' })).toEqual({ ok: true, value: { id: UUID, confirmed: false } })
    expect(validateDeleteFoodLog({ id: UUID, confirmed: true })).toEqual({ ok: true, value: { id: UUID, confirmed: true } })
  })
  it('update_session_set exige al menos un campo y reps enteras', () => {
    expect(validateUpdateSessionSet({ set_id: UUID }).ok).toBe(false)
    expect(validateUpdateSessionSet({ set_id: UUID, reps: 8.5 }).ok).toBe(false)
    expect(validateUpdateSessionSet({ set_id: UUID, lbs: -5 }).ok).toBe(false)
    expect(validateUpdateSessionSet({ set_id: UUID, feeling: 'genial' }).ok).toBe(false)
    expect(validateUpdateSessionSet({ set_id: UUID, lbs: 85, reps: 8 })).toEqual({
      ok: true,
      value: { set_id: UUID, updates: { lbs: 85, reps: 8 }, confirmed: false },
    })
  })
  it('add_weight_log acota el rango y redondea', () => {
    expect(validateAddWeightLog({ weight_kg: 10 }, TODAY).ok).toBe(false)
    expect(validateAddWeightLog({ weight_kg: 350 }, TODAY).ok).toBe(false)
    expect(validateAddWeightLog({ weight_kg: 80.456 }, TODAY)).toEqual({
      ok: true,
      value: { weight_kg: 80.46, date: TODAY, notes: null, confirmed: false },
    })
  })
  it('log_habit valida tipos', () => {
    expect(validateLogHabit({ habit_id: UUID, completed: 'yes' }).ok).toBe(false)
    expect(validateLogHabit({ habit_id: UUID, value: 5000 }).ok).toBe(false)
    expect(validateLogHabit({ habit_id: UUID })).toEqual({ ok: true, value: { habit_id: UUID, value: null, completed: true } })
  })
  it('detecta inputs gigantes y acota limits', () => {
    expect(inputTooLarge({ food_name: 'x'.repeat(5000) })).toBe(true)
    expect(inputTooLarge({ meal: 'cena' })).toBe(false)
    expect(clampLimit(1000, 10, 30)).toBe(30)
    expect(clampLimit(-3, 10, 30)).toBe(1)
    expect(clampLimit('5', 10, 30)).toBe(10)
  })
})
