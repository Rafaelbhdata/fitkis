# Fitkis — Context

## Estado general

- Stack: Next.js 14 (App Router) · TypeScript · Tailwind · Supabase (Postgres + Auth) · Vercel
- **Web = portal clínico exclusivo** (rama `master`). App móvil del paciente vive en repo separado `fitkis-mobile`
- Fase 3 ✅ completada (12 may 2026). Próximamente Fase 4 — ver pendientes abajo
- **Flow practitioner-patient end-to-end (14 may 2026)**: nutrióloga invita desde web → mobile ve bandeja en dashboard → acepta/rechaza → "Mi nutrióloga" en Ajustes → onboarding alterno + push. Detalles abajo
- BD compartida con `fitkis-mobile`; endpoints `/api/*` los consume el móvil

---

## Estructura activa

```
app/
  (auth)/login, register      — Auth
  (clinic)/                   — Portal clínico (gate por practitioners.active)
    clinic/page              — Lista de pacientes + InviteModal + filtros
    clinic/pacientes/[id]    — Detalle del paciente (6 tabs wireadas a BD)
    clinic/pacientes/[id]/plan — Editor SMAE
    clinic/agenda            — Grilla semanal sincronizada con schedule
    clinic/ajustes           — Perfil, consultorio, horario, umbrales
    clinic/reportes          — KPIs reales (pacientes, adherencia, citas, alertas)
    clinic/biblioteca        — CRUD plantillas (plan/mensaje/receta)
  agendar/[id]               — Booking público mobile-first
  onboarding/                — Form para nutrióloga invitada
  admin/, admin/invite       — Panel admin (gate por role='admin')
  api/
    admin/professional       — PATCH activar/desactivar nutrióloga
    available-slots/[id]/[d] — GET slots ocupados del día
    book-appointment         — POST crear cita (validación estricta + honeypot + rate limit)
    chat                     — POST coach IA (móvil); loop acotado, confirmación, idempotencia
    coach/conversations      — GET/POST historial del coach; [id] GET/DELETE
    foods/search             — GET FatSecret (opcional; 503 si no está disponible)
    invite-patient           — POST invitar paciente (existente o nuevo via inviteUserByEmail)
                                + envía push si !wasNew (fire-and-forget)
    invite-professional      — POST magic link al nuevo profesional
    invitations              — GET pending del paciente + active flag (mobile bandeja)
    invitations/[id]/respond — POST accept|decline (transición pending→active|inactive)
    practitioner/unlink      — POST paciente se desvincula (active→inactive)
    push-tokens              — POST mobile registra ExponentPushToken
    reschedule-appointment   — POST reagendar + email (Resend)
  auth/callback              — Intercambia code → sesión
  download, privacy, terms   — Páginas públicas

components/
  clinic/   Sidebar, Topbar, Ic, MiniSpark, BigSpark, InviteModal, ComingSoon,
            NewAppointmentModal, AppointmentBlock, AppointmentDetailModal,
            CancelAppointmentModal, AddToCalendar, PatientFilterBar,
            ConsultationNotesCard, PatientReportPDF,
            ui/Modal (ModalShell/Close/Btn), ui/Chip (chipStyle)
  ui/       PulseLine, Fk, Btn, Card, Segments, Toast

lib/
  clinic/calendar-utils.ts   — WeekSchedule/DaySchedule/OccupiedSlot types,
                                generateSlots, isSlotOccupied, intervalsOverlap,
                                scheduleHourRange, fmtShortDate/DateTime/LongDate,
                                MONTHS_*, DAYS_*, TIME_OPTIONS
  clinic/queries.ts          — Todos los loaders/mutaciones Supabase
  clinic/appointment-meta.ts — APPOINTMENT_STATUS_LABEL/COLOR, RescheduleReason
  clinic/mock-data.ts        — Referencia visual (no importado en prod)
  api-auth.ts                — Bearer JWT verify para API móvil
  push.ts                    — sendPushToUser via Expo Push API + cleanup tokens
                                muertos (DeviceNotRegistered)
  constants.ts               — Equivalentes SMAE, rutinas
  hooks.ts                   — useSupabase, useUser
  supabase.ts                — Cliente browser/server
  utils.ts                   — formatDateISO, slugify, getToday, etc.
```

---

## Modelo de datos clave

