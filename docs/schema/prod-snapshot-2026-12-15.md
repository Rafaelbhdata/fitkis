# Snapshot del schema de producción — 15 dic 2026

> **Método (solo lectura):** `GET {SUPABASE_URL}/rest/v1/` (OpenAPI de PostgREST 14.5) con la service role de `.env.local`, más consultas `HEAD` con `count=exact` y lecturas de columnas categóricas agregadas (sin datos personales). No se escribió nada en producción.
>
> **Comparación:** la misma OpenAPI se obtuvo del Supabase **local** (`supabase db reset` con todas las migraciones del repo) y se comparó tabla por tabla y columna por columna. Las diferencias `integer` vs `int32` son de versión de PostgREST (cosméticas) y se ignoran.
>
> **Límites de la OpenAPI:** no muestra CHECKs, policies RLS, índices, triggers, FKs hacia `auth.users` ni el cuerpo de las funciones. Para eso está `docs/schema/prod-verification-queries.sql` (solo `SELECT` sobre catálogos, para el SQL editor).

## Resumen

- **35 tablas/vistas** expuestas en `public` (34 tablas + vista `appointment_slots`) y **7 RPCs**.
- La migración **042** (tipo de profesional + `patient_routines`) **sí está aplicada**: existen `practitioners.kind`, `patient_routines`, `patient_routine_exercises`, `is_practitioner_of_kind*`.
- La migración **`20260601120000_practitioner_smae_overrides`** **no está aplicada**: `practitioner_smae_overrides` responde 404 (`PGRST205`). Tampoco está en esta rama (vive en `wip/smae-entrenador-fatsecret-2026-12-15`).
- **`is_practitioner_of_pending_or_active` (migración 014) no existe en prod** (`PGRST202` con `GET /rpc/…`). Sus policies de `diet_configs` ya las reemplazó la 042 con `is_practitioner_of_kind_pending_or_active`, así que nada depende de ella.
- Ninguna tabla nueva de Athlete 360 existe aún en prod (`food_entries`, `daily_checkins`, `hydration_logs`, `supplements`, `coach_conversations`, `coach_tool_writes`, `practitioners_public`, `booking_rate_limits` → 404).

## Deriva: en PROD pero en ninguna migración (la cubre `043_baseline_drift.sql`)

| Objeto | Detalle en prod |
|---|---|
| `user_profiles.tier` | `text NOT NULL DEFAULT 'pro'` (39/39 filas en `pro`) |
| `user_profiles.goal_type` | enum `public.patient_goal_type` (`bajar_grasa`, `ganar_musculo`, `mantenimiento`, `rendimiento`) |
| `user_profiles.goal_body_fat_pct`, `goal_muscle_kg`, `goal_baseline_weight_kg`, `goal_baseline_body_fat_pct`, `goal_baseline_muscle_kg`, `goal_bmi`, `goal_fat_mass_kg` | `numeric`, nullable |
| `user_profiles.birth_date` / `gender` | `date` / `text` (duplican `dob` / `sex`; los lee el portal) |
| `user_profiles.diet_type_other`, `gym_injuries_other` | `text` |
| `weight_logs.muscle_mass_kg`, `body_fat_mass_kg`, `body_fat_percentage` | `numeric`, nullable |
| `favorite_meals.meal` | **nullable** en prod (001 la creó `NOT NULL`; hay 1 fila con `meal = null`) |
| tabla `notification_prefs` | 8 columnas (coincide con el SQL de `fitkis-mobile/docs/superpowers/plans/2026-05-12-local-notifications.md`), 20 filas |
| RPC `get_practitioner_patients(practitioner_uuid uuid)` | existe (solo `POST` → VOLATILE). Cuerpo no versionado; filas que espera el portal: `relation_id, patient_id, patient_email, patient_name, status, invited_at, accepted_at` |
| CHECK `food_logs.meal` | no visible por OpenAPI. Valores reales: `desayuno` 268 · `snack1` 132 · `comida` 546 · `snack2` 127 · `cena` 415 · `snack3` 60 (todos dentro del CHECK de 009) |

## Deriva inversa: en migraciones pero NO en prod

| Objeto | Migración | Impacto |
|---|---|---|
| `progress_photos.notes` | 004 | Ninguno: el móvil no la escribe. Se deja documentada; 043 no la agrega a prod (sería un cambio, no un no-op). |
| `is_practitioner_of_pending_or_active(uuid)` | 014 | Ninguno: nada la referencia después de 042. |

