import {
  DEFAULT_CORS_ALLOWED_ORIGINS,
  CORS_ALLOW_HEADERS,
  CORS_ALLOW_METHODS,
  decideCors,
  getAllowedOrigins,
  isAllowedOrigin,
  isApiPath,
  normalizeOrigin,
} from '@/lib/cors'

const PREVIEW = 'https://fitkis-mobile.expo.app'

describe('lib/cors — lista de orígenes', () => {
  it('por defecto solo permite la web de fitkis-mobile', () => {
    expect(DEFAULT_CORS_ALLOWED_ORIGINS).toEqual([PREVIEW])
    expect([...getAllowedOrigins('')]).toEqual([PREVIEW])
    expect([...getAllowedOrigins(undefined)]).toEqual([PREVIEW])
  })

  it('CORS_ALLOWED_ORIGINS agrega orígenes exactos separados por coma', () => {
    const set = getAllowedOrigins(' https://a.example.com , http://localhost:8081 ')
    expect(set.has(PREVIEW)).toBe(true)
    expect(set.has('https://a.example.com')).toBe(true)
    expect(set.has('http://localhost:8081')).toBe(true)
    expect(set.size).toBe(3)
  })

  it('ignora comodines, null, rutas, query y esquemas no http(s)', () => {
    const set = getAllowedOrigins('*,null,https://*.expo.app,https://x.com/path,https://y.com?q=1,ftp://z.com,javascript:alert(1),,  ')
    expect([...set]).toEqual([PREVIEW])
  })

  it('normalizeOrigin acepta barra final y rechaza puertos por defecto explícitos', () => {
    expect(normalizeOrigin('https://fitkis-mobile.expo.app/')).toBe(PREVIEW)
    expect(normalizeOrigin('https://fitkis-mobile.expo.app:443')).toBeNull()
    expect(normalizeOrigin('https://user:pw@fitkis-mobile.expo.app')).toBeNull()
    expect(normalizeOrigin(null)).toBeNull()
  })
})

describe('lib/cors — coincidencia de Origin', () => {
  const allowed = getAllowedOrigins('')

  it('acepta el origen exacto', () => {
    expect(isAllowedOrigin(PREVIEW, allowed)).toBe(true)
  })

  it('rechaza orígenes parecidos o derivados', () => {
    for (const o of [
      'https://fitkis-mobile.expo.app.evil.com',
      'https://evil-fitkis-mobile.expo.app',
      'https://fitkis-mobile--abc123.expo.app',
      'http://fitkis-mobile.expo.app',
      'https://fitkis-mobile.expo.app/',
      'https://FITKIS-MOBILE.expo.app',
      'https://fitkis.vercel.app',
      'null',
      '',
    ]) {
      expect(isAllowedOrigin(o, allowed)).toBe(false)
    }
    expect(isAllowedOrigin(null, allowed)).toBe(false)
    expect(isAllowedOrigin(undefined, allowed)).toBe(false)
  })

  it('isApiPath solo cubre /api y /api/*', () => {
    expect(isApiPath('/api')).toBe(true)
    expect(isApiPath('/api/chat')).toBe(true)
    expect(isApiPath('/apiary')).toBe(false)
    expect(isApiPath('/clinic')).toBe(false)
    expect(isApiPath('/')).toBe(false)
  })
})

describe('lib/cors — decideCors (lo que hace el middleware)', () => {
  const allowed = getAllowedOrigins('')

  it('preflight de un origen permitido → 204 con headers acotados, sin credentials', () => {
    const d = decideCors({ method: 'OPTIONS', pathname: '/api/chat', origin: PREVIEW }, allowed)
    expect(d.kind).toBe('preflight')
    if (d.kind !== 'preflight') return
    expect(d.headers).toEqual({
      'Access-Control-Allow-Origin': PREVIEW,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
      'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
      'Access-Control-Max-Age': '600',
    })
    expect(Object.keys(d.headers)).not.toContain('Access-Control-Allow-Credentials')
    expect(CORS_ALLOW_HEADERS).toBe('Authorization, Content-Type')
  })

  it('petición real de un origen permitido → solo Allow-Origin exacto + Vary', () => {
    for (const method of ['GET', 'POST', 'post']) {
      const d = decideCors({ method, pathname: '/api/foods/search', origin: PREVIEW }, allowed)
      expect(d).toEqual({
        kind: 'response',
        headers: { 'Access-Control-Allow-Origin': PREVIEW, Vary: 'Origin' },
      })
    }
  })

  it('sin Origin (app nativa) no cambia nada', () => {
    expect(decideCors({ method: 'POST', pathname: '/api/chat', origin: null }, allowed)).toEqual({ kind: 'none' })
    expect(decideCors({ method: 'OPTIONS', pathname: '/api/chat', origin: null }, allowed)).toEqual({ kind: 'none' })
  })

  it('mismo origen (portal) u origen ajeno no reciben CORS', () => {
    for (const origin of ['https://fitkis.vercel.app', 'https://fitkis.com', 'https://evil.example.com']) {
      expect(decideCors({ method: 'OPTIONS', pathname: '/api/chat', origin }, allowed)).toEqual({ kind: 'none' })
      expect(decideCors({ method: 'POST', pathname: '/api/chat', origin }, allowed)).toEqual({ kind: 'none' })
    }
  })

  it('rutas fuera de /api no reciben CORS aunque el origen esté permitido', () => {
    for (const pathname of ['/clinic', '/login', '/', '/agendar/x']) {
      expect(decideCors({ method: 'OPTIONS', pathname, origin: PREVIEW }, allowed)).toEqual({ kind: 'none' })
      expect(decideCors({ method: 'GET', pathname, origin: PREVIEW }, allowed)).toEqual({ kind: 'none' })
    }
  })

  it('usa CORS_ALLOWED_ORIGINS cuando se pasa por entorno', () => {
    const custom = getAllowedOrigins('https://staging-app.example.com')
    const d = decideCors({ method: 'OPTIONS', pathname: '/api/chat', origin: 'https://staging-app.example.com' }, custom)
    expect(d.kind).toBe('preflight')
  })
})
