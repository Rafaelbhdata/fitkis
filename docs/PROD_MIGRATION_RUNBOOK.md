# Runbook: migraciones Athlete 360 (043–049) en PRODUCCIÓN — plan B

> Frente S · 15-dic-2026. Úsalo **solo si staging no sale** o, ya probado en staging, para el pase final.
> La BD de producción (`lfch…`) la comparte la app publicada (build #27, ~10 usuarios activos/semana).
> **Nada de este documento se ejecuta sin la autorización expresa de Rafael (§1).**
> Todo lo marcado "verificado" se probó en Supabase local (`scripts/staging/local-sim`) el 15-dic con las
> migraciones de `feat/athlete360-a` @ `46367ff`.

## 0. Resumen del plan

1. Prechecks de solo lectura y evidencia (§3).
2. Backup lógico **verificado** restaurándolo en local (§4).
3. Aplicar 043 → 048 de una en una, cada archivo en su propia transacción, con verificación entre cada una (§5).
4. Desplegar el web nuevo (lee `practitioners_public` con fallback) y **después** aplicar 049 (§5.4).
5. Validación de RLS y humo con el build #27 (§6). Rollback por migración disponible (§7).

Duración estimada: 45–60 min (la aplicación en sí son segundos; el tiempo es backup, verificación y humo).

## 1. Checklist de autorización expresa de Rafael (gate)

No se conecta nadie a prod con permisos de escritura hasta que **todas** estén marcadas:

- [ ] Rafael autorizó **por escrito** (chat/mensaje con fecha y hora) aplicar 043–049 en producción, en la ventana elegida.
- [ ] Ventana de bajo uso acordada (p.ej. 23:00–01:00 CDMX) y nadie más está aplicando cambios a la BD (Frentes A/B/C/D en pausa).
- [ ] Las migraciones a aplicar son **exactamente** las probadas: `sha256sum supabase/migrations/04[3-9]_*.sql` coincide con lo validado en staging/local (anotar hashes aquí).
- [ ] Staging (o el local-sim) pasó `01`→`05` y `rls-audit` 13/13 con esos mismos archivos.
- [ ] Prechecks (§3) corridos y guardados; nada inesperado (o discutido con Rafael).
- [ ] Backup (§4) hecho **y restaurado en local** con conteos idénticos; SHA256SUMS guardado; ubicación cifrada fuera del repo.
- [ ] Web de `feat/athlete360` listo para desplegar a producción (lee `practitioners_public` con fallback) y su deploy autorizado.
- [ ] Rollback SQL (`scripts/prod-migration/rollback/`) revisado y a la mano; responsable de decidir rollback: Rafael.
- [ ] Rafael (o tester) disponible con un iPhone con **build #27 de App Store** para el humo (§6.3).

## 2. Estado conocido de producción

Hechos (lecturas de solo lectura del 15-dic: auditoría, snapshot del Frente A `docs/schema/prod-snapshot-2026-12-15.md`, y las mías):

- Aplicadas: 001–042, `schedule_overrides.sql` y `20260525130000_ai_usage_logs.sql` — **a mano** (SQL editor), así que el
  historial de la CLI (`supabase_migrations.schema_migrations`) probablemente está vacío o incompleto. **No verificado.**
- Deriva conocida: `user_profiles.tier/goal_*/gender/birth_date`, `weight_logs` composición, `notification_prefs`,
  RPC `get_practitioner_patients`, CHECK de `food_logs.meal`; al revés, `progress_photos.notes` no existe en prod.
- Hipótesis C3 (CHECK legacy de `gym_sessions.routine_type`): confirmada en un replay de las migraciones (insert `fb_a`
  rechazado); en prod hay que verlo con la consulta 3 de `prod-verification-queries.sql`.
- Hallazgo urgente del Frente A: `appointment_slots` permite UPDATE/DELETE a `anon` (lo corrige 049).
- Buckets: `progress-photos` e `inbody-scans` (privados). No hay `plate-analysis`.
- Catálogos: food_equivalents 2,637 · exercises 1,394 · routine_blueprints 12 · routine_blueprint_exercises 253 · daily_quotes 32.

No verificado: plan de la org (¿hay backups diarios del dashboard?), versión de Postgres, cuerpos reales de
`handle_new_user`/`get_practitioner_patients`, si existe la policy de 012 que deja al profesional leer el journal.

## 3. Prechecks (solo lectura)

Preparar la sesión (Git Bash, raíz del repo web con `feat/athlete360` ya mergeada):

```bash
read -rs -p "PROD_DB_URL (Session pooler, percent-encoded, ?sslmode=require): " PROD_DB_URL; echo; export PROD_DB_URL
IMG=public.ecr.aws/supabase/postgres:17.6.1.132        # imagen ya presente en esta máquina (trae psql/pg_dump 17.6)
psqlp() { MSYS_NO_PATHCONV=1 docker run --rm -i --entrypoint psql "$IMG" "$PROD_DB_URL" "$@"; }
EV="$USERPROFILE/fitkis-backups/$(date +%Y%m%d-%H%M)"; mkdir -p "$EV"
```

(`psql` no está instalado en la máquina; se usa el de la imagen de Supabase vía Docker — verificado. La URL viaja
como argumento del contenedor: no correr esto en una máquina compartida.)

```bash
psqlp -f - < docs/schema/prod-verification-queries.sql > "$EV/precheck-verification.txt"     # Frente A, solo SELECT
supabase db query --db-url "$PROD_DB_URL" -o table -f scripts/staging/sql/rls-audit.sql > "$EV/precheck-rls-audit.txt"
supabase db query --db-url "$PROD_DB_URL" -o json  -f scripts/staging/sql/row-counts.sql > "$EV/precheck-counts.json"
```

Qué mirar:
1. `schema_migrations`: ¿existe? ¿qué versiones tiene? (decide §8).
2. CHECK de `routine_type` y de `food_logs.meal`; policies de `journal_entries` / `progress_photos`.
3. `rls-audit` **antes** (esperado): #2 falla (tablas nuevas no existen), #5 falla (policy pública), #6 falla (no hay
   vista), #7 falla (escritura en `appointment_slots`), #9 probablemente falla (search_path), #10 falla si C3 es cierta.
   Todo lo demás debería ser `true` (la consulta corre bien sobre un esquema sin 043–049: verificado).
   Cualquier otra falla → parar y revisar con Rafael.