### Tablas del portal clínico (nutriólogo)

```
practitioners:
  user_id (→ auth.users), display_name, license_number, specialty
  clinic_name, address
  schedule JSONB               — WeekSchedule por día + breaks (default si NULL)
  default_duration INT         — 15|30|45|60 min, default 60
  inactivity_threshold_days INT — alerta de inactividad (default 7)
  min_adherence_pct INT        — umbral "requiere atención" (default 60)
  active BOOLEAN

practitioner_patients:
  practitioner_id (→ practitioners), patient_id (→ auth.users)
  status ∈ pending|active|inactive
  invited_at, accepted_at (nullable), created_at

appointments:
  practitioner_id, patient_id, patient_name, patient_email
  starts_at (timestamptz), duration_minutes, status, notes
  status ∈ scheduled|cancelled|no_show|rescheduling
  "completada" = scheduled + ends_at < now (se infiere, no hay estado explícito)

consultation_notes:
  practitioner_id, patient_id, appointment_id (opt)
  note_date, body, tags[]
  tag ∈ ajuste_plan|recordatorio|reagenda|objetivo|observacion

library_templates:
  practitioner_id, kind (plan|mensaje|receta), title, body, plan_equivs JSONB
```

### Tablas del paciente (compartidas con fitkis-mobile)

```
user_profiles:
  user_id, role (user|practitioner|professional|admin)
  display_name, height_cm, goal_weight_kg

weight_logs:
  user_id, date (DATE), weight_kg
  muscle_mass_kg, body_fat_mass_kg, body_fat_percentage (nullable), notes
  — Nutriólogo puede INSERT/UPDATE/DELETE en pacientes activos

food_logs:
  user_id, date (DATE)
  meal ∈ desayuno|snack1|comida|snack2|cena|snack3
  group_type ∈ verdura|fruta|carb|proteina|grasa|leguminosa
  quantity, food_name

diet_configs:
  user_id, prescribed_by (→ practitioners, nullable)
  version, active BOOLEAN
  active_meals JSONB — {"desayuno": true, ...}
  meal_budgets JSONB — porciones por comida (nullable), notes

gym_sessions:
  user_id, date (DATE)
  routine_type TEXT — en prod aún con el CHECK legacy upper_a|upper_b|lower_a|lower_b
                 (047 lo cambia a longitud 1..64; ver Athlete 360)
  cardio_minutes, cardio_speed, notes

session_sets:
  session_id (→ gym_sessions)
  exercise_id, set_number, lbs, reps
  feeling ∈ muy_pesado|dificil|perfecto|ligero|quiero_mas

habits:
  user_id, name
  type ∈ daily_check|quantity|weekly_frequency
  target_value, unit, active BOOLEAN

habit_logs:
  habit_id (→ habits), user_id, date (DATE)
  value (nullable), completed BOOLEAN
```

### Tabla de push tokens

```
expo_push_tokens:
  user_id (→ auth.users CASCADE), token, platform ∈ ios|android
  last_used_at, created_at
  UNIQUE (user_id, token)
  — RLS: user CRUD propios. Service role lee cross-user para sendPushToUser
```

### Función helper de RLS

```
is_practitioner_of(patient_uuid) → BOOLEAN
— Nutriólogo activo puede SELECT weight_logs, food_logs, habit_logs,
  habits, gym_sessions, session_sets, diet_configs, user_profiles del paciente

is_practitioner_of_pending_or_active(patient_uuid) → BOOLEAN  (mig 014)
— Permite a la nutrióloga INSERT/UPDATE diet_configs incluso en pending
  (preconfigurar el plan antes de que el paciente acepte)
```

---

## Roles

- `user_profiles.role`: `user | practitioner | professional | admin`
- `/clinic/*` gatea por **`practitioners.active = true`** (diseño intencional, no por role)
- `/admin/*` gatea por `role = 'admin'`. Admin actual: `rafael.blangah@gmail.com`

---

## Migraciones

> **Estado real verificado el 15 dic 2026** (OpenAPI de prod, solo lectura — ver
> `docs/schema/prod-snapshot-2026-12-15.md`). Lo que decía esta sección antes era incorrecto.

