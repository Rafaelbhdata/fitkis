# ATHLETE 360 — Auditoría técnica y funcional (estado real del código)

**Fecha:** 15-dic-2026 · **Alcance:** `fitkis-mobile` (app del atleta, iOS en App Store) + `fitkis` (Next.js: portal profesional + API `/api/*` que consume el móvil) + BD Supabase compartida.
**Método:** lectura de código, `tsc`, `npm test`, `expo install --check`, consultas de **solo lectura** a la BD (conteos, existencia de tablas/columnas) y la app corrida en **modo web** (`expo start --web`) con capturas de Inicio, Gym, Tu plato y Hábitos. **No se corrió en un iPhone ni en simulador** (el entorno es Windows; Expo Go de la tienda es SDK 58 y el proyecto es SDK 54, no abre). Nada se borró ni se commiteó.

---

## 1. Executive summary

- **La base es aprovechable.** Hay una app real en producción con ~25k líneas de TS, auth, onboarding de 10 pasos, nutrición por equivalentes SMAE, tracker de gym, hábitos, journal, peso/InBody con IA, coach IA con 17 tools que escriben en la BD, foto de plato con IA, escáner de códigos, push, y un portal profesional con agenda, invitaciones y prescripción de dieta. **TypeScript compila limpio en ambos repos** y los tests del web pasan (71/71).
- **El producto no es todavía "Athlete 360".** Sueño, recuperación, estrés, energía, suplementos e hidratación existen **solo como hábitos sí/no o cantidad**. No hay macros reales guardados, micronutrientes, periodización, running/HIIT ni wearables más allá de pasos en iOS.
- **Uso real bajo:** 39 perfiles, **~10 usuarios activos** en comida en los últimos 7 días, **3 sesiones de gym en toda la historia** (la última en julio), 14 llamadas de IA registradas desde mayo. Migrar es poco riesgoso en volumen, pero la app sigue en App Store con esos usuarios.
- **Tres bugs de fondo** hacen que módulos se vean completos pero no funcionen bien: el progreso de gym ignora los datos reales, los recordatorios de gym usan un calendario fijo, y el IMC usa una estatura fija de 163 cm. Hay una **hipótesis fuerte** de que guardar sesiones falla para rutinas que no son Upper/Lower por un CHECK viejo en la BD; está sin verificar.
- **El look premium se cae por la base, no por las pantallas:**
  - No se cargan fuentes (`Times New Roman` del sistema; en Android ni existe).
  - Hay 327 tamaños de texto arbitrarios y 604 colores hex en línea.
  - Conviven emojis con iconos de línea en ~21 archivos.
  - No hay sistema de componentes (`Button` y `Card` casi no se usan).
- **La restricción operativa más importante para "esta noche": las OTA están apagadas** (`checkAutomatically: "NEVER"` por un crash de expo-updates@29 en iOS 26.3.1). **Cada cambio requiere build de EAS más TestFlight**, y para App Store, revisión de Apple. No hay CI/CD.
- **Recomendación:** esta noche, **cimientos + rediseño de las 4 pestañas + bugs críticos + macros reales + build a TestFlight**. Los pilares nuevos (sueño/recuperación con wearables, periodización, running) se diseñan esta noche pero **no se construyen enteros**.

---

## 2. Current architecture

### Móvil — `fitkis-mobile`
- **Stack:** Expo SDK **54** (`expo` 54.0.34), React Native 0.81.5, React 19.1, expo-router 6 (typed routes), NativeWind 4.2 / Tailwind 3.4, TypeScript 5.9 strict, `newArchEnabled: true`, Hermes por default.
- **UI:** reanimated 4.1 (usado en 3 archivos), react-native-svg, lucide-react-native, gesture-handler.
- **Nativo:** HealthKit (`@kingstinct/react-native-healthkit` + nitro-modules, solo pasos), expo-camera (barcode), image-picker/manipulator, media-library, notifications, secure-store, haptics, keep-awake, expo-updates.
- **Estructura:** `app/(auth)`, `app/onboarding` (11 pantallas), `app/(app)` (dashboard, coach, food, gym, habits, journal, weight, settings, practitioner); `components/<dominio>`; `lib/` (clientes, 10 hooks, lógica de dominio); `types/index.ts`.
- **Backend que consume:**
  - Supabase directo: **25 tablas**, vía `lib/supabase.ts` con sesión en SecureStore.
  - **16 endpoints** del web, vía `lib/api-client.ts` (`apiFetch` con Bearer JWT y refresh ante un 401). `BASE_URL` = `https://fitkis.vercel.app`.
  - Hay inconsistencia de dominios: `fitkis.com` / `fitkis.app` / `fitkis.vercel.app`.