4. Columnas que 046 agrega (`activity_level`, `units`, `locale`, `primary_sport`, `secondary_sports`, `goals_secondary`,
   `target_date`) **no deben existir** ya (si existen, ajustar `046_down.sql` antes de seguir).

## 4. Backup verificable

### 4.1 Hacer el backup (Docker requerido por `supabase db dump`)

```bash
supabase db dump --db-url "$PROD_DB_URL" --role-only            -f "$EV/roles.sql"
supabase db dump --db-url "$PROD_DB_URL"                        -f "$EV/schema.sql"
supabase db dump --db-url "$PROD_DB_URL" --data-only --use-copy -f "$EV/data.sql"
supabase db query --db-url "$PROD_DB_URL" -o json -f scripts/staging/sql/capture-auth-storage-extras.sql > "$EV/extras.json"
node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8");const j=JSON.parse(s.slice(s.indexOf("{")));require("fs").writeFileSync(process.argv[2],j.rows.map(r=>r.stmt).join("\n")+"\n")' "$EV/extras.json" "$EV/extras.sql"
supabase db query --db-url "$PROD_DB_URL" -o json -f scripts/staging/sql/row-counts.sql > "$EV/counts.json"
(cd "$EV" && sha256sum roles.sql schema.sql data.sql extras.sql counts.json > SHA256SUMS)
```