Aplicadas en prod: **001–042** + `000_schedule_overrides.sql` (antes `schedule_overrides.sql`)
+ `20260525130000_ai_usage_logs.sql`, con deriva (columnas/tablas creadas desde el dashboard
que no estaban en ninguna migración; la cubre `043_baseline_drift.sql`).

- **042 SÍ está aplicada** (existen `practitioners.kind`, `patient_routines*`, `is_practitioner_of_kind*`).
- **`20260601120000_practitioner_smae_overrides` NO está aplicada** (la tabla no existe) y **no está en
  `feat/athlete360`** — vive en `wip/smae-entrenador-fatsecret-2026-12-15`. Renombra `food_equivalents`:
  evaluarla aparte antes de aplicarla.
- **014 no se refleja en prod**: `is_practitioner_of_pending_or_active` no existe (sus policies las
  reemplazó 042). `progress_photos.notes` (004) tampoco existe en prod.
- **043–048 APLICADAS en prod el 16-dic-2026 02:32–02:34 UTC** (Frente M, con autorización de Rafael,
  backup verificado antes). **049 pendiente** (va después del deploy del web; la aplica el coordinador).
  Evidencia, hashes y hallazgos: `docs/prod-migration-evidence/2026-12-16/RESULTADO.md`.
- En prod **no existen** el trigger `on_auth_user_created` ni `handle_new_user()` (el perfil lo crea la app)
  → `rls-audit` #12 falla siempre: tras la 049 se espera 12/13. `weight_logs` no tiene el UNIQUE(user_id,date)
  de 013 (el upsert de peso de `/api/chat` falla en prod; hay 3 grupos duplicados).
- `supabase_migrations.schema_migrations` **no existe** en prod (verificado 16-dic): **nunca usar
  `supabase db push`** contra prod; aplicar con `psql --single-transaction` (runbook §5.3).

Recientes (Fase 3):
- `033_practitioners_alert_thresholds.sql` — umbrales en BD
- `034_consultation_notes.sql` — notas + RLS por practitioner
- `035_library_templates.sql` — biblioteca + RLS
- `036_patient_for_practitioner_rpc.sql` — RPC que devuelve email+nombre de un paciente
- `037_appointment_status_simplify.sql`, `038_calendar_integration.sql`, `039_practitioner_weight_rls.sql`
- `040_expo_push_tokens.sql` (14 may 2026) — tabla `expo_push_tokens` para push remoto desde server
- `041_calendar_multiple_accounts.sql` (18 may 2026) — soporte para múltiples cuentas Google
  por nutrióloga: quita UNIQUE (practitioner_id, provider), agrega `google_email`,
  `display_label`, `is_write_target` (índice parcial único), `read_enabled`, `degraded_at`.
  Vincula `appointments.google_event_id` + `google_calendar_connection_id` para escritura de
  eventos. Conexiones existentes quedan marcadas como write target automáticamente.
  Script de backfill: `scripts/backfill-calendar-google-email.js` (correr una vez para
  poblar `google_email` vía userinfo de Google).

---

## Notas de implementación

**CORS de `/api/*` para la web de fitkis-mobile (16 dic 2026):**
- `lib/cors.ts` + `middleware.ts`: solo `/api/*` y solo orígenes exactos (`DEFAULT_CORS_ALLOWED_ORIGINS` = `https://fitkis-mobile.expo.app`, + `CORS_ALLOWED_ORIGINS` opcional). Preflight `OPTIONS` de un origen permitido → 204 con `Allow-Origin` exacto, `Vary: Origin`, `Allow-Methods: GET, POST, OPTIONS`, `Allow-Headers: Authorization, Content-Type`, `Max-Age: 600`. Peticiones reales → `Access-Control-Allow-Origin` exacto. Sin `Allow-Credentials` (el cliente usa Bearer).
- Sin header Origin (app nativa), mismo origen (portal) u origen ajeno → no se agrega nada; la auth no cambia. Next sobrescribe `Vary` en respuestas no-preflight (las rutas `/api` no se cachean en CDN). Tests: `__tests__/lib/cors.test.ts`.
- Para qué: vista previa web navegable de la app (EAS Hosting) que usa el Product Owner con la cuenta demo. Ver `fitkis-mobile/docs/WEB_PREVIEW.md`.

