import {
  searchFoods,
  FatSecretError,
  classifyFatSecretError,
  fatSecretErrorResponse,
  parseFoodDescription,
} from '@/lib/fatsecret'

describe('FatSecret — opcional y tolerante', () => {
  const saved = { id: process.env.FATSECRET_CLIENT_ID, secret: process.env.FATSECRET_CLIENT_SECRET }
  afterEach(() => {
    process.env.FATSECRET_CLIENT_ID = saved.id
    process.env.FATSECRET_CLIENT_SECRET = saved.secret
  })

  it('sin credenciales lanza not_configured sin tocar la red', async () => {
    delete process.env.FATSECRET_CLIENT_ID
    delete process.env.FATSECRET_CLIENT_SECRET
    const fetchSpy = jest.fn()
    const original = global.fetch
    global.fetch = fetchSpy as unknown as typeof fetch
    try {
      await expect(searchFoods('pollo')).rejects.toMatchObject({ kind: 'not_configured' })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      global.fetch = original
    }
  })

  it('clasifica errores del proveedor', () => {
    expect(classifyFatSecretError({ code: 21, message: 'Invalid IP' }).kind).toBe('ip_not_allowed')
    expect(classifyFatSecretError({ code: 13, message: 'Invalid token' }).kind).toBe('auth')
    expect(classifyFatSecretError({ code: 108, message: 'otro' }).kind).toBe('upstream')
  })

  it('nunca responde 500 genérico: 503 / 504 / 502 con code', () => {
    expect(fatSecretErrorResponse(new FatSecretError('not_configured', 'x'))).toMatchObject({ status: 503, body: { code: 'fatsecret_not_configured' } })
    expect(fatSecretErrorResponse(new FatSecretError('ip_not_allowed', 'x'))).toMatchObject({ status: 503, body: { code: 'fatsecret_ip_not_allowed' } })
    expect(fatSecretErrorResponse(new FatSecretError('auth', 'x'))).toMatchObject({ status: 503 })
    expect(fatSecretErrorResponse(new FatSecretError('timeout', 'x'))).toMatchObject({ status: 504 })
    expect(fatSecretErrorResponse(new Error('boom'))).toMatchObject({ status: 502, body: { code: 'fatsecret_upstream' } })
    for (const kind of ['not_configured', 'ip_not_allowed', 'auth', 'timeout', 'upstream'] as const) {
      expect(fatSecretErrorResponse(new FatSecretError(kind, 'x')).status).not.toBe(500)
    }
  })

  it('parsea la descripción de macros', () => {
    expect(parseFoodDescription('Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g')).toEqual({
      serving: '100g', calories: 165, fat_g: 3.57, carbs_g: 0, protein_g: 31.02,
    })
    expect(parseFoodDescription('')).toEqual({ serving: '', calories: null, fat_g: null, carbs_g: null, protein_g: null })
  })
})
