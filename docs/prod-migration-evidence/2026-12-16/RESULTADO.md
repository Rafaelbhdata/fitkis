# Frente M · Migración de producción 043–048 · RESULTADO

- **Fecha real de ejecución:** 15-dic-2026 20:23–20:37 CDMX (= 16-dic-2026 02:23–02:37 UTC). La carpeta se llama `2026-12-16` por indicación del coordinador.
- **Repo / rama / HEAD:** `fitkis` · `feat/athlete360` · `a2d5bad` al iniciar (`6354069` al cerrar: solo entraron cambios de `CLAUDE.md`/`context.md`, ninguna migración).
- **BD:** producción (`lfch…`), Session pooler, rol `postgres`, PostgreSQL 17.6.
- **Runbook seguido:** `docs/PROD_MIGRATION_RUNBOOK.md` §1–§6 (sin §5.4 / 049). Las desviaciones están en la sección "Desviaciones del runbook".
- **Estado final:** **043, 044, 045, 046, 047 y 048 aplicadas en prod, sin errores.** 049 **no** se aplicó (no estaba autorizada; la aplica el coordinador después del deploy del web).

Comandos tal como se corrieron, sin secretos (`$PROD_DB_URL` viene de `.env.prod.local`; toda la salida pasó por un filtro que enmascara la URL y la contraseña):

```bash
IMG=public.ecr.aws/supabase/postgres:17.6.1.132
psqlp() { MSYS_NO_PATHCONV=1 docker run --rm -i --entrypoint psql "$IMG" "$PROD_DB_URL" "$@"; }
SB() { npx --no-install supabase "$@"; }   # CLI v2.104.0
```

---

## 0. Incidente de seguridad (lo reporto primero)

Al preparar la sesión, un comando que debía mostrar la cadena de conexión **enmascarada** la mostró completa (el `sed` no coincidió porque la URL no trae parámetros `?…`). Quedó **solo en la salida de la herramienta de esta sesión de Claude Code** (el transcript local). **No** está en ningún archivo del repo, de la evidencia ni del backup: se verificó con `grep -F` (0 coincidencias de la contraseña, de la URL y de la anon key en `docs/prod-migration-evidence/` y en la carpeta del backup).

**Recomendación:** rotar la contraseña de la BD de prod (Dashboard → Project Settings → Database → Reset database password) y actualizar `.env.prod.local`. Según el repo, ni el web ni el móvil usan esa contraseña (usan `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`); solo la usan `.env.prod.local` y los scripts de staging como origen opcional. Conviene hacerlo **después** de que el coordinador aplique la 049, o pasarle la nueva URL.

---

## 1. Checklist de autorización (runbook §1)