**Flow practitioner-patient (14 may 2026):**
- **Invitar paciente existente** (`/api/invite-patient` con email que ya tiene cuenta): solo inserta `practitioner_patients` con `status='pending'`, devuelve `wasNew: false`. Después del insert, fire-and-forget `sendPushToUser(patientId, ...)` notifica al paciente.
- **Invitar paciente nuevo**: `admin.auth.admin.inviteUserByEmail(email, { redirectTo: SITE_URL/download })` crea cuenta + manda magic link. Después inserta `practitioner_patients` con el nuevo `user_id`. El push NO aplica (todavía no hay token registrado); ve la card en dashboard cuando abre la app por primera vez via magic link.
- **Aceptar/rechazar** (`/api/invitations/[id]/respond`): mobile cambia status. Accept rechaza con 409 si ya hay otra activa (regla 1-activa por paciente).
- **Desvincular** (`/api/practitioner/unlink`): paciente cambia su relación activa a inactive. No borra fila (la nutrióloga sigue viendo "inactivo").
- **Onboarding alterno mobile**: si paciente nuevo llega via magic link con `practitioner_patients.status='pending'`, AuthGate rutea a `/onboarding/invitation-welcome` (gateado por SecureStore `invitation_welcome_seen_<userId>`). Si la nutri preconfiguró `diet_configs` (mig 014 lo permite), `/onboarding/diet` muestra banner y skipea el form.
- **Push**: `lib/push.ts` → POST batch a `https://exp.host/--/api/v2/push/send`. Limpia tokens con `DeviceNotRegistered` automáticamente.

**Email de invitación a paciente nuevo — bypass de Supabase Auth (14 may 2026):**
- `/api/invite-patient` para usuarios nuevos ya **NO** usa `inviteUserByEmail` directo (deliverability mala del SMTP default de Supabase). En su lugar:
  1. `admin.auth.admin.generateLink({ type: 'invite', email, options: { redirectTo: SITE_URL/download } })` → crea el user en `auth.users` y devuelve el `action_link` SIN disparar email.
  2. Sobreescribe `redirect_to=...` del action_link para garantizar `SITE_URL/download` (Supabase puede embeber su Site URL configurado ignorando el parámetro).
  3. Envía email de marca via Resend (`from: Fitkis <info@fitkis.com>`) con template HTML editorial inline (Georgia/Arial, paleta paper/ink/signal).
  4. Inserta `practitioner_patients` después.
- **Fallback**: si `RESEND_API_KEY` no está en env, cae al `inviteUserByEmail` estándar como red de seguridad.
- Dominio `fitkis.com` debe estar verificado en Resend (DNS). `fitkis.app` también lo está (lo usa `reschedule-appointment`).
- Alternativa que NO se tomó: configurar SMTP Resend en Supabase Auth Settings. Funcionaría, pero el template quedaría con el default de Supabase. El bypass via generateLink + Resend directo da control total del email.

**Google Calendar — integración completa (14 may 2026):**
- `NewAppointmentModal`: al seleccionar fecha hace fetch a `/api/available-slots` y filtra slots que solapan con bloques ocupados (citas existentes + Calendar). Usa `AbortController` para cancelar fetches en vuelo si el usuario cambia de fecha.
- `/api/book-appointment`: valida contra Google Calendar server-side con `getBusyBlocks` antes de insertar. `getBusyBlocks` y la query de conflictos en BD corren en paralelo con `Promise.all`.
- `app/agendar/[id]` (booking público): ya integraba Calendar correctamente desde antes.
- Lógica de solapamiento centralizada en `calendar-utils.ts` (`intervalsOverlap`, `isSlotOccupied`, `OccupiedSlot`) — eliminada de tres sitios duplicados.

**Agenda:** grilla 8 col (hora + 7 días), zoom 80/120/160px persistido en `localStorage`. Hora inicio/fin derivada del `practitioner.schedule` (override manual disponible).

**Adherencia:** en el detalle del paciente, ventana = desde última cita completada (≤90d) o 30d rolling. KPIs globales usan ventana fija de 30d.

**Reportes:** 5 queries paralelas (RPC + appointments + 4 bulk activity) independientes del tamaño de la práctica. Errores ya no se silencian.

**PDF:** `@react-pdf/renderer` con `dynamic import` para evitar SSR bloat. Incluye métricas, plan vigente y top 10 notas (manuales + de citas).