- **Por qué `extras.sql`:** `supabase db dump` excluye los esquemas `auth` y `storage`, así que el dump de schema
  **no trae** las policies de `storage.objects` ni el trigger `on_auth_user_created`. Verificado: sin extras, la
  restauración queda sin las 12 policies de Storage y sin alta de usuarios.
- `data.sql` sí incluye `auth.users` y `storage.objects` (metadatos; los archivos de Storage **no** se respaldan
  así — no los tocan estas migraciones).
- **Nunca** usar `supabase db dump --dry-run` con prod: imprime el password en claro.
- `data.sql` contiene datos personales y de salud: guardar en disco cifrado (BitLocker o 7z AES), fuera del repo y
  fuera de carpetas sincronizadas/compartidas; no subirlo a chats ni artefactos; borrar al cerrar la retención acordada.
- Si la org es Pro: confirmar además en Dashboard → Database → Backups que hay un backup diario reciente (no verificado).

### 4.2 Verificar el backup restaurándolo en local (nunca en prod)

```bash
supabase start  --workdir scripts/staging/local-sim        # si no está arriba (puertos 5743x)
supabase db reset --workdir scripts/staging/local-sim      # BD vacía (este workdir no tiene migraciones)
docker restart supabase_kong_fitkis-staging-sim             # evita 502 del gateway tras el reset
(cat "$EV/roles.sql" "$EV/schema.sql"; echo "SET session_replication_role = replica;"; cat "$EV/data.sql"; \
 echo "SET session_replication_role = DEFAULT;"; cat "$EV/extras.sql") \
 | docker exec -i supabase_db_fitkis-staging-sim psql -U supabase_admin -d postgres --single-transaction -v ON_ERROR_STOP=1 -q -f -
PGSSLMODE=disable supabase db query --db-url "postgresql://postgres:postgres@127.0.0.1:57432/postgres" -o json \
  -f scripts/staging/sql/row-counts.sql > "$EV/counts-restored.json"
node -e 'const fs=require("fs");const rd=f=>{const s=fs.readFileSync(f,"utf8");const j=JSON.parse(s.slice(s.indexOf("{")));return Object.fromEntries(j.rows.map(r=>[r.t,+r.n]))};const a=rd(process.argv[1]),b=rd(process.argv[2]);let d=0;for(const k of new Set([...Object.keys(a),...Object.keys(b)]))if(a[k]!==b[k]){d++;console.log("DIFF",k,a[k],b[k])}console.log(Object.keys(a).length,"tablas,",d,"diferencias")' "$EV/counts.json" "$EV/counts-restored.json"
```

Criterio: **0 diferencias**. Verificado en local: 50 tablas / 6,807 filas / 0 diferencias, y `05-verify-staging` 40/40
sobre la BD restaurada. Ojo (verificado): al restaurar se pierden los `REVOKE` de la 049 (los privilegios por default de
Supabase se re-otorgan); si algún día se restaura un backup posterior a la 049, **re-aplicar la 049** (es idempotente).

Al terminar: `supabase db reset --workdir scripts/staging/local-sim` para no dejar datos de producción en el Docker local.

## 5. Aplicación

### 5.1 Herramienta y por qué

Cada archivo con `psql --single-transaction -v ON_ERROR_STOP=1`: atómico (si algo falla no queda a medias), se
detiene en el primer error y no depende del historial de la CLI. 043–049 no tienen `BEGIN/COMMIT` propios
(verificado), así que la transacción única es la de psql.

**No usar `supabase db push` contra prod** salvo que `supabase migration list --db-url "$PROD_DB_URL"` muestre
como aplicadas en remoto **todas** las versiones ≤ 042 (ver §8). Con el historial vacío, `db push --include-all`
volvería a correr 001–042, y varias no son idempotentes: 013 (DELETE de duplicados), 023 (resetea el onboarding de
TODOS los usuarios, borra `display_name`/`coach_tone`, borra pesos "Peso inicial" y hábitos), 018/037/041 (UPDATEs).