## Problemas del historial de migraciones (resueltos para el replay local)

1. **`schedule_overrides.sql` sin prefijo numérico**: el CLI lo salta (`file name must match pattern "<timestamp>_name.sql"`) y **012 falla** (`relation "schedule_overrides" does not exist`, 42P01). Se renombró a **`000_schedule_overrides.sql`** (solo depende de `auth.users`). Con `0115_…` el replay funcionaba pero `supabase migration up` fallaba, porque el CLI compara versiones como texto (`"011" < "0115"`) mientras los archivos ordenan `0115_…` antes de `011_…` (`'5' < '_'`).
2. **023 usa `user_profiles.display_name` antes de que 026 lo cree** (en prod se añadió desde el dashboard). Se agregó `ADD COLUMN IF NOT EXISTS display_name` al inicio de 023 (no-op en prod).
3. **012 crea "Practitioners can view patient journal"** (lectura del journal por el profesional), pero 042 afirma que esa policy nunca existió en prod. No se puede verificar por OpenAPI. La **045** la retira con `DROP POLICY IF EXISTS` (el journal es privado por contrato; el portal no lo lee).
4. **No usar `supabase db push` contra prod** sin revisar antes `supabase_migrations.schema_migrations`: las migraciones se aplicaron a mano desde el SQL editor y el historial del CLI probablemente no refleja la realidad.

## Evidencia sobre el CHECK de `gym_sessions.routine_type` (hipótesis C3 de la auditoría)

- `gym_sessions.routine_type` en prod: `upper_a` 1 · `lower_a` 1 · `lower_b` 1 (solo valores legacy).
- `schedule_overrides.routine_type`: `lower_a` 4 · `lower_b` 3 · **`fb_a` 1**.
- Es decir, hay un usuario con rutina `fb_a` y **ninguna sesión `fb_a` guardada**: consistente con que el CHECK legacy de 001 rechaza el INSERT. En local, 047 encontró y eliminó `gym_sessions_routine_type_check`. **Confirmar en prod** con la consulta 3 de `prod-verification-queries.sql`.

## Hallazgo de seguridad (verificado en local, probable en prod)

`appointment_slots` (028) es una vista `security_invoker = false` sobre `appointments`, **auto-actualizable**, y Supabase concede `ALL` por default a `anon`/`authenticated` en `public`. En local, `anon` tiene `INSERT, UPDATE, DELETE, TRUNCATE` sobre la vista. Ver `scripts/verify-rls-local.mjs` (sección "appointment_slots") para la prueba empírica. La **049** revoca la escritura. Verificar en prod con la consulta 5 de `prod-verification-queries.sql`.

## Conteos (HEAD, `count=exact`)

| Tabla | Filas |
|---|---|
| `diet_configs` | 46 (15 activas con `prescribed_by` no nulo) |
| `notification_prefs` | 20 |
| `progress_photos` | 12 |
| `journal_entries` | 9 |
| `ai_usage_logs` | 14 |
| `patient_routines` | 0 |

Valores categóricos (agregados): `user_profiles.role` admin 1 · practitioner 3 · user 35 · `practitioner_patients.status` active 16 · inactive 1 · `appointments.status` scheduled 27 · cancelled 1 · `practitioners.kind` nutricion 5 · `habits.type` daily_check 127 · quantity 39 · weekly_frequency 26.

## RPCs en prod

| Función | Parámetros | Métodos |
|---|---|---|
| `get_patient_for_practitioner` | `practitioner_uuid uuid, patient_uuid uuid` | GET, POST (STABLE) |
| `get_practitioner_patients` | `practitioner_uuid uuid` | POST |
| `get_user_by_email` | `email_input text` | POST |
| `initialize_user_data` | `p_user_id uuid` | POST |
| `is_practitioner_of` | `patient_uuid uuid` | POST |
| `is_practitioner_of_kind` | `patient_uuid uuid, want_kind text` | POST |
| `is_practitioner_of_kind_pending_or_active` | `patient_uuid uuid, want_kind text` | POST |

## Tablas y columnas en prod

### `ai_usage_logs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | sí |  |  |
| endpoint | text | NOT NULL |  |  |
| model | text | NOT NULL |  |  |
| input_tokens | integer | NOT NULL | `0` |  |
| output_tokens | integer | NOT NULL | `0` |  |
| cache_creation_input_tokens | integer | NOT NULL | `0` |  |
| cache_read_input_tokens | integer | NOT NULL | `0` |  |
| created_at | timestamp with time zone | NOT NULL | `now()` |  |