**Modales:** `components/clinic/ui/Modal.tsx` expone `ModalShell/Close/Btn` con 5 variants (`secondary | signal | danger-soft | danger-solid | warning`).

**Zona horaria CDMX (forzada):** todo cálculo y formato de fecha/hora del portal se pinea a `America/Mexico_City` (UTC-6) vía helpers centralizados en `lib/utils.ts`:
- `APP_TZ`, `getTodayInTimezone()`, `formatDateISOInTimezone()`, `shiftDateISO()`
- `getNowPartsInTimezone()` (hour/minute/dayOfWeek), `getHourMinuteInTimezone()`, `getDayOfWeekInTimezone()`, `fmtTimeCDMX()`
Crítico porque Vercel corre en UTC: `new Date().getHours()` o `.toISOString().split('T')[0]` server-side daban "mañana" después de las 18:00 CDMX. Filtros Supabase contra `timestamptz` usan offset explícito `-06:00`.

---

## Athlete 360 — Frente A: datos, migraciones y seguridad (15 dic 2026, rama `feat/athlete360-a`)

Contrato de datos: `fitkis-mobile/docs/DATABASE_CHANGES.md` (fuente de verdad entre frentes).
Snapshot de prod y deriva: `docs/schema/prod-snapshot-2026-12-15.md`. Consultas de verificación
de solo lectura para el SQL editor: `docs/schema/prod-verification-queries.sql` (correr antes de aplicar).

**Migraciones nuevas (043–048 aplicadas en prod el 16-dic-2026; 049 pendiente):**

| Archivo | Qué hace |
|---|---|
| `043_baseline_drift.sql` | Deriva real de prod, idempotente y condicional (no-op en prod): `user_profiles.tier/goal_*/birth_date/gender/*_other`, enum `patient_goal_type`, `weight_logs` composición, `favorite_meals.meal` nullable, `notification_prefs`, RPC `get_practitioner_patients` (solo si falta), CHECK `food_logs.meal` (solo si falta). |
| `044_nutrition_entries_targets.sql` | `food_entries`; `food_logs.entry_id` (FK compuesta `(entry_id,user_id)` → `food_entries(id,user_id)` ON DELETE CASCADE); `diet_configs.plan_mode/*_target/target_source/calc_meta`. |
| `045_wellness.sql` | `daily_checkins`, `hydration_logs`, `supplements`, `supplement_logs`, `journal_entries.kind`, `user_profiles.hydration_target_ml`; **retira** la policy de 012 que dejaba al profesional leer el journal. |
| `046_assessment.sql` | `athlete_assessments`; perfil: `activity_level` (CHECK sedentary/light/moderate/active/very_active), `units`, `locale`, `primary_sport`, `secondary_sports`, `goals_secondary`, `target_date`. |
| `047_training.sql` | CHECK legacy de `gym_sessions.routine_type` eliminado **por definición** + CHECK de longitud; `session_sets.rpe/rir/unit`; `cardio_sessions`; `training_plan_versions` (`blueprint_key` → `routine_blueprints.template_key`). |
| `048_coach_conversations.sql` | `coach_conversations`, `coach_messages`, `coach_tool_writes` (solo dueño). |
| `049_security_hardening.sql` | Vista `practitioners_public` + se retira la policy pública de `practitioners` (reemplazada por "pacientes vinculados"); se revoca escritura de anon/authenticated sobre `appointment_slots`; `SET search_path` en funciones SECURITY DEFINER; `booking_rate_limits`. |

Replay local: `schedule_overrides.sql` → `000_schedule_overrides.sql` (el CLI lo saltaba y 012
fallaba) y 023 agrega `display_name` con IF NOT EXISTS. `supabase/config.toml` usa puertos 5742x.

**Verificación local (reproducible):**
- `npx supabase start && npx supabase db reset` → aplica 000–049 sin errores.
- `node scripts/verify-rls-local.mjs` → 97 verificaciones RLS (dueño / otro atleta / profesional
  vinculado y no vinculado / anon, journal y coach privados, FKs compuestas, compatibilidad con la
  app publicada y el portal).
- `scripts/smoke-api-local.mjs` → 26 verificaciones HTTP contra `next dev` con Supabase local (instrucciones en el archivo).

