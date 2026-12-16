// lib/fatsecret.ts
//
// Cliente server-side de FatSecret Platform API (OAuth2 client credentials).
// El secreto NUNCA va al móvil: fitkis-mobile consume /api/foods/search.
//
// Notas:
// - FatSecret exige whitelist de IP en su panel (error code 21 si no).
// - region/language (MX/es) es feature Premier: con el plan gratuito se
//   ignora y devuelve el dataset de EE.UU. Se controla con FATSECRET_REGION.

const TOKEN_URL = 'https://oauth.fatsecret.com/connect/token'
const API_URL = 'https://platform.fatsecret.com/rest'

let cachedToken: { value: string; expiresAt: number } | null = null

async function getToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value

  const id = process.env.FATSECRET_CLIENT_ID
  const secret = process.env.FATSECRET_CLIENT_SECRET
  if (!id || !secret) throw new Error('Faltan FATSECRET_CLIENT_ID / FATSECRET_CLIENT_SECRET')

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
    },
    body: 'grant_type=client_credentials&scope=basic',
  })
  const json = await res.json()
  if (!res.ok || !json.access_token) {
    throw new Error(`FatSecret token: ${res.status} ${JSON.stringify(json)}`)
  }
  cachedToken = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 }
  return cachedToken.value
}

export interface FatSecretFood {
  id: string
  name: string
  brand: string | null
  type: 'Generic' | 'Brand'
  // Porción a la que se refieren los macros, tal como la reporta FatSecret
  // ("100g", "1 medium", "1 serving"...).
  serving: string
  calories: number | null
  fat_g: number | null
  carbs_g: number | null
  protein_g: number | null
  url: string
}

// food_description viene como texto:
// "Per 100g - Calories: 165kcal | Fat: 3.57g | Carbs: 0.00g | Protein: 31.02g"
export function parseFoodDescription(desc: string) {
  const serving = desc.match(/^Per\s+(.+?)\s+-/i)?.[1] ?? ''
  const num = (label: string) => {
    const m = desc.match(new RegExp(`${label}:\\s*([\\d.]+)`, 'i'))
    return m ? parseFloat(m[1]) : null
  }
  return {
    serving,
    calories: num('Calories'),
    fat_g: num('Fat'),
    carbs_g: num('Carbs'),
    protein_g: num('Protein'),
  }
}

export async function searchFoods(query: string, maxResults = 20): Promise<FatSecretFood[]> {
  const token = await getToken()
  const params = new URLSearchParams({
    search_expression: query,
    format: 'json',
    max_results: String(maxResults),
  })
  const region = process.env.FATSECRET_REGION
  if (region) {
    params.set('region', region)
    params.set('language', process.env.FATSECRET_LANGUAGE ?? 'es')
  }

  // Código 21 (IP no permitida) llega intermitente mientras FatSecret
  // propaga cambios del whitelist entre sus nodos: reintentamos un par de veces.
  let json: any
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${API_URL}/foods/search/v1?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    json = await res.json()
    if (json.error?.code !== 21) break
  }
  if (json.error) throw new Error(`FatSecret ${json.error.code}: ${json.error.message}`)

  // Con 1 resultado FatSecret devuelve objeto en vez de arreglo.
  const raw = json.foods?.food
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []

  return list.map((f: Record<string, string>) => ({
    id: f.food_id,
    name: f.food_name,
    brand: f.brand_name ?? null,
    type: f.food_type as FatSecretFood['type'],
    url: f.food_url,
    ...parseFoodDescription(f.food_description ?? ''),
  }))
}