- **Build / distribución (`app.json`, `app.config.ts`, `eas.json`):**
  - Bundle `com.fitkis.app`, versión 1.0.0; el buildNumber es remoto en EAS (el último aprobado fue el #27).
  - Perfiles `development` / `preview` / `production`, con `autoIncrement`.
  - `submit` configurado para iOS (ascAppId presente). Android apunta a un JSON de cuenta de servicio que no existe.
  - `runtimeVersion` con policy `appVersion`. OTA desactivadas (`app/_layout.tsx:3`).
- **Calidad:** `tsc --noEmit` da **0 errores**. **0 tests, sin runner.** Sin CI. `expo install --check` marca 5 paquetes desfasados dentro de SDK 54 (incluye `expo-updates` 29.0.17 → 29.0.20, que vale revisar por el crash de OTA).

### Web / API — `fitkis`
- **Stack:** Next.js 14 App Router + TypeScript + Tailwind + Supabase (Postgres + Auth + RLS), deploy en Vercel por integración Git (inferido; no hay `vercel.json`).
- **39 route handlers** en `app/api/**`. Auth vía `lib/api-auth.ts` (cookie o Bearer). Rutas de profesional vía `getAuthedPractitioner`. Rutas internas con `SYNC_SECRET`.
- **IA (Anthropic):**
  - `/api/chat`: `claude-sonnet-4-6` con fallback a Haiku 4.5, 17 tools (5 escriben), prompt caching en tools, **sin streaming**, loop de tool_use **sin límite de iteraciones**.
  - `plate-analysis`, `inbody-analysis`, `barcode-ai-estimate`: Sonnet 4.6.
  - `daily-quote`, `dashboard-greeting`, `exercises/translate`: Haiku.
  - Caps mensuales por función en `lib/ai-caps.ts`; si la consulta falla, dejan pasar ("fail-open"). Log en `ai_usage_logs`.
- **Integraciones:**
  - Resend (correo) y Expo Push (`lib/push.ts`).
  - Google Calendar OAuth (freebusy y events; la escritura está apagada por flag).
  - RapidAPI ExerciseDB (catálogo de 1,394 ejercicios) y Open Food Facts (con `barcode_cache`).
  - **FatSecret** (`lib/fatsecret.ts`, `app/api/foods/search`). Se agregó hoy y **no está commiteado ni desplegado**.
- **Calidad:** `npm test` da **8/8 suites, 71/71**. `tsc` sin errores. No existe config de ESLint (`npm run lint` nunca ha corrido). `npm run build` no se corrió en esta auditoría.

---

## 3. Feature inventory

Leyenda: ✅ funcional · 🟡 parcial · 🎨 visual sin lógica real · 🧪 datos simulados o hardcodeados · ❌ roto · ⬜ no implementado

| Área | Estado | Evidencia y detalle |
|---|---|---|
| Autenticación (login) | ✅ | `app/(auth)/login.tsx`. Bloquea cuentas de profesional. |
| Registro | 🟡 | La pantalla existe (`register.tsx`), pero nada enlaza a ella: el registro es solo por invitación desde el commit `332508f`. |
| Reset de contraseña | ❌ (probable) | `reset-password.tsx:21` lee tokens de los query params, pero Supabase los manda en el fragment `#`. Además el AuthGate (`app/_layout.tsx:40`) redirige al dashboard antes de que el usuario cambie la contraseña. No verificado en dispositivo. |
| Invitación por profesional | ✅ (sin prueba en dispositivo) | `usePendingInvitations`, `onboarding/invitation-welcome.tsx`, `/api/invitations*`. |
| Onboarding | ✅ | 10 pasos con datos reales (`user_profiles`, `weight_logs`, `diet_configs`, `habits`, pesos iniciales). |
| Perfil | ✅ | `settings/index.tsx`, `ProfileSection`. |
| Evaluación inicial | ⬜ | Solo son las preguntas del onboarding. No hay antropometría, historia clínica, PAR-Q ni tests de fuerza o cardio. |
| Dashboard | 🟡 | `dashboard.tsx` (1,067 líneas, 9 queries). Saluda con el prefijo del email aunque lee `display_name`. La "racha" son días desde el registro. El % del plato excluye grasa. En la captura, la tarjeta "Tu plato" mostraba 0 con comidas registradas. No hay estado de error. |
| Nutrición por equivalentes | ✅ | Presupuesto desde `diet_configs` (versionado y prescrito por la profesional), por comida. |
| Macros | 🧪 | **Agregado hoy en la demo:** `lib/macros.ts` y `PlateSummary.tsx` **estiman** kcal/P/C/G desde equivalentes con promedios SMAE fijos. **No hay macros reales guardados** y la UI no dice "estimado". La vista arranca en macros por default sin que lo decida la profesional. |
| Registro de alimentos | 🟡 | `food_logs` guarda solo `group_type` + `quantity` + `food_name`. No hay gramos ni macros. Un alimento se parte en varias filas. |
| Búsqueda SMAE | ✅ (ineficiente) | Descarga las 2,637 filas en cada vez que se entra a la pestaña (`food/index.tsx:134`). |
| Búsqueda FatSecret | 🟡 / ❌ en producción | Agregado hoy. Funciona en local; **en producción da 404** porque el endpoint no está desplegado. Plan gratuito: datos de EE. UU. en inglés. La whitelist de IP no es compatible con Vercel. Al guardar se descartan los macros reales. |
| Foto de plato con IA | ✅ (Pro) | `food/_plate-photo.tsx` → `/api/plate-analysis`. |
| Código de barras | ✅ | Open Food Facts con respaldo por IA. |
| Favoritos | ✅ | `FavoritesCarousel` no se usa (código muerto). |
| Hidratación | 🟡 | Solo como hábito "Agua" de tipo cantidad. Sin metas por peso, entrenamiento o clima. |
| Suplementación | 🟡 | Solo como hábitos sí/no (`lib/habit-catalog.ts:65`). Sin dosis, horario ni stock. |
| Sueño | 🟡 | Solo hábitos sí/no ("Dormir 8h"). Sin horas, calidad ni HealthKit Sleep. |
| Recuperación / estrés / energía | ⬜ | — |
| Pasos | 🟡 | HealthKit solo en iOS y solo pasos, volcados a un hábito. Sin tabla propia. Android: nada. Muestra texto de debug en producción (`HealthConnectSection:126`). |
| Tracker de gym | 🟡 | `gym/session/[id].tsx` (1,282 líneas): series, reps, lbs, sensación, timer, borrador local. El insert de sets no revisa errores ni es transaccional (`:720`). **Hipótesis:** el CHECK `gym_sessions.routine_type` (migración 001) solo acepta upper/lower y rompería las rutinas nuevas (`fb_a`, etc.). Hay que verificarlo con SQL. |
| Sustituciones de ejercicio | 🎨 | `substitutions: []` hardcodeado (`session/[id].tsx:98`). La hoja solo muestra una opción. |
| Progresión +5 lbs | ❌ | `checkProgression` (`:550`) no ordena por fecha de sesión, así que compara sesiones arbitrarias. |
| Generación de rutinas con IA | 🟡 | `/api/coach/onboard` **elige** una plantilla de `routine_blueprints` (12) y sugiere pesos; no genera un programa. No se puede regenerar. |
| Rutina prescrita por profesional | 🟡 | Tablas `patient_routines*` (0 filas), `lib/routine-source.ts`, editor en el portal. **Sin commitear.** La UI no indica que la rutina viene prescrita. |
| Historial de gym | ✅ | Muestra etiquetas crudas (`fb_a`) para rutinas nuevas. |
| Progreso por ejercicio | ❌ | `gym/progress.tsx:28` usa IDs viejos de la constante `ROUTINES`; los datos reales no aparecen. |
| Running / HIIT / conditioning | ⬜ | El cardio solo se guarda como minutos y velocidad dentro de una sesión de pesas. |
| Periodización | ⬜ | — |
| Hábitos | ✅ (con bug) | 3 tipos con widgets. Si el usuario no tiene hábitos activos, **vuelve a sembrar Agua/Lectura/Creatina** (`habits/index.tsx:76`). |
| Journal | ✅ | Texto libre + preguntas rotativas fijas. Solo se llega desde el dashboard. |
| Peso / composición / InBody | 🟡 / 🧪 | Funcional con InBody por IA, pero el IMC del formulario usa **163 cm fijos** (`WeightFormSheet:196`, `lib/weight.ts:99`, `USER_PROFILE` en `lib/constants.ts`). |
| Fotos de progreso | ✅ | Con comparación. |
| Coach IA | 🟡 | El servidor es potente (17 tools), pero sin streaming, el historial se pierde al salir (solo vive en memoria), los atajos están hardcodeados y solo se llega desde el dashboard. |
| Automatización | 🟡 | Solo notificaciones locales programadas y saludo de IA diario. No hay ajustes automáticos de plan. |
| Gestión profesional | ✅ (web) | Portal: pacientes, agenda con booking público, notas, biblioteca, reportes PDF, prescripción SMAE, invitaciones y push. Tipo entrenador sin commitear. |
| Notificaciones | 🟡 / 🧪 | Las locales funcionan y el push token se registra. **El recordatorio de gym usa un calendario Upper/Lower fijo** (`lib/notifications.ts:255`, `notification-content.ts:15`). |
| Tier Pro/Lite y paywall | 🎨 | Hay gating, pero **sin compra in-app**. Los 39 usuarios están en `pro`. `useTier` asume Pro mientras carga. Riesgo con la guía 3.1.3 de App Store. |
| Pagos | ⬜ | — |

---

## 4. Screen inventory

Navegación: 4 tabs en `components/ui/FloatingTabBar.tsx` (Hoy, Gym, Tu plato, Hábitos). Las otras 12 rutas tienen `href:null` (`app/(app)/_layout.tsx:142`). **Coach, Journal, Peso y Ajustes solo se abren desde tarjetas del dashboard o el avatar.**

| Ruta | Archivo (líneas) | Datos | Acceso |
|---|---|---|---|
| `/(auth)/login` · `register` · `reset-password` | 136 · 192 · 157 | Supabase Auth | AuthGate · sin puerta · link en login |
| `/onboarding/*` (welcome → done) | 36–785 | `user_profiles`, `weight_logs`, `diet_configs`, `habits`, `/api/coach/onboard` | Gate de onboarding |
| `/onboarding/invitation-welcome` | 225 | `/api/invitations` | Invitación pendiente |
| `/dashboard` | **1,067** | 9 fuentes + saludo de IA + HealthKit | Tab |
| `/gym` · `/gym/session/[id]` · `/gym/history` · `/gym/progress` | 696 · **1,282** · 149 · 162 | `useUserRoutine`, `gym_sessions`, `session_sets`, `user_exercise_weights` | Tab y links |
| `/food` · `/food/favorites` · `/food/_barcode` · `/food/_plate-photo` | 687 · 272 · 100 · 391 | `food_logs`, `food_equivalents`, `diet_configs`, APIs | Tab y acciones rápidas |
| `/habits` · `/habits/progress` | 485 · 363 | `habits`, `habit_logs`, `/api/daily-quote` | Tab |
| `/weight` | 860 | `weight_logs`, `progress_photos`, storage, `/api/inbody-analysis` | Solo desde el dashboard |
| `/coach` | 262 | `/api/chat` | Solo desde el dashboard |
| `/journal` | 342 | `journal_entries` | Solo desde el dashboard |
| `/settings` | 420 | perfil, dieta, eliminar cuenta, desvincular | Solo desde el avatar |
| `/practitioner/agendar/[id]` | 593 | `/api/available-slots`, `/api/book-appointment` | Tarjeta "Mi nutrióloga" |

**Portal web** (`app/(clinic)/clinic/*`): lista de pacientes, detalle con 6 tabs, editor SMAE, editor de rutina (sin commit), agenda, ajustes, reportes, biblioteca, editor de overrides SMAE (la tabla no existe en la BD), admin, booking público `agendar/[id]`.

---

## 5. Database inventory

- **Migraciones:** 001–041 + `schedule_overrides.sql` + `20260525130000_ai_usage_logs.sql` aplicadas.
  - **La 042 (tipo de profesional + `patient_routines`) SÍ está en la BD**, aunque `context.md` dice que no. Falta verificar si también se aplicaron las policies de `diet_configs`.
  - **`20260601120000_practitioner_smae_overrides.sql` NO está aplicada**, aunque `context.md` dice que sí. La rama `feat/practitioner-smae-overrides` depende de ella.
- **Deriva de schema** (en la BD, pero en ninguna migración):
  - `user_profiles.tier`, `goal_*` (8 columnas), `gender` y `birth_date`, que duplican `sex` y `dob`.
  - `weight_logs.muscle_mass_kg`, `body_fat_mass_kg` y `body_fat_percentage`.
  - La tabla `notification_prefs`, la RPC `get_practitioner_patients` y el CHECK ampliado de `food_logs.meal`.
  - Al revés: `progress_photos.notes` está en una migración y no existe en la BD.
  - **El schema real no se puede reconstruir desde las migraciones.**
- **Tablas por dominio:**
  - **Atleta:** `user_profiles`, `weight_logs`, `food_logs`, `favorite_meals`, `custom_foods`, `diet_configs`, `habits`, `habit_logs`, `journal_entries`, `journal_used_questions`, `progress_photos`, `gym_sessions`, `session_sets`, `user_exercise_weights`, `schedule_overrides`, `patient_routines(+_exercises)`, `plate_analysis_logs`, `coach_dashboard_greetings`, `expo_push_tokens`, `notification_prefs`.
  - **Catálogos:** `food_equivalents` (2,637), `exercises` (1,394), `routine_blueprints` (12) y `routine_blueprint_exercises` (253), `daily_quotes`, `barcode_cache`.
  - **Profesional:** `practitioners` (5), `practitioner_patients` (16 activas), `appointments` (28), `consultation_notes` (0), `library_templates` (0), `practitioner_calendar_connections` (0; tokens en texto plano).
  - **Telemetría:** `ai_usage_logs`.
- **Seguridad:** RLS en todas las tablas con `is_practitioner_of()` y variantes.
  - Las funciones SECURITY DEFINER no tienen `SET search_path` (excepto la 036).
  - La policy pública de `practitioners` expone todas sus columnas.
- **Volumen:** 39 perfiles (35 atletas), 1,548 `food_logs` (10 usuarios activos en 7 días), 166 `weight_logs`, 157 `habit_logs`, **3 `gym_sessions`**, 42 `diet_configs` activas.

**Lo que falta para Athlete 360:**
- **Nutrición:** gramos y macros por registro, metas de macros y modo de plan (puntos o macros), micronutrientes.
- **Bienestar:** sueño (duración, calidad, horarios), recuperación (HRV, FC en reposo), estrés, energía, RPE diario, suplementos (dosis y horario).
- **Actividad:** pasos e historial de wearables, sesiones de running, HIIT y cardio con métricas propias.
- **Entrenamiento:** programas y mesociclos/periodización, evaluación inicial y tests.
- **Perfil:** objetivos estructurados (estética, rendimiento, salud) y deporte.

**Riesgos de migración:**
- Todo cambio debe ser **aditivo y con columnas nullable**: la versión de App Store escribe `food_logs` con su forma actual.
- Primero hace falta una **migración baseline idempotente** (o un `supabase db dump`) que documente el schema real.
- La migración de overrides SMAE **renombra** `food_equivalents`; hay que evaluarla antes de aplicarla.

---

## 6. UX/UI assessment — por qué no se siente premium

1. **Tipografía sin cargar:** no hay `expo-font` ni archivos de fuente. `font-serif` es `Times New Roman` del sistema (155 usos) y en Android cae a Roboto. `Inter` está declarada y tiene 0 usos. Hay 285 `fontFamily: 'ui-monospace'` en línea.
2. **Sin escala tipográfica:** 327 `text-[Npx]`, de los cuales 207 son de 10 px y hay de 8 y 9 px. El microtexto en mono se lee como "debug". No hay soporte de Dynamic Type.
3. **Tokens ignorados:** `tailwind.config.ts` está bien definido, pero hay **604 hex literales** y **846 `style={{}}`** en línea. Un mismo color significa cosas distintas según la vista: el de grasa es el de leguminosa.
4. **Sin sistema de componentes:** `Button` solo se usa en auth y `Card` en ningún lado. Hay 250 `Pressable` hechos a mano y unas 6 variantes del botón "cerrar".
5. **Iconografía mixta:** lucide en 71 archivos y **emojis como iconos en ~21** (hábitos, onboarding de dieta, sensación del gym 😵😤💪, sheets de Pro y barcode).
6. **Poco movimiento:** Reanimated en 3 archivos, háptica solo en el timer, sin transiciones ni skeletons.
7. **Estados:** el loader es siempre PulseLine + "Cargando...". **24 de 59 mutaciones no revisan `error`**, así que aparece un toast de éxito aunque la escritura falle por RLS (ejemplo: `settings` `createDietConfig`).
8. **Arquitectura de información:** 4 funciones clave sin lugar fijo. El coach, que es la mejor feature, está escondido.
9. **Contenido:** nombres de ejercicio en inglés y minúsculas de ExerciseDB ("barbell full squat", visto en la captura de Gym) dentro de una app en español.
10. **Accesibilidad:** 99 `accessibilityLabel` contra 250 `Pressable`, y solo 2 `accessibilityRole`. Problemas de contraste ya detectados en octubre.

Las propuestas visuales (5 direcciones, pantalla "Tu plato") están en https://claude.ai/artifact/7FhE7YGkHw62rRS16JjHFE (privado; hay que compartirlo).

---

## 7. Critical issues (ordenados)

| # | Problema | Dónde | Impacto |
|---|---|---|---|
| C1 | OTA desactivadas y sin CI: cada fix exige build + TestFlight/App Store | `app.json` updates, `app/_layout.tsx:3` | Define el plan de la noche |
| C2 | **Riesgo creado hoy:** `.env` del móvil trae `EXPO_PUBLIC_FOODS_API_BASE_URL=http://localhost:3000` | `fitkis-mobile/.env` | Si se hace build con ese `.env`, la búsqueda queda apuntando a localhost en producción |
| C3 | Posible CHECK de `routine_type` que rompe el guardado de sesiones (sin verificar) | migración 001, `session/[id].tsx:684` | Gym inutilizable fuera de Upper/Lower |
| C4 | Progreso de gym con IDs viejos | `gym/progress.tsx:28` | Gráficas vacías |
| C5 | Progresión +5 lbs compara sesiones al azar | `session/[id].tsx:550` | Sugerencias incorrectas |
| C6 | Recordatorio de gym con calendario fijo | `lib/notifications.ts:255` | Notificaciones falsas |
| C7 | IMC con estatura fija de 163 cm; constante `USER_PROFILE` personal | `WeightFormSheet:196`, `lib/constants.ts` | Datos de salud incorrectos |
| C8 | Mutaciones sin revisar `error` (24/59) | varias | Pérdida silenciosa de datos |
| C9 | Reset de contraseña probablemente roto | `reset-password.tsx:21` | Usuarios bloqueados |
| C10 | Macros estimados sin aviso; FatSecret descarta los macros reales | `lib/macros.ts`, `lib/food-search.ts` | Precisión nutricional engañosa |
| C11 | El schema real no coincide con las migraciones; `context.md` desactualizado | `supabase/migrations` | Riesgo en cualquier migración nocturna |
| C12 | `POST /api/book-appointment` público sin rate limit (relay de correo) | `app/api/book-appointment` | Reputación del dominio |
| C13 | Paywall sin IAP (guía 3.1.3) | `ProUpgradeSheet` | Riesgo de rechazo de Apple |

---

## 8. Reusable components and assets

- **Reutilizables tal cual:**
  - Clientes `lib/supabase.ts` y `lib/api-client.ts` (refresh ante 401).
  - AuthGate y gate de onboarding (`lib/onboarding-state.ts`).
  - `useUserRoutine` + `lib/routine-source.ts`.
  - `RestTimer`, borrador de sesión con cola de escritura, `lib/health.ts`.
  - `lib/push.ts` / `registerPushToken`, `lib/ai-caps.ts`.
  - Los 17 tools del coach, plate-analysis, barcode con caché, InBody.
  - El portal profesional completo.
- **Reutilizables con refactor:**
  - `PlateSummary`, `ViewToggle` y `lib/macros.ts` (hechos hoy): sirven de base para el modo macros/puntos.
  - `MealCard` / `FoodLogItem` (ya sin emojis).
  - `habit-catalog` (cambiar emojis por iconos).
  - Tokens de `tailwind.config.ts`.
  - `FloatingTabBar`.
- **Reescribir o dividir:** `dashboard.tsx`, `gym/session/[id].tsx`, `weight/index.tsx`, `FoodSearchSheet.tsx` (>780 líneas cada uno).
- **Borrar** (código muerto o basura): `FavoritesCarousel`, `TypingIndicator`, `lib/with-retry.ts`, `useSupabase.ts`, `lib/smae-foods.json` (613 KB), `Spank-windows/`, `scripts/` de pricing, la imagen de WhatsApp.

---

## 9. Recommended implementation strategy

1. **No subir de SDK esta noche.** Pasar de 54 a 58 son 4 saltos con módulos nativos (HealthKit/nitro, cámara, notificaciones) y es el mayor riesgo de no tener build mañana. Para probar en el teléfono se usa un **dev client de EAS** o directamente builds de `preview`/TestFlight.
2. **Datos primero, aditivos:**
   - Migración baseline idempotente que documente la deriva.
   - Columnas nullable nuevas: `food_logs` (`grams`, `kcal`, `protein_g`, `carbs_g`, `fat_g`, `source`, `external_id`) y `diet_configs` (`plan_mode`, `kcal_target`, `protein_g_target`, etc.).
   - Verificar y relajar el CHECK de `routine_type`.
   - Todo compatible con la versión de App Store.
3. **Design system antes que pantallas:**
   - Cargar fuentes reales con `expo-font` y definir escala tipográfica y tokens semánticos.
   - Componentes base: `Screen`, `Header`, `Card`, `Button`, `Stat`, `ProgressBar`, `Ring`, `Chip`, `Sheet`, `EmptyState`, `ErrorState`, `Skeleton`.
   - Set de iconos único.
   - Esto convierte el rediseño de pantallas en composición.
4. **Rediseño por pilares sobre la navegación nueva:** Hoy (resumen 360) · Entrenar · Nutrición · Hábitos/Bienestar, con el coach como acción global (botón flotante) y Perfil/Progreso accesibles desde el header.
5. **Bugs críticos C2–C9 en el mismo pase.**
6. **Una rama por repo**, commits pequeños. El web desplegado primero, porque los endpoints nuevos tienen que existir antes del build móvil.
7. **Build `production` → TestFlight** al final, con checklist de QA manual en un dispositivo.

---

## 10. Realistic overnight scope

**Sí esta noche:**
- Rebrand visual "Athlete 360" dentro de la app (nombre mostrado, ícono y colores) **sin cambiar el bundle ID**.
- Design system: fuentes, tokens, ~12 componentes, iconos.
- Rediseño de las 4 pestañas y el header, con el coach accesible.
- Nutrición con **macros reales** cuando el alimento los trae (FatSecret, código de barras, foto IA), estimados marcados como "aprox." y modo macros/puntos leído de `diet_configs`.
- Bugs C2–C9.
- Deploy del web (endpoint de alimentos + migración aditiva).
- Build a TestFlight.

**Diseñar, pero construir solo la base:**
- Pilar Habits & Lifestyle: tarjeta diaria de sueño/energía/estrés como check-in manual (tabla nueva simple). Sin wearables.
- Hidratación como módulo con meta calculada por peso y entrenamiento, reutilizando `habit_logs` o una tabla nueva.

**No esta noche:**
- Integración de sueño/HRV con HealthKit (permisos nuevos y revisión de Apple).
- Health Connect en Android.
- Periodización y programas de running/HIIT.
- Meal planning completo, pagos/IAP, subida de SDK, Premier de FatSecret México, rediseño del portal web.

---

## 11. Estimated effort by task

Estimación de trabajo con agentes en paralelo, más el tiempo de espera de build. Incluye margen.

| Tarea | Horas |
|---|---|
| Rama, limpieza (`.env`, basura), ordenar los cambios sin commit en ambos repos | 0.5 |
| Migración baseline + columnas aditivas + verificar CHECK de gym | 1.5 |
| Design system (fuentes, tokens, componentes, iconos) | 2.5 |
| Navegación y shell nuevos (tabs, header, botón del coach) | 1 |
| Pantalla Hoy (resumen 360) | 1.5 |
| Pantalla Nutrición + macros reales + modo de plan | 2 |
| Pantalla Entrenar + fixes de progreso, progresión y recordatorios | 2 |
| Pantalla Hábitos/Bienestar + check-in sueño/energía/estrés + hidratación | 1.5 |
| Bugs transversales (errores en mutaciones, IMC, reset, re-siembra de hábitos) | 1 |
| Deploy web + humo de API | 0.5 |
| EAS build `production` + procesamiento + TestFlight | 1–1.5 (mayormente espera) |
| QA en dispositivo + fixes finales | 1.5 |
| **Total** | **≈ 17–18 h de trabajo**. Con 3–4 frentes en paralelo cabe en una noche larga, pero **el camino crítico es el build**: si algo nativo falla, no hay OTA para corregir. |

---

## 12. Blockers and decisions required

**Decisiones de producto (Product Owner):**
1. **Nombre:** ¿"Athlete 360" reemplaza a "FitKis" en App Store (requiere revisión de Apple; el bundle `com.fitkis.app` se queda) o solo dentro de la app por ahora?
2. **Dirección visual:** elegir una de las 5 (o mezcla) del lienzo de diseño.
3. **Navegación:** ¿confirmar 4 pilares (Hoy · Entrenar · Nutrición · Bienestar) + coach global?
4. **Modo nutricional:** ¿lo define la profesional por atleta, el atleta lo elige, o los dos (la profesional manda)?
5. **Atletas independientes:** hoy el registro es solo por invitación. ¿Se reabre?
6. **Pro/pagos:** ¿se mantiene el gating sin IAP (riesgo con la guía 3.1.3) o se oculta el paywall en esta versión?

**Intervención humana:**
- Sesión de EAS/Expo (`rafaelbh`) y Apple ID con 2FA para `eas build` / `eas submit`, más acceso a App Store Connect para TestFlight.
- Aprobación para aplicar migraciones en la **BD de producción** (compartida con la app publicada).
- FatSecret: permitir IPs de Vercel (`0.0.0.0/0` si lo aceptan) o un proxy con IP fija; cotización Premier México.
- Un iPhone para QA (HealthKit y cámara no se prueban en web).
- Revisar y commitear el trabajo pendiente: en el web, la rama `feat/practitioner-smae-overrides` mezcla overrides SMAE (migración sin aplicar), espejo de entrenador y FatSecret; en el móvil, cambios de la demo y de rutina prescrita.

**Riesgos técnicos:**
- Fallo de build nativo sin OTA para corregir.
- Migración en producción sobre un schema con deriva.
- Expo Go no sirve; todo se prueba con dev client o builds de `preview`.
- `expo-updates` 29.0.17 con crash conocido. Subirlo a 29.0.20 podría reactivar las OTA, pero hay que probarlo en un build y no esta noche a ciegas.