| Ítem | Estado |
|---|---|
| Autorización expresa de Rafael | ✅ **Parcial, por escrito en el chat (vía coordinador):** (1) backup verificable de prod y (2) aplicar **043 a 048**. **049 NO autorizada en este paso.** |
| Ventana de bajo uso / nadie más aplicando cambios | ⚠️ Ventana no acordada explícitamente; se ejecutó a las 20:32 CDMX. Antes de aplicar: 0 sesiones activas ajenas en `pg_stat_activity`, 0 transacciones de más de 1 min, 0 `idle in transaction`. |
| Migraciones = las probadas (hashes) | ✅ `git diff 46367ff HEAD -- supabase/migrations/` vacío (46367ff = commit probado en el local-sim según el runbook). Hashes abajo; el script de aplicación aborta si no coinciden. |
| Staging / local-sim pasó 01→05 y rls-audit 13/13 | ✅ Según `docs/STAGING.md` (Frente S; no lo re-ejecuté). Además hice un ensayo propio sobre un **clon exacto de prod** (§4.3). |
| Prechecks corridos y guardados | ✅ con 2 fallas fuera de la lista esperada (#4 y #12), analizadas en §3. Ninguna contradice lo que suponen 043–048. |
| Backup hecho y restaurado en local con conteos idénticos; SHA256SUMS | ✅ 38 tablas / 7,236 filas / 0 diferencias. ⚠️ **Sin cifrar todavía** (pendiente para Rafael, ver §4.1). |
| Web listo para desplegar | n/a en este paso (lo hace el coordinador antes de la 049). |
| Rollback revisado y a la mano | ✅ `scripts/prod-migration/rollback/044…048_down.sql` revisados; `046_down.sql` es válido tal cual (ninguna de sus 7 columnas existía antes). No se usó ninguno. |
| iPhone con build #27 para el humo §6.3 | ❌ No disponible para este frente: **humo en iPhone pendiente** (ver §6.3). |

Hashes (sha256) aplicados:

```
3f6ff2eb66b5900a3ee6fb7198ed8919873a07217b7bf4cb064fd8c896ca90da  043_baseline_drift.sql
c2940f8f251cd4797f5b97ee3fea4a8b1e5803fe9c51da0ada01920a5431dc69  044_nutrition_entries_targets.sql
e2077208dfa8d095f80a0b9f68a7e28f14d599f7705f892798f984f700d930fe  045_wellness.sql
2be9ed1927c932f1a7a78d36ff22b95cb922792b2f92809e1fd5e9340b44d06a  046_assessment.sql
3cdb6d6997caac974a222dd3c935a523de198842d4da756141954c9932e4083d  047_training.sql
109a120a44a3e42d4f163fd13ac16655ae2b72d601047d352def26ac34f9ecd6  048_coach_conversations.sql
b46cef90d07c3238e005f7962a5d7c844cb785f069aba44a4e298ce72fcbab17  049_security_hardening.sql   (NO aplicada)
```

---

## 2. Conexión

`SELECT current_user, version()` → `postgres`, `PostgreSQL 17.6 on aarch64`, `pg_is_in_recovery = f`. Todos los prechecks se corrieron con `SET default_transaction_read_only = on` antepuesto.

---

## 3. Prechecks (solo lectura) — ✅ OK con hallazgos

Comandos:

```bash
(echo "SET default_transaction_read_only = on;"; cat docs/schema/prod-verification-queries.sql) | psqlp -X -e -f - > precheck-verification.txt
SB db query --db-url "$PROD_DB_URL" -o table -f scripts/staging/sql/rls-audit.sql  > precheck-rls-audit.txt
SB db query --db-url "$PROD_DB_URL" -o json  -f scripts/staging/sql/row-counts.sql > precheck-counts.json
psqlp -X -f - < precheck de supuestos (columnas/objetos/referencias de 043–048) > precheck-supuestos-043-048.txt
```

### 3.1 Resultados que pidió el coordinador

**Consulta 5 — privilegios sobre la vista `appointment_slots` (CONFIRMA el hallazgo urgente del Frente A):**

| grantee | privilegios |
|---|---|
| `anon` | DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE |
| `authenticated` | DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE |
| `postgres` | (todos) |
| `service_role` | (todos) |

Y `information_schema.views`: `appointment_slots | is_updatable = YES | is_insertable_into = YES`. Es decir, **hoy `anon` puede escribir citas a través de la vista**. Sigue igual después de 043–048 (no la tocan); lo corrige la **049**.

**CHECK real de `gym_sessions.routine_type` (consulta 3, hipótesis C3 CONFIRMADA):**

```
gym_sessions_routine_type_check | CHECK ((routine_type = ANY (ARRAY['upper_a'::text, 'upper_b'::text, 'lower_a'::text, 'lower_b'::text])))
```

Datos actuales: `lower_a` 1, `lower_b` 1, `upper_a` 1 (3 sesiones en total; la última es del 17-jul-2026), todas de 7 caracteres → compatibles con el CHECK nuevo de la 047 (`char_length` 1..64). Tras la 047 quedó solo `gym_sessions_routine_type_len_check`.

### 3.2 Resto de lo que pide §3

1. **`supabase_migrations.schema_migrations` NO existe** (`relation does not exist`): el historial de la CLI está vacío → confirmado que `supabase db push` contra prod está **prohibido** (re-ejecutaría 001–042, incluida la 023).
2. `food_logs.meal` tiene su CHECK de 6 comidas (la 043 no lo toca). `favorite_meals.meal` ya era nullable.
3. **Policy de la 012 sobre el journal: SÍ existe en prod** (`journal_entries · "Practitioners can view patient journal"`, profesional con relación `active`). La 042 afirmaba que nunca existió. La 045 la retira por diseño (`DROP POLICY IF EXISTS`). `progress_photos` mantiene la suya ("Practitioners can view patient photos").
4. Columnas que agregan 044–047 (incluidas las 7 de la 046): **ninguna existía** → `046_down.sql` no necesita ajuste.
5. Supuestos de la 043 (debe ser no-op): **todos se cumplen** (las 16 columnas, el enum `patient_goal_type`, `notification_prefs`, `get_practitioner_patients(uuid)` y el CHECK de `food_logs.meal` ya existían).
6. Referencias que necesitan 044–048: `is_practitioner_of(uuid)`, PK de `practitioners`, PK/UNIQUE de `routine_blueprints.template_key`, `food_logs.user_id`, `journal_entries`, `session_sets`: todas presentes. Objetos que crean (`a360_touch_updated_at()`, `food_logs_entry_id_fkey`, `gym_sessions_routine_type_len_check`, índices): ninguno existía.
7. `statement_timeout = 2min`, `lock_timeout = 0` para `postgres`.

### 3.3 `rls-audit` antes

| # | ok | ¿Esperado por el runbook §3.3? |
|---|---|---|
| 1 RLS en todas las tablas | true | sí |
| 2 tablas nuevas existen | false (12 faltan) | sí |
| 3 policy de dueño en tablas nuevas | true (vacuo) | sí |
| **4 journal / coach sin policy de profesional** | **false** (`journal_entries: Practitioners can view patient journal`) | **no listado**, pero lo anticipa la propia 045 y la compuerta §5.2 del paso 3 ("rls-audit #4 = true") |
| 5 `practitioners` sin policy pública | false | sí |
| 6 vista `practitioners_public` | false | sí |
| 7 `appointment_slots` sin escritura anon/auth | false | sí |
| 8 `booking_rate_limits` sin privilegios | true | sí |
| 9 SECURITY DEFINER con search_path | false (6 funciones) | sí ("probablemente") |
| 10 sin CHECK legacy de routine_type | false | sí (C3) |
| 11 buckets privados | true | sí |
| **12 trigger `on_auth_user_created`** | **false** | **NO esperado** |
| 13 `is_practitioner_of()` intacta | true | sí |

**Análisis de #12 (por qué seguí):** en prod **no existe ningún trigger no interno en el esquema `auth`** y **no existe la función `handle_new_user()`** (sí existe `initialize_user_data(uuid)`, SECURITY DEFINER). Es deriva previa: el alta de perfiles la hace la app (de 49 usuarios, 39 tienen `user_profiles`; todas las altas desde el 23-sep tienen perfil). **Ninguna de 043–048 toca triggers de `auth` ni `handle_new_user`**, y la 049 solo ajusta `handle_new_user` "si existe". El criterio de paro del coordinador ("si un precheck contradice lo que asume una migración") no se cumple ni para #4 ni para #12, así que seguí y lo dejo documentado para Rafael.
**Consecuencia:** el "13/13" de §6.1 **no es alcanzable** aunque se aplique la 049: lo esperado tras la 049 es **12/13** (#12 en false), confirmado en el ensayo local (§4.3).

### 3.4 Hallazgos fuera del alcance de la migración (para Rafael / coordinador)

1. **Datos DEMO en producción (urgente):** 12 usuarios `@fitkis-demo.test` creados el **15-dic-2026 entre 17:41:50 y 17:42:05 CDMX**, con 3 filas en `practitioners`, 9 en `practitioner_patients`, 9 `diet_configs`, 1,279 `food_logs`, 86 `weight_logs` y 12 `user_profiles` (0 citas, 0 objetos de Storage). Coincide con `scripts/seed-demo-clinic.js`, que lee `.env.local` (= **producción**) y usa la contraseña fija `Demo1234!` escrita en el propio script. Riesgos: cuentas con contraseña pública (3 de ellas de profesional) y, mientras no esté la 049, esos 3 profesionales aparecen en la lectura pública de `practitioners` si están activos. **No borré nada** (fuera de mi autorización). El script trae `--delete` para borrarlos; decisión de Rafael. Ojo: el `food_logs` de prod (1,548 filas) es 83 % demo.
2. **`weight_logs` sin UNIQUE (user_id, date) en prod** (la 013 lo crea; en prod no existe; solo hay `idx_weight_logs_user_date` no único). `app/api/chat/route.ts:481` hace `upsert(..., { onConflict: 'user_id,date' })` → esa tool del coach **falla en prod** (error 42P10). Hay **3 grupos duplicados (6 filas)**, así que agregar el UNIQUE exige deduplicar antes. No lo toca ninguna de 043–049.
3. **Versiones de servicios de prod más nuevas que las de la CLI local:** GoTrue **v2.199.0** y Storage **1.109.3** en prod; la CLI v2.104 levanta GoTrue v2.189.0 / Storage v1.60.2. Con esas, la restauración del backup **falla** (ver §4.2). El runbook §4.2 debe indicar fijar las versiones.
4. 10 de 49 usuarios no tienen `user_profiles`: 1 se dio de alta el 20-sep y 9 antes del 17-ago (fuera de la ventana de 120 días que consulté). Desde el 23-sep todas las altas tienen perfil. Es coherente con que no haya trigger de alta; solo es informativo.

---

## 4. Backup — ✅ OK y verificado

### 4.1 Backup (§4.1)

Ubicación (fuera del repo, no sincronizada): **`C:\Users\Rafae\fitkis-backups\20261215-2023-prod-pre043\`** (3.1 MB). Hecho de 20:27:48 a 20:28:32 CDMX.

```bash
SB db dump --db-url "$PROD_DB_URL" --role-only            -f "$EV/roles.sql"
SB db dump --db-url "$PROD_DB_URL"                        -f "$EV/schema.sql"
SB db dump --db-url "$PROD_DB_URL" --data-only --use-copy -f "$EV/data.sql"
SB db query --db-url "$PROD_DB_URL" -o json -f scripts/staging/sql/capture-auth-storage-extras.sql > "$EV/extras.json"  # → extras.sql
SB db query --db-url "$PROD_DB_URL" -o json -f scripts/staging/sql/row-counts.sql > "$EV/counts.json"
(cd "$EV" && sha256sum roles.sql schema.sql data.sql extras.sql counts.json > SHA256SUMS)
```

Todos con código 0. `extras.sql`: 10 policies de Storage (4 `progress-photos` + 6 `inbody-scans`) y **0 triggers** (coherente con #12). Conteos del precheck vs. los del backup: 0 diferencias (no hubo escrituras durante el dump).

```
25873cec56a2cc6514e204f420231777f85c03da818caa7090cdcdfa89776ecd  roles.sql
ac56f57c891ad80760b51f58767162cf42298ee75192563a5db6d83af403be36  schema.sql
9291bd51aacf59c4c60fe958fa5fd5cc91189ed6516515d37a63169680a1a457  data.sql
ef47680ab68a355f39ea242709cf70317efef84161501d65edba5387108b05ba  extras.sql
c2f54d11822580517030fe4a9d0553fda2e11741fb0ea02f1290bac90e5fe7f4  counts.json
```

⚠️ **Pendiente para Rafael:** `data.sql` tiene datos personales y de salud y **está sin cifrar** (no puse contraseña porque no debo inventarla ni dejarla escrita). Cifrarlo (7z AES-256 o un volumen BitLocker) o moverlo a un disco cifrado, y borrarlo al terminar la retención acordada.

### 4.2 Verificación restaurando en local (§4.2)

Para no pisar el sim del Frente S (`fitkis-staging-sim`, en uso), levanté un Supabase local **propio y aislado**: project_id `fitkis-prod-restore`, puertos 5763x, workdir en el scratchpad de la sesión (copia del `config.toml` del local-sim con otro id y otros puertos).

1. **Intento 1 — falló de forma segura:** `ERROR: column "custom_claims_allowlist" of relation "custom_oauth_providers" does not exist`. Causa: el esquema `auth` de prod (GoTrue v2.199.0) es más nuevo que el del local (v2.189.0). Por `--single-transaction` se revirtió todo; el local quedó vacío.
2. **Intento 2 — OK:** reinicié el local con `.temp/gotrue-version = v2.199.0`, `.temp/storage-version = v1.109.3` y `.temp/postgres-version = 17.6.1.132` (las versiones de prod), con la BD vacía, y restauré con el comando del runbook:

```bash
(cat roles.sql schema.sql; echo "SET session_replication_role = replica;"; cat data.sql; \
 echo "SET session_replication_role = DEFAULT;"; cat extras.sql) \
 | docker exec -i supabase_db_fitkis-prod-restore psql -U supabase_admin -d postgres --single-transaction -v ON_ERROR_STOP=1 -q -f -
PGSSLMODE=disable SB db query --db-url "postgresql://postgres:postgres@127.0.0.1:57632/postgres" -o json -f scripts/staging/sql/row-counts.sql > counts-restored.json
```

Resultado: `rc=0`. **38 tablas en prod, 38 restauradas · 7,236 filas en prod, 7,236 restauradas · 0 diferencias.** También se restauraron las 10 policies de Storage y las 105 de `public` (igual que prod).

### 4.3 Ensayo extra sobre el clon exacto de prod (no lo pide el runbook)

Sobre esa misma BD restaurada apliqué 043→048 con el mismo comando que en prod: las 6 con `rc=0`, 11 tablas nuevas, 0 tablas con pérdida, y una `rls-audit` **idéntica** a la que después salió en prod. Después probé las escrituras del build #27 (§6.2) y, **solo en ese clon desechable**, la 049: `rc=0` y `rls-audit` **12/13** (falla solo #12). Al terminar destruí el clon (`supabase stop --no-backup`): 0 contenedores y 0 volúmenes `fitkis-prod-restore`. El sim del Frente S no se tocó.

---

## 5. Aplicación 043 → 048 (§5.1–5.3) — ✅ OK

Una migración por vez, con el script `apply.sh` de la sesión: verifica el hash (aborta si no coincide), acepta solo 043–048, y ejecuta:

```bash
(echo "SET lock_timeout = '10s';"; cat "$f") | psqlp -X --single-transaction -v ON_ERROR_STOP=1 -f - > apply-<migración>.log
SB db query --db-url "$PROD_DB_URL" -o table -f scripts/staging/sql/rls-audit.sql > audit-after-<migración>.txt
```

| # | Migración | Inicio–fin (UTC, 16-dic) | psql | Columnas en `public` | NOTICEs relevantes | Compuerta |
|---|---|---|---|---|---|---|
| 1 | `043_baseline_drift` | 02:32:48–02:32:51 | **0** | 329 → **329** (no-op) | 15× "already exists, skipping" | ✅ `rls-audit` **idéntica** al precheck (`diff` vacío) |
| 2 | `044_nutrition_entries_targets` | 02:33:03–02:33:06 | **0** | 329 → 355 (+26) | — | ✅ `food_logs.entry_id` nullable, FK `(entry_id,user_id)` **MATCH SIMPLE** (`confmatchtype = s`); insert de forma vieja probado en el clon (§6.2). Ver nota de `food_logs` abajo |
| 3 | `045_wellness` | 02:33:23–02:33:26 | **0** | 355 → 396 (+41) | trigger "does not exist, skipping" (normal) | ✅ `rls-audit` **#4 = true** |
| 4 | `046_assessment` | 02:33:38–02:33:40 | **0** | 396 → 413 (+17) | idem | — (no tiene) |
| 5 | `047_training` | 02:33:50–02:33:53 | **0** | 413 → 437 (+24) | `Eliminando CHECK legacy de gym_sessions: gym_sessions_routine_type_check` | ✅ `rls-audit` **#10 = true** |
| 6 | `048_coach_conversations` | 02:34:03–02:34:06 | **0** | 437 → 453 (+16) | idem | — (no tiene) |

No hubo errores, no se esperó por locks y **no se usó ningún rollback**.

Nota de la compuerta 044 ("`max(created_at)` de `food_logs` sigue avanzando"): a las 02:36:59 UTC aún no había filas nuevas después de la 044 (la última real es de 00:04 UTC). Es por falta de uso en esos minutos, no por un error: el insert de la forma vieja se probó en el clon. **Pendiente: confirmarlo con uso real** (monitoreo de 24 h).

---

## 6. Validación post-migración

### 6.1 Esquema, RLS y conteos — ✅ OK (con la salvedad de #12)

**`rls-audit` final (tras 048): 7/13 en `true`.** Coincide exactamente con lo esperado antes de la 049 y con el ensayo del clon:

| # | ok | Por qué |
|---|---|---|
| 1, 3, 4, 8, 10, 11, 13 | **true** | — |
| 2 | false | falta solo `booking_rate_limits` → la crea la **049** |
| 5, 6, 7, 9 | false | los corrige la **049** (policy pública, vista, escritura en `appointment_slots`, search_path) |
| 12 | false | **deriva previa**: no hay trigger de alta en prod; **ninguna migración lo corrige** |

Esperado tras la 049: **12/13** (no 13/13), verificado en el clon.

**`prod-verification-queries.sql` pre vs. post** (`postcheck-verification.diff`): solo cambios esperados de 043–048:
- CHECKs de `public`: 29 → 83 (sale el CHECK legacy de `routine_type`, entra `gym_sessions_routine_type_len_check`; CHECKs nuevos en `session_sets`, `journal_entries.kind`, `user_profiles` y `diet_configs`, y los de las tablas nuevas).
- Policies (`public` + `storage`): 115 → 135 (+21 nuevas: dueño y lectura de profesional; −1: la de journal de la 012).
- RLS activo en las 11 tablas nuevas (34 → 45 tablas, todas con `relrowsecurity = t`).
- FKs hacia `auth.users`: +11 (`ON DELETE CASCADE`). Triggers: +3 (`a360_touch_updated_at`).
- **Sin cambios** en: privilegios de `appointment_slots`, funciones SECURITY DEFINER y su `search_path`, el cuerpo de `get_practitioner_patients`, policies de Storage.

**Conteos (`postcheck-counts-compare.txt`):** antes 38 tablas / 7,236 filas → después 49 tablas / 7,236 filas. **0 tablas con pérdida**, 0 cambios en las existentes; 11 tablas nuevas, todas vacías.

### 6.2 Compatibilidad con el build #27 (`fitkis-mobile@master`, 0801d25) — ✅ OK

Consultas literales tomadas con `git show master:…` (sin tocar el working tree del otro agente).

**a) En PROD, solo lectura:** `GET /rest/v1/…` como `anon` con `limit=0` (no devuelve filas; obliga a PostgREST a resolver los embeds con la caché de esquema ya recargada tras el DDL). **22/22 respondieron 200** (`postcheck-build27-postgrest.txt`): `session_sets *,gym_sessions!inner(*)`, `diet_configs …practitioners:prescribed_by(display_name)`, `routine_blueprint_exercises …exercise:exercises(…)` (onboarding y `useUserRoutine`), `practitioner_patients …practitioners(…)` (`useActivePractitioner`, `usePractitionerNoticeName` con `status in (pending,active)`), `practitioners` de agendar y de login, `select *` de `food_logs`, `diet_configs`, `weight_logs`, `habits`, `habit_logs`, `gym_sessions`, `session_sets`, `journal_entries`, `notification_prefs`, `favorite_meals`, `schedule_overrides`, `appointments`, `user_profiles.tier` y la vista `appointment_slots`. Sin errores de embed ambiguo (PGRST201) por las FKs nuevas.

**b) Escrituras, en el CLON local (mismo esquema que prod), como usuario `authenticated` real, dentro de una transacción con ROLLBACK** (`ensayo-local-clon-prod/compat-escrituras-build27.txt`), 8/8 OK:
1. Insert de `food_logs` con la forma vieja (sin `entry_id`) → OK, `entry_id` NULL.
2. Insert de `gym_sessions` con `routine_type = 'fb_a'` → OK (**antes de la 047 fallaba en prod**).
3. Insert de `session_sets` sin `rpe/rir/unit` → OK, `unit = 'lb'` por default.
4. Join `session_sets` ↔ `gym_sessions` (progresión) → OK.
5. Upsert de `journal_entries` sin `kind` sobre `UNIQUE(user_id, date)` → OK.
6. `diet_configs` visibles con las columnas nuevas en NULL → OK.
7. `user_profiles.tier` presente y `units = 'metric'` por default → OK.
8. Aislamiento: el usuario ve 0 `food_logs` ajenos y 0 filas en las tablas nuevas → OK.

No probé en prod las escrituras con usuarios reales (no estaba en la autorización). Eso queda para el humo del iPhone.

### 6.3 Humo en iPhone con el build #27 — ❌ NO ejecutado

No tengo un iPhone. **Pendiente de Rafael o del tester**, idealmente ya: Hoy, Tu plato (SMAE + código de barras), **Gym: guardar una sesión de rutina no Upper/Lower** (debería funcionar por primera vez), Hábitos, Peso, Journal, Ajustes, "Mi nutrióloga".

### 6.4 Humo web — n/a

El web no se desplegó en este paso (lo hace el coordinador).

---

## 7. Desviaciones del runbook (todas a favor de la seguridad)

1. `SET lock_timeout = '10s'` dentro de la transacción de cada migración (para no encolar a la app detrás de un lock). No hizo falta: ninguna esperó.
2. Prechecks con `SET default_transaction_read_only = on` y `psql -X`.
3. Restauración en un Supabase local **propio** (`fitkis-prod-restore`, 5763x) en vez de `supabase db reset` del sim del Frente S, y **con las versiones de GoTrue y Storage de prod fijadas** (sin eso la restauración no funciona; ver §4.2).
4. Ensayo de 043–048 (y de la 049, **solo en local**) sobre el clon exacto de prod antes de tocar prod.
5. El checklist §1 se marcó aquí, no en el runbook (el runbook queda como plantilla).
6. Backup sin cifrar (pendiente de Rafael).

## 8. Qué queda para el coordinador / Rafael

1. **Listo para que el coordinador despliegue el web y luego aplique la 049** con el mismo comando de §5.3 (hash `b46cef90…cbab17`). Esperado después: `rls-audit` **12/13** (#12 false por la deriva previa); #2, #5, #6, #7 y #9 pasan a true.
2. Rotar la contraseña de la BD (§0).
3. Cifrar o mover el backup (§4.1) y definir su retención.
4. Decidir sobre los **datos demo en prod** (§3.4.1) y sobre el **UNIQUE de `weight_logs`** (§3.4.2, requiere deduplicar 3 grupos).
5. Decidir si se acepta #12 como deriva conocida (ajustar la expectativa del runbook a 12/13) o si se crea un trigger de alta. Crearlo **no** está en ninguna migración y podría duplicar lo que ya hace la app.
6. Humo del iPhone (§6.3) y monitoreo de 24 h: Supabase Logs (401/403/42501), Vercel `/api/*`, `max(created_at)` de `food_logs`/`gym_sessions`.
7. Actualizar el runbook §4.2 con lo de las versiones de GoTrue/Storage; historial de la CLI (§8 del runbook, decisión de Rafael): `schema_migrations` no existe.

## 9. Índice de evidencia (esta carpeta; sin secretos ni datos personales)

| Archivo | Qué es |
|---|---|
| `precheck-verification.txt` / `postcheck-verification.txt` / `postcheck-verification.diff` | `prod-verification-queries.sql` antes, después y su diff |
| `precheck-rls-audit.txt`, `audit-after-04X_*.txt`, `postcheck-rls-audit.txt` | `rls-audit.sql` antes, después de cada migración y final |
| `precheck-supuestos-043-048.txt` | Supuestos de 043–048 contra prod + datos de `routine_type` + UNIQUE de `weight_logs` |
| `precheck-counts.json`, `backup-counts.json`, `backup-counts-restored.json`, `backup-restore-compare.txt`, `postcheck-counts.json`, `postcheck-counts-compare.txt` | Conteos por tabla y comparaciones |
| `backup-SHA256SUMS.txt`, `backup.log` | Hashes y log del backup (el backup en sí está fuera del repo) |
| `apply-04X_*.log` | Salida de psql de cada migración (con hash y `psql_rc` al final) |
| `gate-044.txt`, `postcheck-actividad.txt` | Compuerta de la 044 y actividad real posterior |
| `postcheck-build27-postgrest.txt` | 22 formas de consulta del build #27 contra PostgREST de prod |
| `ensayo-local-clon-prod/` | Ensayo sobre el clon: logs 043–048, `rls-audit` tras 048, compatibilidad de escrituras y la 049 **solo local** |

## 049 · aplicada por el coordinador (16-dic, tras el deploy del web 6354069)
- Hash verificado: `b46cef90d07c3238e005f7962a5d7c844cb785f069aba44a4e298ce72fcbab17`.
- `psql --single-transaction -v ON_ERROR_STOP=1` con `lock_timeout=10s` → rc=0 (log: `apply-049_security_hardening.log`).
- Auditoría RLS post-049: **12/13** (esperado). Falla solo #12 (trigger `on_auth_user_created` inexistente en prod desde siempre; el perfil lo crea la app).
- `appointment_slots`: `anon` y `authenticated` ahora solo `SELECT` (antes tenían INSERT/UPDATE/DELETE/TRUNCATE…). Vulnerabilidad cerrada.
- Humo: `practitioners_public` (anon) expone solo columnas mínimas; columnas sensibles de `practitioners` no visibles para anon; `GET /api/available-slots` en prod → 200.
