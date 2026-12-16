# Staging de Athlete 360 (Supabase + Vercel Preview + EAS `rc`)

> Frente S · 15-dic-2026 · rama web `feat/athlete360-staging`, rama móvil `feat/athlete360-staging`.
> Nada de esto se ha ejecutado contra servicios reales. Todo está preparado para que el coordinador
> lo corra **con autorización de Rafael**. Lo probado de verdad está en la sección 8.

## 1. Objetivo y regla de oro

Probar Athlete 360 de punta a punta (app TestFlight + API + portal) **sin tocar producción**:

| Pieza | Producción (no cambia) | Staging (nuevo) |
|---|---|---|
| Base de datos | Supabase `lfch…` (app publicada, build #27) | Proyecto Supabase **nuevo** `fitkis-staging` |
| Web / API | Vercel `fitkis`, rama `master` → `fitkis.com` / `fitkis.vercel.app` | Mismo proyecto Vercel, **Preview** de la rama `feat/athlete360` con variables **por rama** → `staging.fitkis.com` |
| App | EAS perfil `production` → environment `production` → App Store | EAS perfil **`rc`** → environment `preview` → TestFlight |
| Datos | Usuarios reales | Catálogos copiados de prod + usuarios **sintéticos** `@fitkis-staging.test` |

Regla de oro: **nada que no sea `production` apunta a producción**. Los scripts lo hacen cumplir (guard de
`scripts/staging/lib/env.mjs`) y el build móvil también (`assertBuildEnv` en `fitkis-mobile/app.config.ts`).

## 2. Hallazgos verificados que condicionan el diseño

1. **Vercel Preview hoy usa la BD de producción.** `vercel env ls --project fitkis` (solo nombres):
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` tienen target
   `production+preview+development`, sin variables por rama. **Cualquier rama que se empuje a GitHub genera un
   deploy Preview con el código nuevo y el service role de producción.** Las variables por rama de la §5.4 deben
   existir **antes** del primer push de `feat/athlete360`, y no deben empujarse otras ramas (`feat/athlete360-*`)
   mientras Preview general siga apuntando a prod. Recomendación (decisión de Rafael): quitar `preview` del target
   de esas 3 variables y darle a todo Preview los valores de staging.
2. **Los Preview de Vercel están protegidos con Vercel Authentication.** `get_project` →
   `ssoProtection: { deploymentType: "all_except_custom_domains" }` (Standard Protection). La URL
   `fitkis-git-feat-athlete360-rafaelbhdatas-projects.vercel.app` pide login de Vercel: **la app móvil no puede
   llamar ahí**. Solución: dominio propio `staging.fitkis.com` asignado a la rama (por el valor de la API, los
   dominios propios quedan fuera de la protección — confirmar con `curl`, §5.5) o, si siguiera protegido,
   una *Deployment Protection Exception* para ese dominio (disponible en todos los planes según la doc de Vercel).
3. **El EAS environment `preview` hoy apunta a producción** (mismo ref `lfch…` y `fitkis.vercel.app` que
   `production`; comparado sin imprimir valores). Además, un perfil con `distribution: store` y sin `environment`
   usa el environment **`production`** por default (doc de Expo). Por eso `rc` declara `"environment": "preview"`
   y la §5.6 sobrescribe `preview` con staging. Efecto colateral aceptado: los builds `preview` (internos) también
   pasarán a staging.
4. **Sin el `SET search_path` de la 049, el alta de usuarios falla** en una BD construida desde las migraciones:
   `auth.admin.createUser` → `function initialize_user_data(uuid) does not exist` (el trigger de 024 corre con el
   `search_path` de GoTrue). En prod funciona (deriva no versionada). **Staging necesita las migraciones hasta la 049.**
5. **La 049 quita la lectura pública de `practitioners`.** Con el código de `feat/athlete360` (antes del merge
   del Frente A) la página pública `/agendar/[id]` dejaría de cargar al profesional. El Frente A ya la cambió
   (`444ff18`): lee `practitioners_public` con fallback a la tabla, así que funciona antes y después de la 049.
   Consecuencia de orden: **en prod, desplegar ese web antes (o junto) de aplicar la 049**. La app móvil
   publicada (pacientes vinculados) sigue funcionando con la 049 (verificado, §8).
6. **Buckets en prod:** solo `progress-photos` e `inbody-scans` (privados). `plate-analysis` no existe en prod (solo
   lo referencia `/api/delete-account`); en staging se crea privado para que esa ruta no falle.
7. **`supabase db push --db-url` exige TLS.** Contra Supabase en la nube no hay que hacer nada; contra un Postgres
   local los scripts ponen `PGSSLMODE=disable` (solo si el host es local).
8. **`supabase db query -f` no acepta varios comandos** (sentencia preparada). Por eso `storage.sql` es un solo
   bloque `DO` y las migraciones se aplican con `db push`, no con `db query`.
9. La CLI de Supabase está autenticada con un token que solo ve `control-entregas`: **bloquea** crear el proyecto y
   leer su org/región/plan.

## 3. Arquitectura

```
                 ┌──────────────────────── PRODUCCIÓN (intacta) ────────────────────────┐
 App Store #27 ─▶│ fitkis.vercel.app / fitkis.com (Vercel Production, rama master)       │──▶ Supabase lfch…
                 └───────────────────────────────────────────────────────────────────────┘        ▲ (solo lectura
                                                                                                   │  de catálogos,
                 ┌──────────────────────────── STAGING ─────────────────────────────────┐        │  03-copy-catalogs)
 TestFlight rc ─▶│ staging.fitkis.com (Vercel Preview, rama feat/athlete360,             │──▶ Supabase fitkis-staging
 (FitKis RC)     │  env vars por rama: URL/keys de staging, SITE_URL, calendar off)      │      · migraciones 000–049 (+2026…)
 Portal staging ▶│                                                                       │      · buckets + policies
                 └───────────────────────────────────────────────────────────────────────┘      · catálogos de prod
                                                                                                   · seed sintético
```

- **Supabase staging**: proyecto independiente (no Branching), misma región que prod. Esquema = migraciones del
  repo (las mismas que irán a prod), así staging prueba exactamente lo que se aplicará.
- **Vercel**: no se crea otro proyecto. El Preview de `feat/athlete360` toma las variables específicas de la rama
  (que ganan sobre las de Preview general, doc de Vercel) y hereda el resto (Anthropic, RapidAPI, Resend…).
- **EAS**: perfil `rc` = build de tienda (TestFlight) con `channel: rc`, `autoIncrement`, environment `preview`,
  `APP_VARIANT=rc`, `EXPO_PUBLIC_APP_ENV=staging`; nombre en el home "FitKis RC". `production` no cambia.

## 4. Costos y límites (con honestidad)

| Tema | Dato | Fuente / estado |
|---|---|---|
| Supabase Free | "Limit of 2 active projects"; el límite es **por usuario**, cuenta en todas las orgs donde eres Owner/Admin; los pausados no cuentan | supabase.com/pricing y docs de billing (consultado hoy) |
| Pausa | "Free projects are paused after 1 week of inactivity" → hay que reanudar a mano desde el dashboard | supabase.com/pricing |
| Límites Free | 500 MB BD, 1 GB storage, 50k MAU | supabase.com/pricing |
| Supabase Pro | desde US$25/mes por org, incluye US$10 de cómputo (≈1 Micro). **Cada proyecto adicional suma su cómputo completo: Micro ≈ US$10/mes** | supabase.com/pricing |
| ¿Cabe gratis? | **No verificado.** Rafael tiene varios proyectos Supabase (BH Data: control-entregas, taskm, Stylish…); si ya tiene 2 activos Free como Owner/Admin, el staging Free no se puede crear sin pausar otro | requiere `supabase orgs list` / dashboard tras re-login |
| Plan y región de la org de FitKis | **No verificado** (el token actual no la ve) | idem |
| Vercel | Preview y dominio por rama sin costo extra en el plan actual (no verificado el plan); Deployment Protection Exceptions: "available on all plans" | docs de Vercel |
| EAS | Cada build `rc` consume cuota de builds del plan y **un número de build** (contador remoto compartido con `production`: si el rc es #28, el siguiente production será ≥ #29) | eas.json `appVersionSource: remote` |
| APIs de pago | Preview hereda `ANTHROPIC_API_KEY`, `RAPIDAPI_KEY`, `RESEND_API_KEY` de prod: el uso en staging **cuesta dinero real** (los caps por usuario de `lib/ai-caps.ts` aplican con la BD de staging) | `vercel env ls` |
| Correo de Auth | Sin SMTP propio, Supabase usa su SMTP por default con límites bajos y, según su política reciente, solo entrega a miembros del equipo. **No verificado** el límite exacto | configurar Resend como SMTP si se prueban invitaciones por correo |

Estimación: **US$0/mes** si hay cupo Free (asumiendo pausas por inactividad) o **≈US$10/mes** como proyecto
adicional en una org Pro.

## 5. Pasos exactos

Leyenda: 🧑 = requiere a Rafael (login, decisión o autorización) · 🤖 = lo corre el coordinador.
Shell: Git Bash en Windows, desde la raíz del repo web (`C:\Users\Rafae\Projects\fitkis`) ya con la rama mergeada.

### 5.1 🧑 Re-autenticar la CLI de Supabase y ubicar la org

```bash
supabase logout && supabase login          # navegador; cuenta dueña del proyecto lfch…
supabase orgs list                          # anotar ORG_ID de la org de FitKis
supabase projects list                      # confirmar que aparece lfch… y su REGION
```

### 5.2 🧑 Crear el proyecto de staging (decisión de costo, §4)

Dashboard → New project (misma org y región que prod), o por CLI:

```bash
supabase projects create fitkis-staging --org-id <ORG_ID> --region <REGION_DE_PROD> --db-password "<generar y guardar en el gestor de contraseñas>"
supabase projects api-keys --project-ref <STAGING_REF>     # imprime keys: correr en terminal privada
```

En el dashboard del proyecto nuevo:
- **Auth → URL Configuration**: Site URL `https://staging.fitkis.com`; Redirect URLs `https://staging.fitkis.com/**` y `fitkis://**` (reset de contraseña del móvil usa `fitkis://reset-password`).
- **Auth → SMTP** (opcional): Resend, si se van a probar correos de invitación.
- **Connect → Session pooler**: copiar el connection string (IPv4) para `STAGING_DB_URL`.

### 5.3 🤖 Aprovisionar la BD (scripts de este repo)

Herramientas (verificadas en esta máquina, sin instalar nada): Node 26, Supabase CLI 2.104.0 (`supabase db push/query`),
`@supabase/supabase-js` del repo. **No se necesita `psql`** (no está instalado); Docker solo para backups (§ runbook).

```bash
cp scripts/staging/.env.staging.example .env.staging.local     # ignorado por git (.env*.local); llenar a mano
node scripts/staging/01-apply-migrations.mjs --dry-run          # debe listar 000…049 + 20260525130000
node scripts/staging/01-apply-migrations.mjs                    # aplica (≈30 s en local)
node scripts/staging/02-storage.mjs                             # buckets privados + policies + verificación
node scripts/staging/03-copy-catalogs.mjs                       # prod (solo lectura) → staging; compara conteos
node scripts/staging/04-seed-synthetic.mjs                      # usar --reset para re-sembrar
node scripts/staging/05-verify-staging.mjs                      # 40 comprobaciones; debe terminar 40/40
supabase db query --db-url "$STAGING_DB_URL" -o table -f scripts/staging/sql/rls-audit.sql   # 13/13 ok=true
```

Qué hace cada script y sus protecciones:

| Script | Escribe en | Protección |
|---|---|---|
| `01-apply-migrations` | staging (historial en `supabase_migrations`) | aborta si hay archivos que la CLI ignoraría (p.ej. `schedule_overrides.sql` sin prefijo) o versiones duplicadas; workdir temporal con solo migraciones válidas |
| `02-storage` | staging | SQL idempotente (`sql/storage.sql`) + verificación por Storage API y `pg_policies` |
| `03-copy-catalogs` | staging | prod se lee con un objeto **sin métodos de escritura** y lista cerrada: `exercises`, `food_equivalents`, `routine_blueprints`, `routine_blueprint_exercises`, `daily_quotes`. Nunca tablas de usuarios |
| `04-seed-synthetic` | staging | determinista; falla si ya hay usuarios del seed (salvo `--reset`); tolera tablas/columnas ausentes y lo reporta |
| `05-verify-staging` | staging (filas de prueba que borra al final) | — |
| todos | — | `assertStagingTarget`: aborta si URL/DB/claim `ref` de la key coinciden con prod (`.env.local` o `PROD_SUPABASE_URL`), si el ref empieza con `lfch`, si la service key es la de prod, o si API y DB son proyectos distintos. Nunca imprimen secretos (redacción de URL/keys/password) |

Usuarios sintéticos (contraseña común = `STAGING_SEED_PASSWORD`, compartir por canal privado):

| Email | Rol | Escenario |
|---|---|---|
| `nutri@fitkis-staging.test` | nutrióloga (`kind=nutricion`) | portal; paciente Bruno; agenda, nota, biblioteca |
| `coach@fitkis-staging.test` | entrenador (`kind=entrenamiento`) | portal; paciente Carla; rutina prescrita |
| `atleta.independiente@…` | Ana | sin profesional; macros automáticos (`target_source=auto`), plan de entreno `template_engine`, coach IA con conversación, fotos de progreso reales en Storage |
| `atleta.nutricion@…` | Bruno | dieta prescrita v1→v2 (`plan_mode=both`), suplementos prescritos, InBody, 3 días de `food_logs` viejos sin `entry_id` (prueba la regla de agregación) |
| `atleta.entrenador@…` | Carla | `patient_routines` del entrenador, fuerza 3×/sem + running (easy/intervals/long, uno `skipped`) |
| `atleta.menor@…` | Diego (16 años) | `safety_flags=['minor']`, sin meta calórica, sin suplementos, sin meta de hidratación |

Los 14 días incluyen: `food_entries` + `food_logs` (SMAE con `smae_average`, etiqueta/base de datos/IA con macros reales),
peso, `gym_sessions` + `session_sets` (RPE/RIR/unidad), cardio (con una sesión `planned` mañana), check-ins,
hidratación, suplementos y su cumplimiento, hábitos y logs, journal privado (una entrada por día, `kind`),
evaluación inicial, `notification_prefs`, `user_exercise_weights`. El día de hoy queda "en curso" (solo lo ya ocurrido
según la hora de CDMX).

### 5.4 🤖 Vercel: variables solo para la rama `feat/athlete360` (no tocar Production)

Antes (evidencia de que Production no cambia):

```bash
vercel env ls --project fitkis --json > /tmp/vercel-env-before.json 2>/dev/null
node -e 'const j=JSON.parse(require("fs").readFileSync("/tmp/vercel-env-before.json","utf8"));for(const e of j.envs)console.log(e.key,e.target.join("+"),e.gitBranch||"-",e.updatedAt)' | sort > /tmp/vercel-env-before.txt
```

Alta (valores por **stdin**, nunca en la línea de comandos ni en el historial). Con `.env.staging.local` cargado sin eco:

```bash
set -a; . ./.env.staging.local; set +a          # carga variables en esta shell, no imprime nada
B=feat/athlete360; P="--project fitkis --scope rafaelbhdatas-projects"
printf '%s' "$STAGING_SUPABASE_URL"     | vercel env add NEXT_PUBLIC_SUPABASE_URL      preview $B $P
printf '%s' "$STAGING_ANON_KEY"         | vercel env add NEXT_PUBLIC_SUPABASE_ANON_KEY preview $B $P
printf '%s' "$STAGING_SERVICE_ROLE_KEY" | vercel env add SUPABASE_SERVICE_ROLE_KEY     preview $B $P --sensitive
printf '%s' "https://staging.fitkis.com" | vercel env add NEXT_PUBLIC_SITE_URL         preview $B $P
printf '%s' "false"                      | vercel env add CALENDAR_WRITE_ENABLED       preview $B $P
openssl rand -hex 24 | tr -d '\n'        | vercel env add SYNC_SECRET                  preview $B $P --sensitive
# Opcionales:
#  GOOGLE_CALENDAR_REDIRECT_URI=https://staging.fitkis.com/api/auth/google-calendar/callback (requiere registrarla en Google Cloud; si no, no probar Calendar en staging)
#  FATSECRET_CLIENT_ID / FATSECRET_CLIENT_SECRET: hoy NO existen en Vercel (ni en prod); con el código del Frente A
#    /api/foods/search responde 503 fatsecret_not_configured (y el whitelist de IP de FatSecret no es viable en Vercel)
#  RATE_LIMIT_SALT: nueva y opcional (sal de los hashes del rate limit de booking; hay default)
#  RESEND_API_KEY: si se quiere aislar el correo de staging
```

(Equivalente: `--git-branch feat/athlete360` en lugar del argumento posicional.) Para deshacer:
`vercel env rm <NAME> preview feat/athlete360 --project fitkis -y`.

Después:

```bash
vercel env ls preview feat/athlete360 --project fitkis      # deben aparecer las 6 con la rama
vercel env ls --project fitkis --json > /tmp/vercel-env-after.json 2>/dev/null
node -e 'const j=JSON.parse(require("fs").readFileSync("/tmp/vercel-env-after.json","utf8"));for(const e of j.envs)console.log(e.key,e.target.join("+"),e.gitBranch||"-",e.updatedAt)' | sort > /tmp/vercel-env-after.txt
diff <(grep -v " feat/athlete360 " /tmp/vercel-env-before.txt) <(grep -v " feat/athlete360 " /tmp/vercel-env-after.txt) && echo "Production/Preview general SIN cambios"
```

### 5.5 🧑 Dominio y protección del Preview

1. Push de `feat/athlete360` (🧑 autorización; solo después de la §5.4).
2. Vercel → Project `fitkis` → Settings → Domains → Add `staging.fitkis.com` → **Git Branch: `feat/athlete360`**.
   DNS en GoDaddy: `CNAME staging → cname.vercel-dns.com`.
3. Comprobar que el móvil puede llamar sin login de Vercel:
   ```bash
   curl -s -i https://staging.fitkis.com/api/daily-quote | head -15
   ```
   Debe responder **la app**: `401` con `{"error":"Unauthorized"}` (la ruta exige sesión), no un 401/redirect
   a `vercel.com/sso-api` o una página HTML de Vercel. Si responde Vercel:
   Settings → Deployment Protection → *Deployment Protection Exceptions* → agregar `staging.fitkis.com`.
4. Humo web: login en `https://staging.fitkis.com/login` con `nutri@…` → `/clinic`; Bruno debe aparecer con datos.

### 5.6 🤖 EAS: environment `preview` → staging (no tocar `production`)

```bash
cd ../fitkis-mobile        # rama con el perfil rc mergeado
eas env:list production --format short | sed -E 's/=.*/=<oculto>/' > /tmp/eas-prod-before.txt   # evidencia
eas env:create preview --name EXPO_PUBLIC_SUPABASE_URL      --value "$STAGING_SUPABASE_URL" --visibility plaintext --force --non-interactive
eas env:create preview --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value "$STAGING_ANON_KEY"     --visibility sensitive --force --non-interactive
eas env:create preview --name EXPO_PUBLIC_API_BASE_URL      --value "https://staging.fitkis.com" --visibility plaintext --force --non-interactive
# RAPIDAPI_KEY de preview se queda como está.
eas config -p ios -e rc          # debe resolver: name "FitKis RC", supabase = staging, api = staging.fitkis.com
eas config -p ios -e production  # debe seguir: name "FitKis", supabase lfch…, api fitkis.vercel.app
```

(`--value` deja el valor en el historial de la shell: correr en una terminal privada o borrar el historial después;
EAS no acepta stdin en `env:create`.) Hoy, **sin** este paso, `eas config -e rc` falla a propósito con
"rc apunta al Supabase de PRODUCCIÓN / al API de PRODUCCIÓN" (verificado).

### 5.7 🧑 Build y TestFlight

```bash
eas build -p ios --profile rc
eas submit -p ios --profile rc --latest
```

- El RC usa el mismo bundle id `com.fitkis.app`: **instalarlo desde TestFlight reemplaza la app de App Store** en
  ese iPhone (y apunta a staging, con las cuentas `@fitkis-staging.test`). Para volver: reinstalar desde App Store.
- **El binario `rc` nunca se manda a revisión de App Store.** La versión pública se construye con `production`
  después de migrar prod (ver `docs/PROD_MIGRATION_RUNBOOK.md`).
- OTA están apagadas (`checkAutomatically: NEVER`); `channel: rc` solo separa el canal por si se reactivan.

## 6. Operación

- Re-sembrar (p.ej. para que "hoy" vuelva a tener datos frescos): `node scripts/staging/04-seed-synthetic.mjs --reset`.
- Mantenerlo despierto en Free: cualquier uso semanal (p.ej. `05-verify-staging`) evita la pausa de 7 días.
- Migraciones nuevas: volver a correr `01-apply-migrations` (aplica solo las pendientes) y `05-verify-staging`.
- Probar todo en local sin staging real: `supabase start --workdir scripts/staging/local-sim` (puertos 5743x,
  no choca con el stack del Frente A en 5742x) y `STAGING_ENV_FILE=.env.staging-sim.local` con `STAGING_ALLOW_LOCAL=1`
  (el archivo se arma con `supabase status --workdir scripts/staging/local-sim -o env`). Tras un
  `supabase db reset --workdir …`, si Auth/Storage responden 502 por el gateway: `docker restart supabase_kong_fitkis-staging-sim`.

## 7. Desmontar

`vercel env rm …` de las 6 variables de rama · quitar el dominio `staging.fitkis.com` · `eas env:create preview …`
con los valores anteriores (o `eas env:delete`) · pausar/borrar el proyecto `fitkis-staging` en el dashboard.

## 8. Qué se probó de verdad (15-dic-2026, Supabase local `fitkis-staging-sim`, CLI 2.104.0)

| Prueba | Resultado |
|---|---|
| Guard: destino local sin `STAGING_ALLOW_LOCAL` / DB URL con ref `lfch…` | aborta ✔ / aborta ✔ |
| `01` con las migraciones de **esta** rama | aborta por `schedule_overrides.sql` sin prefijo; con `--allow-skipped`, el push falla en 012 (`relation "schedule_overrides" does not exist`) — es lo que corrige el Frente A |
| `01` con el snapshot de migraciones del Frente A (`feat/athlete360-a` @ `46367ff`: `000`–`049` + `20260525130000`, 51 archivos) sobre BD vacía | ✔ 51/51 aplicadas, historial local = remoto (31 s) |
| Re-aplicar 043–049 sobre una BD que ya las tiene (psql, una transacción por archivo) | ✔ idempotentes |
| Rollback `scripts/prod-migration/rollback/049→044_down.sql` con datos sembrados, y re-apply 043→049 | ✔ sin errores; `food_logs` conservadas (690); después 13/13 audit y 40/40 verify |
| Backup (roles + schema + data + `capture-auth-storage-extras.sql`) → restauración en Supabase vacío | ✔ 50 tablas / 6,807 filas, 0 diferencias; **sin** el archivo de extras faltan las 12 policies de Storage y el trigger de alta; la restauración pierde los REVOKE de la 049 (rls-audit 6–8 fallan) hasta re-aplicar la 049 → 13/13 y 40/40 |
| `02-storage` | ✔ 3 buckets privados, 12 policies en `storage.objects` |
| `03-copy-catalogs` (lectura real de prod → local) | ✔ exercises 1394, food_equivalents 2637, routine_blueprints 12, routine_blueprint_exercises 253, daily_quotes 32; re-ejecución idempotente; tabla no permitida rechazada |
| `04-seed-synthetic` | ✔ 6 usuarios, 31 tablas, p.ej. food_entries 553, food_logs 690, session_sets 416, hydration_logs 287; sin `--reset` se niega; con `--reset` borra y recrea con los mismos conteos |
| `04` contra esquema **sin** 043–049 | alta de usuarios falla (hallazgo §2.4); simulando el trigger de prod, el seed termina y reporta tablas omitidas, columnas descartadas y el CHECK viejo de `routine_type` (reetiqueta a upper/lower) |
| `05-verify-staging` | ✔ **40/40** (RLS dueño/profesional/no vinculado/anon, journal y coach IA privados, entrenador no prescribe dieta, Storage por carpeta, y 12 consultas literales del build #27) |
| `sql/rls-audit.sql` | ✔ 13/13 en BD recién migrada |
| `npm test` (web, worktree) | 5 suites, 46 tests ✔ |
| Móvil: `npx jest` / `npx tsc --noEmit` | 2 suites, 20 tests ✔ / 0 errores |
| Móvil: `expo config` dev y simulación production antes/después | idénticas |
| Móvil: `eas config -e production` / `-e rc` con el environment actual | production igual que antes / rc **bloqueado** (apunta a prod) ✔ |

No probado (requiere servicios reales / autorización): crear el proyecto, push a GitHub, deploy Preview, dominio,
`eas env:create`, `eas build`, TestFlight.
