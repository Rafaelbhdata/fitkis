// scripts/staging/lib/seed-data.mjs
//
// Definiciones ESTÁTICAS del seed sintético de staging. Ninguna persona es
// real: nombres inventados, emails en el TLD reservado `.test` (RFC 2606,
// nunca entregables).

export const SEED_DOMAIN = 'fitkis-staging.test'
export const SEED_TAG = 'fitkis-staging-seed'

// ─── Profesionales ──────────────────────────────────────────────────────────
export const PROFESSIONALS = {
  nutri: {
    email: `nutri@${SEED_DOMAIN}`,
    name: 'Dra. Laura Méndez (staging)',
    kind: 'nutricion',
    specialty: 'Nutrición deportiva',
    clinic_name: 'Clínica Staging Nutrición',
    license_number: 'STAGING-0001',
    address: 'Av. Ficticia 123, Col. Prueba, CDMX',
  },
  coach: {
    email: `coach@${SEED_DOMAIN}`,
    name: 'Coach Marco Ruiz (staging)',
    kind: 'entrenamiento',
    specialty: 'Fuerza y running',
    clinic_name: 'Box Staging',
    license_number: null,
    address: null,
  },
}

export const WEEK_SCHEDULE = {
  lun: { enabled: true, start: '09:00', end: '18:00', breaks: [{ start: '14:00', end: '15:00' }] },
  mar: { enabled: true, start: '09:00', end: '18:00', breaks: [] },
  mie: { enabled: true, start: '09:00', end: '18:00', breaks: [] },
  jue: { enabled: true, start: '09:00', end: '18:00', breaks: [] },
  vie: { enabled: true, start: '09:00', end: '15:00', breaks: [] },
  sab: { enabled: false, start: '09:00', end: '14:00', breaks: [] },
  dom: { enabled: false, start: '09:00', end: '14:00', breaks: [] },
}