`supabase db query -f` tampoco sirve para migraciones: ejecuta el archivo como sentencia preparada y rechaza varios
comandos (verificado).

### 5.2 Orden y compuertas

| Paso | Archivo | Riesgo para el build #27 | Compuerta para seguir |
|---|---|---|---|
| 1 | `043_baseline_drift.sql` | ninguno: en prod debe ser no-op | `rls-audit` igual al precheck; `\d user_profiles` sin columnas nuevas inesperadas |
| 2 | `044_nutrition_entries_targets.sql` | `food_logs.entry_id` nullable + FK compuesta MATCH SIMPLE: inserts viejos sin `entry_id` pasan (verificado) | insert/humo de comida en el iPhone (§6.3) o ver `max(created_at)` de `food_logs` seguir avanzando |
| 3 | `045_wellness.sql` | retira la policy de profesional sobre `journal_entries` (el portal no la lee) | `rls-audit` #4 = true |
| 4 | `046_assessment.sql` | solo columnas/tabla nuevas | — |
| 5 | `047_training.sql` | quita el CHECK legacy de `routine_type` → **arregla** guardar rutinas fb_a/ppl/… en el build #27 | `rls-audit` #10 = true |
| 6 | `048_coach_conversations.sql` | solo tablas nuevas | — |
| 7 | **Deploy web** `feat/athlete360` → producción | el web nuevo tolera BD sin 049 (vista con fallback) | humo del portal (§6.4) |
| 8 | `049_security_hardening.sql` | quita la lectura pública de `practitioners`: el móvil la lee solo como paciente vinculado → cubierto por la policy nueva (verificado: agendar, "Mi nutrióloga", invitaciones, nombre en dieta) | `rls-audit` 13/13; humo §6.3 "Mi nutrióloga" y `/agendar/<id>` público |

### 5.3 Comando por archivo (repetir para 043 … 048)

```bash
f=supabase/migrations/043_baseline_drift.sql
sha256sum "$f"                                              # debe coincidir con el checklist §1
psqlp --single-transaction -v ON_ERROR_STOP=1 -f - < "$f" 2>&1 | tee "$EV/apply-$(basename "$f" .sql).log"
supabase db query --db-url "$PROD_DB_URL" -o table -f scripts/staging/sql/rls-audit.sql | tee "$EV/audit-after-$(basename "$f" .sql).txt"
```

Si `psql` termina con error: la transacción se revirtió sola (nada que deshacer de **ese** archivo). Parar, guardar el
log y decidir con Rafael (las migraciones previas ya aplicadas pueden quedarse: todas son aditivas).

### 5.4 Web y luego 049

1. Deploy a producción del web (merge a `master` → Vercel Production) **con autorización**. Antes: confirmar que las
   variables de Production no cambiaron (ver `docs/STAGING.md` §5.4, comparación sin valores).
2. Humo del portal y de `/agendar/<id>` público (§6.4).
3. Aplicar `049_security_hardening.sql` con el mismo comando de §5.3.

## 6. Validación post-migración

### 6.1 Esquema y RLS (solo lectura)

```bash
supabase db query --db-url "$PROD_DB_URL" -o table -f scripts/staging/sql/rls-audit.sql   # esperado: 13/13 ok = true
psqlp -f - < docs/schema/prod-verification-queries.sql > "$EV/postcheck-verification.txt"
diff "$EV/precheck-verification.txt" "$EV/postcheck-verification.txt" | less              # solo cambios esperados de 043–049
supabase db query --db-url "$PROD_DB_URL" -o json -f scripts/staging/sql/row-counts.sql > "$EV/postcheck-counts.json"
```