**Hallazgo de seguridad para prod (urgente):** `appointment_slots` es una vista `security_invoker=false`
auto-actualizable; con los privilegios por default de Supabase, `anon` puede hacer UPDATE/DELETE de citas
reales a través de ella (demostrado en local). Lo corrige 049; verificar en prod con la consulta 5.

**API (web):**
- `/api/chat`: loop acotado (6 rondas / 24 tools, cierre con `tool_choice: none`), validación de inputs
  de tools y del payload (solo texto user/assistant), confirmación explícita (`needs_confirmation`
  salvo `confirmed: true`) para borrar, corregir series y sobrescribir/cambiar mucho el peso,
  idempotencia en `coach_tool_writes` (`Idempotency-Key` o `request_id`, o clave derivada), política
  "ninguna tool escribe diet_configs/prescripciones", contexto mínimo (plan, macros de `food_entries`,
  objetivo/dieta/alergias), `get_today_routine` con la rutina real. Body opcional `conversation_id`;
  respuesta `{ message, role }` + opcionales `conversation_id`, `pending_confirmation`.
- `/api/coach/conversations` (GET/POST) y `/api/coach/conversations/[id]` (GET/DELETE); 503
  `feature_unavailable` si la tabla no existe.
- `/api/book-appointment`: validación estricta, honeypot `website_hp`, rate limit IP (10/10 min, 40/día)
  y email (3/h, 8/día) con hashes, escape HTML del correo, `reschedule_id` solo cancela citas del mismo
  profesional en `rescheduling`. Respuestas `{ appointment }` / `{ error }` sin cambios (+ 429).
- `/api/patient-tier`, `/api/patient-goals`: solo relación `status='active'`.
- `/agendar/[id]` y `loadPractitionerPublic`: leen `practitioners_public` (fallback a la tabla).
- `/api/foods/search`: FatSecret opcional → 503 `fatsecret_not_configured|fatsecret_ip_not_allowed|fatsecret_auth`,
  504 timeout, 502 upstream. **IPs de Vercel:** las funciones salen por IPs dinámicas compartidas; el
  whitelist de FatSecret no es viable sin IP fija (proxy de salida / Vercel Secure Compute) o sin que
  FatSecret quite la restricción en el plan. No se relajó nada del proveedor.

Nueva env opcional: `RATE_LIMIT_SALT` (sal de los hashes de rate limit; hay default).

**Pendiente (requiere a Rafael):** 049 en prod después del deploy del web (043–048 ya aplicadas), decidir si `journal_entries` debe permitir mañana+noche el mismo día (hoy UNIQUE(user_id,date)).

---

## Issues conocidos (no rompen build)

1. Onboarding no actualiza `user_profiles.role` a `'practitioner'` — funcional pero inconsistente
2. Copy engañoso en `/admin/invite` — dice "establece contraseña"; Supabase usa magic link
3. N+1 en `loadAllProfessionals` — aceptable para MVP
4. ESC handling en `AppointmentDetailModal` — la sub-sección de reagendar cierra con ESC pero la X cierra el modal entero (inconsistente; revisar si se ve raro)

---

## Pendiente · Fase 4

- **Auto-rellenado de nombre** en plantillas tipo mensaje (`{paciente}` → nombre real)
- **Aplicar plantilla de plan** directo al plan vigente desde Biblioteca (1 click)
- **Export CSV/PDF mensual** desde Reportes
- **savePlanDraft atómico** (RPC server-side en lugar de 2 statements)
- **RPC `get_practice_kpis`** — el rewrite JS ya es eficiente; SQL solo si crece la práctica >100 pacientes

---

## Multi-cuenta Google Calendar (18 may 2026)

Fases 1–6 completas en código. Una nutrióloga puede conectar N cuentas Google
(ej. personal + trabajo). Cada conexión tiene:
- `read_enabled` — si bloquea slots con sus horarios ocupados (lectura agregada
  en paralelo desde todas las cuentas marcadas, ver `lib/clinic/google-calendar.ts`).
- `is_write_target` — cuál cuenta recibe el evento al agendar (único por nutrióloga
  vía índice parcial). La primera conexión queda como write target automáticamente.
- `degraded_at` — marca conexiones con token revocado / scope insuficiente.