// ─── Atletas ────────────────────────────────────────────────────────────────
// scenario:
//   independent → sin profesional (motor automático de macros)
//   nutrition   → vinculado a la nutrióloga (dieta prescrita, suplementos prescritos)
//   training    → vinculado al entrenador (rutina prescrita en patient_routines)
//   minor       → 16 años, bandera 'minor' para probar bloqueos de seguridad
export const ATHLETES = {
  ana: {
    scenario: 'independent',
    email: `atleta.independiente@${SEED_DOMAIN}`,
    name: 'Ana Torres',
    sex: 'F', gender: 'Femenino', dob: '1997-03-14',
    height_cm: 165, weight_start: 68.4, weight_end: 67.5, goal_weight_kg: 63,
    diet_type: 'omnivoro', allergies: [],
    template: 'full_body_3d_gym',
    gym: { goal: 'lose_weight', experience: 'returning', days: 3, minutes: 60, equipment: 'full_gym', injuries: [] },
    coach_tone: 'cercano', coach_style: 'equilibrado',
    hydration_target_ml: 2500,
    activity_level: 'moderate', primary_sport: 'fuerza', secondary_sports: ['hiit'],
    goals_secondary: ['energia', 'composicion_corporal'], goal_type: 'bajar_grasa', target_in_days: 90,
    diet: {
      equivalents: { verdura: 4, fruta: 2, carb: 5, leguminosa: 1, proteina: 7, grasa: 5 },
      plan_mode: 'macros', kcal: 1750, protein: 125, carbs: 180, fat: 55, fiber: 25, target_source: 'auto',
    },
    habits: [
      { name: 'Agua', type: 'quantity', target_value: 2, unit: 'litros' },
      { name: 'Meditar', type: 'quantity', target_value: 10, unit: 'minutos' },
      { name: 'Caminar', type: 'quantity', target_value: 8000, unit: 'pasos' },
      { name: 'Lectura', type: 'weekly_frequency', target_value: 3, unit: 'días/semana' },
    ],
    supplements: [
      { name: 'Creatina monohidratada', dose: 5, unit: 'g', schedule_time: '08:00', frequency: 'daily', source: 'self' },
    ],
    cardio: 'hiit',
    adherence: 0.85,
  },
  bruno: {
    scenario: 'nutrition',
    email: `atleta.nutricion@${SEED_DOMAIN}`,
    name: 'Bruno Díaz',
    sex: 'M', gender: 'Masculino', dob: '1991-08-02',
    height_cm: 178, weight_start: 92.0, weight_end: 90.9, goal_weight_kg: 85,
    diet_type: 'omnivoro', allergies: ['nuez'],
    template: 'upper_lower_4d_gym',
    gym: { goal: 'lose_weight', experience: 'intermediate', days: 4, minutes: 75, equipment: 'full_gym', injuries: ['hombro'] },
    coach_tone: 'directo', coach_style: 'estricto',
    hydration_target_ml: 3200,
    activity_level: 'active', primary_sport: 'fuerza', secondary_sports: ['ciclismo'],
    goals_secondary: ['rendimiento'], goal_type: 'bajar_grasa', target_in_days: 120,
    diet: {
      equivalents: { verdura: 5, fruta: 3, carb: 7, leguminosa: 2, proteina: 10, grasa: 6 },
      plan_mode: 'both', kcal: 2300, protein: 175, carbs: 230, fat: 75, fiber: 35, target_source: 'professional',
      prescribed: true,
      active_meals: { desayuno: true, snack1: true, comida: true, snack2: true, cena: true, snack3: false },
    },
    habits: [
      { name: 'Agua', type: 'quantity', target_value: 3, unit: 'litros' },
      { name: 'Sin alcohol', type: 'daily_check', target_value: null, unit: null },
      { name: 'Caminar', type: 'quantity', target_value: 7000, unit: 'pasos' },
    ],
    supplements: [
      { name: 'Omega 3', dose: 1, unit: 'g', schedule_time: '14:00', frequency: 'daily', source: 'professional' },
      { name: 'Vitamina D3', dose: 2000, unit: 'UI', schedule_time: '08:00', frequency: 'daily', source: 'professional' },
    ],
    cardio: 'bike',
    adherence: 0.75,
  },
  carla: {
    scenario: 'training',
    email: `atleta.entrenador@${SEED_DOMAIN}`,
    name: 'Carla Gómez',
    sex: 'F', gender: 'Femenino', dob: '2000-11-21',
    height_cm: 168, weight_start: 58.2, weight_end: 58.4, goal_weight_kg: 58,
    diet_type: 'pescetariano', allergies: [],
    template: 'strength_3d_gym',
    gym: { goal: 'strength', experience: 'intermediate', days: 3, minutes: 60, equipment: 'full_gym', injuries: [] },
    coach_tone: 'academico', coach_style: 'animador',
    hydration_target_ml: 2800,
    activity_level: 'very_active', primary_sport: 'running', secondary_sports: ['fuerza'],
    goals_secondary: ['medio_maraton'], goal_type: 'rendimiento', target_in_days: 70,
    diet: {
      equivalents: { verdura: 4, fruta: 3, carb: 8, leguminosa: 2, proteina: 7, grasa: 5 },
      plan_mode: null, target_source: null,
    },
    habits: [
      { name: 'Agua', type: 'quantity', target_value: 2.5, unit: 'litros' },
      { name: 'Movilidad', type: 'daily_check', target_value: null, unit: null },
      { name: 'Estiramiento', type: 'daily_check', target_value: null, unit: null },
      { name: 'Lectura', type: 'weekly_frequency', target_value: 4, unit: 'días/semana' },
    ],
    supplements: [
      { name: 'Creatina monohidratada', dose: 3, unit: 'g', schedule_time: '07:30', frequency: 'training_days', days_of_week: [1, 3, 5], source: 'self' },
      { name: 'Cafeína', dose: 100, unit: 'mg', schedule_time: null, frequency: 'as_needed', source: 'self' },
    ],
    cardio: 'run',
    adherence: 0.9,
  },
  diego: {
    scenario: 'minor',
    email: `atleta.menor@${SEED_DOMAIN}`,
    name: 'Diego Ramírez',
    sex: 'M', gender: 'Masculino', dob: null, // se calcula: 16 años al día de hoy
    age_years: 16,
    height_cm: 172, weight_start: 61.0, weight_end: 61.4, goal_weight_kg: null,
    diet_type: 'omnivoro', allergies: ['lactosa'],
    template: 'full_body_3d_bw',
    gym: { goal: 'maintain', experience: 'new', days: 3, minutes: 45, equipment: 'bodyweight', injuries: [] },
    coach_tone: 'cercano', coach_style: 'animador',
    hydration_target_ml: null, // sin meta: "no inventar"
    activity_level: 'active', primary_sport: 'natación', secondary_sports: [],
    goals_secondary: [], goal_type: 'mantenimiento', target_in_days: null,
    diet: {
      equivalents: { verdura: 4, fruta: 3, carb: 7, leguminosa: 1, proteina: 6, grasa: 5 },
      plan_mode: null, target_source: null, // nada de déficit calórico para un menor
    },
    habits: [
      { name: 'Agua', type: 'quantity', target_value: 2, unit: 'litros' },
      { name: 'Estiramiento', type: 'daily_check', target_value: null, unit: null },
      { name: 'Sin redes', type: 'daily_check', target_value: null, unit: null },
    ],
    supplements: [],
    cardio: 'swim',
    adherence: 0.7,
    safety_flags: ['minor'],
  },
}