### `appointment_slots`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| practitioner_id | uuid | sí |  | FK → practitioners.id |
| starts_at | timestamp with time zone | sí |  |  |
| duration_minutes | integer | sí |  |  |

### `appointments`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| practitioner_id | uuid | NOT NULL |  | FK → practitioners.id |
| patient_id | uuid | sí |  |  |
| patient_name | text | NOT NULL |  |  |
| patient_email | text | sí |  |  |
| starts_at | timestamp with time zone | NOT NULL |  |  |
| duration_minutes | integer | NOT NULL | `50` |  |
| status | text | NOT NULL | `scheduled` |  |
| notes | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| google_event_id | text | sí |  |  |
| google_calendar_connection_id | uuid | sí |  | FK → practitioner_calendar_connections.id |

### `barcode_cache`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| barcode | text | NOT NULL |  |  |
| product_data | jsonb | NOT NULL |  |  |
| source | text | NOT NULL | `openfoodfacts` |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |

### `coach_dashboard_greetings`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| date | date | NOT NULL |  |  |
| message | text | NOT NULL |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `consultation_notes`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| practitioner_id | uuid | NOT NULL |  | FK → practitioners.id |
| patient_id | uuid | NOT NULL |  |  |
| appointment_id | uuid | sí |  | FK → appointments.id |
| note_date | date | NOT NULL | `CURRENT_DATE` |  |
| body | text | NOT NULL |  |  |
| tags | text[] | NOT NULL |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |

### `custom_foods`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| name | text | NOT NULL |  |  |
| group_type | text | NOT NULL |  |  |
| portion | text | NOT NULL |  |  |
| note | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `daily_quotes`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| date | date | NOT NULL |  | PK |
| quote | text | NOT NULL |  |  |
| author | text | sí |  |  |
| source | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `diet_configs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| effective_date | date | NOT NULL |  |  |
| verdura | integer | NOT NULL | `4` |  |
| fruta | integer | NOT NULL | `2` |  |
| carb | integer | NOT NULL | `4` |  |
| leguminosa | integer | NOT NULL | `1` |  |
| proteina | integer | NOT NULL | `8` |  |
| grasa | integer | NOT NULL | `6` |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| prescribed_by | uuid | sí |  | FK → practitioners.id |
| version | integer | NOT NULL | `1` |  |
| active | boolean | NOT NULL | `true` |  |
| notes | text | sí |  |  |
| active_meals | jsonb | NOT NULL |  |  |
| meal_budgets | jsonb | sí |  |  |

### `exercises`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | text | NOT NULL |  | PK |
| name | text | NOT NULL |  |  |
| gif_url | text | NOT NULL |  |  |
| body_part | text | sí |  |  |
| target | text | sí |  |  |
| equipment | text | sí |  |  |
| secondary_muscles | text[] | sí |  |  |
| instructions | text[] | sí |  |  |
| description | text | sí |  |  |
| difficulty | text | sí |  |  |
| category | text | sí |  |  |
| instructions_es | text[] | sí |  |  |
| translated_at | timestamp with time zone | sí |  |  |
| last_synced_at | timestamp with time zone | sí | `now()` |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `expo_push_tokens`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| token | text | NOT NULL |  |  |
| platform | text | NOT NULL |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| last_used_at | timestamp with time zone | sí | `now()` |  |

### `favorite_meals`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | sí |  |  |
| name | text | NOT NULL |  |  |
| meal | text | sí |  |  |
| items | jsonb | NOT NULL |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `food_equivalents`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| name | text | NOT NULL |  |  |
| portion | text | NOT NULL |  |  |
| weight_g | integer | sí |  |  |
| category_smae | text | NOT NULL |  |  |
| verdura | numeric | sí | `0` |  |
| fruta | numeric | sí | `0` |  |
| carb | numeric | sí | `0` |  |
| proteina | numeric | sí | `0` |  |
| grasa | numeric | sí | `0` |  |
| leguminosa | numeric | sí | `0` |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `food_logs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | sí |  |  |
| date | date | NOT NULL |  |  |
| meal | text | NOT NULL |  |  |
| group_type | text | NOT NULL |  |  |
| quantity | numeric | NOT NULL |  |  |
| food_name | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| favorite_name | text | sí |  |  |