Endpoints:
- `GET /api/auth/google-calendar/status` — lista de conexiones.
- `GET /api/auth/google-calendar/connect` — inicia OAuth con `prompt=select_account consent`.
- `PATCH /api/auth/google-calendar/connections/[id]` — label, read_enabled, is_write_target.
- `DELETE /api/auth/google-calendar/connections/[id]` — revoca una sola cuenta.
- `DELETE /api/auth/google-calendar/disconnect` — legacy, revoca TODAS.

UI nueva en `ajustes` → tab agenda. Escritura va por `lib/clinic/google-calendar-write.ts`
(create/update/deleteCalendarEvent), gated por `CALENDAR_WRITE_ENABLED=true`.
`book-appointment` y `reschedule-appointment` ya hookeados (fire-and-forget,
nunca bloquean el flujo principal).

### Pendiente operativo (no-código)

- Volver a someter el OAuth Consent Screen a Google con el scope nuevo
  `calendar.events` (proceso 2–6 semanas).
- Mantener `CALENDAR_WRITE_ENABLED=false` en producción hasta aprobación.
- Correr `node scripts/backfill-calendar-google-email.js` una vez para poblar
  `google_email` en conexiones legacy (si las hay).

---

## Variables de entorno

```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY      # invite-professional, reschedule-appointment, seeds
NEXT_PUBLIC_SITE_URL           # http://localhost:3000 en dev
RESEND_API_KEY                 # opcional; sin esto los emails se omiten silenciosamente
GOOGLE_CALENDAR_CLIENT_ID      # OAuth client (proyecto Cloud)
GOOGLE_CALENDAR_CLIENT_SECRET
GOOGLE_CALENDAR_REDIRECT_URI   # https://fitkis.com/api/auth/google-calendar/callback
CALENDAR_WRITE_ENABLED         # 'true' para activar creación de eventos en Google
                               # (requiere re-verificación de scope calendar.events)
ANTHROPIC_API_KEY              # coach IA y análisis con IA
FATSECRET_CLIENT_ID            # opcional; sin esto /api/foods/search responde 503
FATSECRET_CLIENT_SECRET
RATE_LIMIT_SALT                # opcional; sal de hashes de rate limit del booking
CORS_ALLOWED_ORIGINS           # opcional; orígenes EXACTOS extra para /api/* (coma-separado).
                               # Por defecto solo https://fitkis-mobile.expo.app (lib/cors.ts)
```

---

## Arrancar localmente

```bash
npm install
npm run dev   # http://localhost:3000
```

Para probar como **admin**: `rafael.blangah@gmail.com` ya tiene `role = 'admin'`.

Para crear un nutriólogo de prueba en una cuenta nueva:
```sql
INSERT INTO practitioners (user_id, display_name, license_number, specialty, active)
SELECT id, 'Nombre', '12345', 'Nutrición clínica', true
FROM auth.users WHERE email = '<TU_EMAIL>'
ON CONFLICT (user_id) DO NOTHING;
```

Seeds de demo (opcional): `node scripts/seed-demo-clinic.js` + `node scripts/seed-demo-appointments.js`

---

## Notas de diseño v5 "Paper & Pulse"

- Tokens CSS en `app/globals.css`: `--ink`, `--signal` (#ff5a1f), `--leaf`, `--berry`, `--honey`, `--sky`, `--paper`, `--cream`
- Fuentes: `--f-serif` Fraunces (títulos italic 300), `--f-sans` Geist, `--f-mono` JetBrains Mono
- Clases utilitarias: `.fk-eyebrow` (mono 10px uppercase), `.fk-serif`, `.fk-mono`
- `PulseLine` es la firma visual — loading states
- Patrón de pantallas: Client Component + `useEffect` para datos + estados loading/error/empty

## Deuda técnica detectada

- [ ] [Media] Modelos de Claude fijados en generación anterior — `app/api/{chat,inbody-analysis,plate-analysis,barcode-ai-estimate,daily-quote,exercises/translate,coach/*}/route.ts`
  - Problema: el código fija `claude-sonnet-4-6` y `claude-haiku-4-5`; hay generaciones más nuevas (Sonnet 5.5) con cambios de API (thinking, tool_choice forzado, prefill).
  - Solución propuesta: migración con evals por endpoint (`/claude-api migrate`), midiendo calidad y costo antes de cambiar.
  - Por qué quedó pendiente: detectado en la auditoría de prompts del 2026-10-03, fuera de su alcance.