// ─── Alimentos ──────────────────────────────────────────────────────────────
// Se buscan por nombre EXACTO en food_equivalents (catálogo SMAE copiado de
// prod). Si no están, se usa el respaldo (mismo formato que el catálogo).
export const FOODS = {
  tortilla: { names: ['Tortilla de maíz'], fb: { portion: '1 pieza', weight_g: 30, carb: 1 } },
  pollo: { names: ['Pechuga de pollo sin piel asada'], fb: { portion: '30 gramos', weight_g: 30, proteina: 1 } },
  arroz: { names: ['Arroz cocido'], fb: { portion: '1/4 taza', weight_g: 47, carb: 1 } },
  frijol: { names: ['Frijoles enteros enlatados'], fb: { portion: '1/2 taza', weight_g: 128, leguminosa: 1 } },
  aguacate: { names: ['Aguacate mediano'], fb: { portion: '1/3 pieza', weight_g: 31, grasa: 1 } },
  brocoli: { names: ['Brócoli cocido'], fb: { portion: '1/2 taza', weight_g: 92, verdura: 1 } },
  pan: { names: ['Pan integral'], fb: { portion: '1 reb', weight_g: 25, carb: 1 } },
  salmon: { names: ['Salmón fresco'], fb: { portion: '30 gramos', weight_g: 30, proteina: 1 } },
  nopal: { names: ['Nopal crudo'], fb: { portion: '2 pieza', weight_g: 134, verdura: 1 } },
  panela: { names: ['Queso Panela'], fb: { portion: '40 gramos', weight_g: 40, proteina: 1 } },
  leche: { names: ['Leche descremada'], fb: { portion: '1 taza', weight_g: 245, proteina: 1 } },
  espinaca: { names: ['Espinaca cocida'], fb: { portion: '1/2 taza', weight_g: 90, verdura: 1 } },
  pasta: { names: ['Pasta cocida'], fb: { portion: '1/2 taza', weight_g: 60, carb: 1 } },
  jitomate: { names: ['Jitomate bola'], fb: { portion: '1 pieza', weight_g: 108, verdura: 1 } },
  pepino: { names: ['Pepino con cáscara rebanado'], fb: { portion: '1 taza', weight_g: 104, verdura: 1 } },
  lenteja: { names: ['Lenteja cocida'], fb: { portion: '1/2 taza', weight_g: 99, leguminosa: 1 } },
  res: { names: ['Carne de res (promedio)'], fb: { portion: '30 gramos', weight_g: 30, proteina: 1 } },
  pavo: { names: ['Jamón de pavo'], fb: { portion: '2 reb', weight_g: 42, proteina: 1 } },
  cacahuate: { names: ['Cacahuate tostado'], fb: { portion: '13 pieza', weight_g: 12, proteina: 1, grasa: 1 } },
  aceite: { names: ['Aceite de oliva'], fb: { portion: '1 cdita', weight_g: 5, grasa: 1 } },
  mango: { names: ['Mango picado'], fb: { portion: '1 taza', weight_g: 165, fruta: 1 } },
  papaya: { names: ['Papaya Hawaiana'], fb: { portion: '1/2 pieza chica', weight_g: 114, fruta: 1 } },
  naranja: { names: ['Gajos de naranja'], fb: { portion: '1 taza', weight_g: 150, fruta: 1 } },
  manzana: { names: ['Manzana Granny'], fb: { portion: '1/2 pieza', weight_g: 71, fruta: 1 } },
  camote: { names: ['Camote amarillo'], fb: { portion: '1/3 taza', weight_g: 54, carb: 1 } },
  granola: { names: ['Granola baja en grasa'], fb: { portion: '3 cda', weight_g: 18, carb: 1 } },
}