### `gym_sessions`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | sí |  |  |
| date | date | NOT NULL |  |  |
| routine_type | text | NOT NULL |  |  |
| cardio_minutes | integer | sí |  |  |
| cardio_speed | numeric | sí |  |  |
| notes | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `habit_logs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| habit_id | uuid | sí |  | FK → habits.id |
| user_id | uuid | sí |  |  |
| date | date | NOT NULL |  |  |
| value | numeric | sí |  |  |
| completed | boolean | sí | `false` |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `habits`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | sí |  |  |
| name | text | NOT NULL |  |  |
| type | text | NOT NULL |  |  |
| target_value | numeric | sí |  |  |
| unit | text | sí |  |  |
| active | boolean | sí | `true` |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `journal_entries`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| date | date | NOT NULL |  |  |
| free_text | text | sí |  |  |
| questions | jsonb | sí |  |  |
| skips_used | integer | sí | `0` |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |

### `journal_used_questions`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| question_index | integer | NOT NULL |  |  |
| date_used | date | NOT NULL |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `library_templates`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| practitioner_id | uuid | NOT NULL |  | FK → practitioners.id |
| kind | text | NOT NULL |  |  |
| title | text | NOT NULL |  |  |
| body | text | NOT NULL | `` |  |
| plan_equivs | jsonb | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |

### `notification_prefs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| user_id | uuid | NOT NULL |  | PK |
| daily_reminder_enabled | boolean | NOT NULL | `false` |  |
| daily_reminder_time | time without time zone | NOT NULL | `20:30:00` |  |
| streak_alert_enabled | boolean | NOT NULL | `false` |  |
| streak_alert_time | time without time zone | NOT NULL | `21:45:00` |  |
| gym_reminder_enabled | boolean | NOT NULL | `false` |  |
| gym_reminder_time | time without time zone | NOT NULL | `07:30:00` |  |
| updated_at | timestamp with time zone | NOT NULL | `now()` |  |

### `patient_routine_exercises`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| routine_id | uuid | NOT NULL |  | FK → patient_routines.id |
| day_key | text | NOT NULL |  |  |
| order_index | integer | NOT NULL |  |  |
| exercise_db_id | text | NOT NULL |  | FK → exercises.id |
| sets | integer | NOT NULL | `3` |  |
| reps | text | NOT NULL | `10` |  |
| rest_seconds | integer | NOT NULL | `90` |  |
| tip_es | text | sí |  |  |
| created_at | timestamp with time zone | NOT NULL | `now()` |  |

### `patient_routines`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| prescribed_by | uuid | NOT NULL |  | FK → practitioners.id |
| name | text | NOT NULL |  |  |
| schedule | jsonb | NOT NULL |  |  |
| notes | text | sí |  |  |
| version | integer | NOT NULL | `1` |  |
| active | boolean | NOT NULL | `true` |  |
| created_at | timestamp with time zone | NOT NULL | `now()` |  |
| updated_at | timestamp with time zone | NOT NULL | `now()` |  |

### `plate_analysis_logs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| meal | text | sí |  |  |
| analysis_result | jsonb | NOT NULL |  |  |
| reviewed_by | uuid | sí |  | FK → practitioners.id |
| reviewed_at | timestamp with time zone | sí |  |  |
| corrections | jsonb | sí |  |  |
| applied | boolean | sí | `false` |  |
| applied_at | timestamp with time zone | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `practitioner_calendar_connections`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| practitioner_id | uuid | NOT NULL |  | FK → practitioners.id |
| provider | text | NOT NULL | `google` |  |
| access_token | text | NOT NULL |  |  |
| refresh_token | text | NOT NULL |  |  |
| token_expiry | timestamp with time zone | NOT NULL |  |  |
| calendar_id | text | NOT NULL | `primary` |  |
| connected_at | timestamp with time zone | NOT NULL | `now()` |  |
| google_email | text | sí |  |  |
| display_label | text | sí |  |  |
| is_write_target | boolean | NOT NULL | `false` |  |
| read_enabled | boolean | NOT NULL | `true` |  |
| degraded_at | timestamp with time zone | sí |  |  |

### `practitioner_patients`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| practitioner_id | uuid | NOT NULL |  | FK → practitioners.id |
| patient_id | uuid | NOT NULL |  |  |
| status | text | NOT NULL | `pending` |  |
| invited_at | timestamp with time zone | sí | `now()` |  |
| accepted_at | timestamp with time zone | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `practitioners`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| display_name | text | NOT NULL |  |  |
| license_number | text | sí |  |  |
| specialty | text | sí |  |  |
| clinic_name | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |
| active | boolean | NOT NULL | `true` |  |
| address | text | sí |  |  |
| schedule | jsonb | sí |  |  |
| default_duration | integer | NOT NULL | `60` |  |
| inactivity_threshold_days | integer | NOT NULL | `7` |  |
| min_adherence_pct | integer | NOT NULL | `60` |  |
| kind | text | NOT NULL | `nutricion` |  |