`rls-audit` cubre: RLS en todas las tablas de `public`; tablas nuevas con policy de dueño; journal y coach IA sin
policy de profesional; `practitioners` sin policy pública; `practitioners_public` solo SELECT; `appointment_slots` y
`booking_rate_limits` sin escritura para anon/authenticated; `search_path` fijo en SECURITY DEFINER; sin CHECK legacy
de `routine_type`; buckets privados; trigger de alta presente; `is_practitioner_of` intacta.
Los conteos post deben ser ≥ a los del precheck en todas las tablas (ninguna pérdida).

El comportamiento por rol (dueño / profesional vinculado / no vinculado / anon / entrenador sin escritura de dieta /
Storage por carpeta) no se prueba en prod con usuarios reales: está cubierto por `05-verify-staging` (40/40) y por
`scripts/verify-rls-local.mjs` del Frente A (97/97) sobre las mismas migraciones.

### 6.2 Compatibilidad con el build #27 (consultas de `fitkis-mobile@master`)

| Pantalla / hook del build #27 | Consulta | Efecto de 043–049 | Verificado en local |
|---|---|---|---|
| Comida (`food/index`, `_plate-photo`) | `insert food_logs {meal, group_type, quantity, food_name, favorite_name}` | `entry_id` nullable, FK no valida NULL | ✔ insert forma vieja |
| Dashboard / listas | `select('*')` en `food_logs`, `diet_configs`, `weight_logs`, `habits`, `gym_sessions`… | columnas extra en el JSON, la app las ignora | ✔ |
| Gym (`session/[id]`) | `insert gym_sessions {routine_type: day_key}` | 047 acepta fb_a/ppl/… (hoy en prod fallan) | ✔ insert `fb_a` |
| Progresión | `session_sets.select('*, gym_sessions!inner(*)')` | sin FKs nuevas entre esas tablas | ✔ |
| Rutina | `routine_blueprint_exercises.select('…, exercise:exercises(…)')` | `training_plan_versions` apunta a `routine_blueprints`, no rompe el embed | ✔ |
| "Mi nutrióloga" (`useActivePractitioner`) | `practitioner_patients.select('…, practitioners(…)')` | 049: lo cubre "Linked patients can view their practitioners" | ✔ |
| Aviso de invitación (`usePractitionerNoticeName`) | idem con `status in (pending, active)` | idem (pending incluido) | ✔ |
| Agendar (`practitioner/agendar/[id]`) | `practitioners.select(id, display_name, …).eq(id).eq(active)` | paciente vinculado: OK | ✔ |
| Onboarding dieta | `diet_configs.select('…, practitioners:prescribed_by(display_name)')` | OK si la relación sigue pending/active; si se desvinculó, el nombre sale `null` (antes salía por la policy pública) | ✔ (vinculado) |
| Login | `practitioners.select('id').eq('user_id', me)` | policy de perfil propio, sin cambios | — |
| Tier / notificaciones | `user_profiles.select('tier')`, `notification_prefs` | 043 no-op en prod | ✔ |
| Journal | insert/update sin `kind` | `kind` nullable; UNIQUE(user_id, date) sin cambios | ✔ |
| Cancelar cita | `appointments.update({status: 'cancelled'})` | 049 no toca la tabla (solo la vista `appointment_slots`) | — |
| 16 endpoints `/api/*` | los sirve el web desplegado | contrato sin cambios según el Frente A (`smoke-api-local` 26/26) | — |

### 6.3 Humo en iPhone con el build #27 (App Store, cuenta real de prueba de Rafael)

Hoy → abre sin error · Tu plato → registrar un alimento SMAE y uno por código de barras · Gym → guardar una
sesión (idealmente de una rutina no Upper/Lower) · Hábitos → marcar uno · Peso → registrar · Journal → guardar
· Ajustes → abre · "Mi nutrióloga" → muestra a la profesional y abre agendar (si la cuenta está vinculada).

### 6.4 Humo web

`/login` → portal → lista de pacientes y detalle de uno · `/agendar/<id-de-una-profesional-activa>` en incógnito
carga horario · crear una cita de prueba y cancelarla.