// Alimentos con macros "reales" (etiqueta/base de datos/IA). eq = equivalentes
// estimados que se escriben en food_logs (la app publicada solo lee esos).
export const LABELLED_FOODS = {
  yogurt_griego: {
    name: 'Yogurt griego natural 0% (170 g)', source: 'barcode', estimation_method: 'label', external_id: '7501000000001',
    grams: 170, serving_label: '1 envase', kcal: 100, protein_g: 18, carbs_g: 6, fat_g: 0, fiber_g: 0, eq: { proteina: 2 },
  },
  barra_proteina: {
    name: 'Barra de proteína sabor chocolate', source: 'barcode', estimation_method: 'label', external_id: '7501000000002',
    grams: 60, serving_label: '1 barra', kcal: 210, protein_g: 20, carbs_g: 22, fat_g: 7, fiber_g: 3, eq: { carb: 1, proteina: 2, grasa: 1 },
  },
  avena_fs: {
    name: 'Oatmeal, cooked with water', source: 'fatsecret', estimation_method: 'database', external_id: 'fs-staging-4321',
    grams: 234, serving_label: '1 cup', kcal: 166, protein_g: 5.9, carbs_g: 28, fat_g: 3.6, fiber_g: 4, eq: { carb: 2 },
  },
  tacos_ia: {
    name: 'Tacos de pollo con guacamole (foto)', source: 'plate_ai', estimation_method: 'ai_estimate', external_id: null,
    grams: null, serving_label: '3 tacos', kcal: 520, protein_g: 38, carbs_g: 52, fat_g: 16, fiber_g: 6, eq: { verdura: 1, carb: 3, proteina: 4, grasa: 1 },
  },
  batido: {
    name: 'Batido de proteína whey + plátano', source: 'manual', estimation_method: 'user', external_id: null,
    grams: null, serving_label: '1 vaso', kcal: 260, protein_g: 27, carbs_g: 30, fat_g: 3, fiber_g: 2, eq: { fruta: 1, proteina: 3 },
  },
}

// Comidas tipo. [clave de FOODS o LABELLED_FOODS, porciones]
export const MEAL_TEMPLATES = {
  desayuno: [
    [['tortilla', 2], ['panela', 1], ['frijol', 0.5], ['jitomate', 1]],
    [['avena_fs', 1], ['mango', 1], ['leche', 1]],
    [['pan', 2], ['pavo', 1], ['aguacate', 1], ['naranja', 1]],
    [['yogurt_griego', 1], ['granola', 1], ['papaya', 1]],
  ],
  snack1: [[['manzana', 2]], [['cacahuate', 1], ['naranja', 1]], [['barra_proteina', 1]]],
  comida: [
    [['pollo', 4], ['arroz', 2], ['brocoli', 2], ['aceite', 1], ['frijol', 1]],
    [['res', 4], ['tortilla', 3], ['nopal', 1], ['aguacate', 1], ['lenteja', 1]],
    [['salmon', 4], ['camote', 2], ['espinaca', 2], ['aceite', 1]],
    [['tacos_ia', 1]],
  ],
  snack2: [[['batido', 1]], [['papaya', 1], ['cacahuate', 1]], [['yogurt_griego', 1]]],
  cena: [
    [['pan', 2], ['panela', 2], ['pepino', 1], ['aguacate', 1]],
    [['pasta', 2], ['pollo', 3], ['jitomate', 1], ['aceite', 1]],
    [['tortilla', 2], ['pavo', 2], ['espinaca', 1]],
  ],
}

// SMAE (aprox. por equivalente) para las filas de origen 'smae'.
export const SMAE_MACROS = {
  verdura: { kcal: 25, p: 2, c: 4, f: 0 },
  fruta: { kcal: 60, p: 0, c: 15, f: 0 },
  carb: { kcal: 70, p: 2, c: 15, f: 0 },
  leguminosa: { kcal: 120, p: 8, c: 20, f: 1 },
  proteina: { kcal: 75, p: 7, c: 0, f: 5 },
  grasa: { kcal: 45, p: 0, c: 0, f: 5 },
}
export const GROUPS = ['verdura', 'fruta', 'carb', 'leguminosa', 'proteina', 'grasa']

// ─── Textos ─────────────────────────────────────────────────────────────────
export const JOURNAL_TEXTS = {
  morning: [
    'Desperté con buena energía. Hoy quiero enfocarme en comer a mis horas.',
    'Dormí poco por trabajo. Voy a priorizar una caminata ligera y acostarme temprano.',
    'Me siento motivada para el entrenamiento de hoy. Llevo la comida preparada.',
  ],
  evening: [
    'Buen día en general. Me costó el snack de la tarde, llegué con mucha hambre a la cena.',
    'Entrené pesado y me siento cansado pero bien. Mañana toca descanso activo.',
    'Día estresante; aun así cumplí con el agua y la caminata.',
  ],
  free: [
    'Reflexión de la semana: noto que duermo mejor cuando no uso el celular en la cama.',
    'Quiero preguntarle a mi profesional cómo ajustar las porciones los fines de semana.',
  ],
}
export const JOURNAL_QUESTIONS = [
  '¿Qué te dio energía hoy?',
  '¿Qué harías distinto mañana?',
  '¿Por qué estás agradecido hoy?',
  '¿Cómo te sentiste en tu entrenamiento?',
  '¿Qué comida disfrutaste más?',
  '¿Qué te generó estrés y cómo lo manejaste?',
]
export const CHECKIN_NOTES = [
  'Piernas cargadas por la sesión de ayer.',
  'Mucho trabajo, poco tiempo para comer bien.',
  'Me sentí muy bien, sin dolores.',
  'Dormí mal por calor.',
]