### `progress_photos`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| date | date | NOT NULL |  |  |
| photo_type | text | NOT NULL |  |  |
| photo_url | text | NOT NULL |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `routine_blueprint_exercises`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| template_key | text | NOT NULL |  | FK → routine_blueprints.template_key |
| day_key | text | NOT NULL |  |  |
| order_index | integer | NOT NULL |  |  |
| exercise_db_id | text | NOT NULL |  | FK → exercises.id |
| sets | integer | NOT NULL |  |  |
| reps | text | NOT NULL |  |  |
| rest_seconds | integer | sí | `90` |  |
| tip_es | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `routine_blueprints`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| template_key | text | NOT NULL |  | PK |
| name | text | NOT NULL |  |  |
| description | text | sí |  |  |
| best_for | text | sí |  |  |
| goal | text | NOT NULL |  |  |
| experience_min | text | NOT NULL |  |  |
| days_per_week | integer | NOT NULL |  |  |
| equipment | text | NOT NULL |  |  |
| schedule | jsonb | NOT NULL |  |  |
| active | boolean | NOT NULL | `true` |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |

### `schedule_overrides`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| date | date | NOT NULL |  |  |
| routine_type | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `session_sets`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| session_id | uuid | sí |  | FK → gym_sessions.id |
| exercise_id | text | NOT NULL |  |  |
| set_number | integer | NOT NULL |  |  |
| lbs | numeric | sí |  |  |
| reps | integer | sí |  |  |
| feeling | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |

### `user_exercise_weights`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| exercise_id | text | NOT NULL |  |  |
| weight_lbs | numeric | sí |  |  |
| updated_at | timestamp with time zone | sí | `now()` |  |

### `user_profiles`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | NOT NULL |  |  |
| height_cm | numeric | sí |  |  |
| goal_weight_kg | numeric | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| updated_at | timestamp with time zone | sí | `now()` |  |
| role | text | NOT NULL | `user` |  |
| display_name | text | sí |  |  |
| coach_tone | text | sí | `sereno` |  |
| coach_style | text | sí | `equilibrado` |  |
| gym_goal | text | sí |  |  |
| gym_experience | text | sí |  |  |
| gym_days_per_week | integer | sí |  |  |
| gym_session_minutes | integer | sí |  |  |
| gym_equipment | text | sí |  |  |
| gym_injuries | text[] | sí |  |  |
| active_template_key | text | sí | `upper_lower_4d` |  |
| gym_onboarding_completed_at | timestamp with time zone | sí |  |  |
| sex | text | sí |  |  |
| dob | date | sí |  |  |
| diet_type | text | sí |  |  |
| allergies | text[] | sí |  |  |
| onboarding_completed_at | timestamp with time zone | sí |  |  |
| tier | text | NOT NULL | `pro` |  |
| goal_type | public.patient_goal_type | sí |  | enum: bajar_grasa, ganar_musculo, mantenimiento, rendimiento |
| goal_body_fat_pct | numeric | sí |  |  |
| goal_muscle_kg | numeric | sí |  |  |
| goal_baseline_weight_kg | numeric | sí |  |  |
| goal_baseline_body_fat_pct | numeric | sí |  |  |
| goal_baseline_muscle_kg | numeric | sí |  |  |
| goal_bmi | numeric | sí |  |  |
| goal_fat_mass_kg | numeric | sí |  |  |
| birth_date | date | sí |  |  |
| gender | text | sí |  |  |
| diet_type_other | text | sí |  |  |
| gym_injuries_other | text | sí |  |  |

### `weight_logs`

| Columna | Tipo | Nulo | Default | Notas |
|---|---|---|---|---|
| id | uuid | NOT NULL | `gen_random_uuid()` | PK |
| user_id | uuid | sí |  |  |
| date | date | NOT NULL |  |  |
| weight_kg | numeric | NOT NULL |  |  |
| notes | text | sí |  |  |
| created_at | timestamp with time zone | sí | `now()` |  |
| muscle_mass_kg | numeric | sí |  |  |
| body_fat_mass_kg | numeric | sí |  |  |
| body_fat_percentage | numeric | sí |  |  |
| inbody_photo_url | text | sí |  |  |