Monitoreo 24 h: Supabase → Logs (API: picos de 401/403/`42501`, Postgres: errores), Vercel → Runtime errors de
`/api/*`, y `select max(created_at) from food_logs` / `gym_sessions` avanzando con uso real.

## 7. Rollback por migración

Antes de cualquier rollback: respaldar los datos nuevos que se perderían
(`supabase db dump --db-url "$PROD_DB_URL" --data-only --use-copy -f "$EV/data-before-rollback.sql"`).
Aplicar en orden inverso y solo lo necesario, con el mismo comando de §5.3 (`psqlp --single-transaction -v ON_ERROR_STOP=1 -f - < …`).
Todos probados en local con datos sembrados (049→044 sin errores, `food_logs` intactas; re-aplicar 043→049 después: 13/13 y 40/40).

| Migración | Archivo | Qué revierte | Qué NO revierte (a propósito) |
|---|---|---|---|
| 049 | `scripts/prod-migration/rollback/049_down.sql` | vuelve la policy pública de `practitioners` (032), quita la de pacientes vinculados, la función helper, la vista `practitioners_public` y `booking_rate_limits` | **no** re-otorga escritura sobre `appointment_slots` (reabriría la vulnerabilidad); deja el `search_path` fijo. Revertir antes el web si usa la vista/rate limit |
| 048 | `…/048_down.sql` | borra `coach_messages`, `coach_tool_writes`, `coach_conversations` | — |
| 047 | `…/047_down.sql` | borra `training_plan_versions`, `cardio_sessions`, columnas `rpe/rir/unit` | **no** restaura el CHECK legacy de `routine_type` (fallaría con filas fb_a y volvería a romper el gym del build #27) |
| 046 | `…/046_down.sql` | borra `athlete_assessments` y las 7 columnas de perfil | revisar §3.4 antes |
| 045 | `…/045_down.sql` | borra check-ins, hidratación, suplementos, `journal_entries.kind`, `hydration_target_ml` | **no** recrea la policy de 012 sobre el journal (privado por contrato; solo si Rafael lo pide) |
| 044 | `…/044_down.sql` | quita `food_logs.entry_id` (+FK/índice), borra `food_entries` y las columnas de macros de `diet_configs` | las filas de `food_logs` se conservan |
| 043 | — | en prod es no-op por diseño: no hay nada que revertir. Si el precheck mostrara que creó algo (p.ej. `notification_prefs` faltaba), **dejarlo**: lo usa el build #27 | — |

Último recurso (corrupción de datos, no de esquema): restaurar el backup de §4 **en un proyecto nuevo**, comparar y
copiar tablas puntuales; nunca restaurar encima de prod a ciegas. Si la org tiene backups diarios/PITR, esa es la vía
del dashboard (no verificado si está disponible).

## 8. Después

- Historial de la CLI (decisión de Rafael): si se quiere poder usar `supabase db push` en el futuro, marcar como
  aplicadas **todas** las versiones del repo, sin ejecutarlas:
  `supabase migration repair --db-url "$PROD_DB_URL" --status applied 000 001 002 … 049 20260525130000`
  y luego `supabase db push --db-url "$PROD_DB_URL" --dry-run` debe decir que no hay nada pendiente. Sin este paso,
  seguir usando §5.3 para futuras migraciones.
- Actualizar `context.md` (migraciones aplicadas, fecha, hashes) y `fitkis-mobile/docs/PROGRESS.md`.
- Guardar `$EV` (evidencia + backup) según la retención acordada y borrar la copia local de prod del Docker.

## 9. Prohibido en prod

`supabase db push` con historial incompleto · `supabase db reset --linked` · `supabase db dump --dry-run` (imprime el
password) · `supabase db query -f <migración>` (no soporta varios comandos) · correr `scripts/staging/*` (se niegan
por diseño) · editar policies a mano en el dashboard durante la ventana.
