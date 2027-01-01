# CREUP Asambleas - Despliegue

Runbook de producción para CREUP Asambleas. El README cubre desarrollo local; este documento solo cubre operación y despliegue.

El VPS nunca compila: solo descarga la imagen de GHCR y la ejecuta, igual que la web. La imagen la construye GitHub Actions para el último commit de cada push a `main` que pasa la verificación, y `scripts/deploy.sh` despliega esa por defecto, esperándola si CI aún la está construyendo (sección «Imagen construida en GitHub Actions»). Los demás commits del mismo push no tienen imagen de CI: se construyen en local con `--build`. Lo que toca el VPS (SSH, volcados, migraciones) sale siempre del PC.

Este documento usa marcadores para lo que identifica el VPS (`<usuario>`, `<host del VPS>`, `<proyecto>_default`, `<email del primer Admin>`, `<dominio de correo>`). Sus valores reales, y lo que corre en el VPS además de la plataforma, están en `docs/private/vps.md`, que solo existe en local (`docs/private/README.md`).

## Arquitectura

```text
Internet
  |
  v
Cloudflare (proxy, Full strict)
  |
  v
nginx (contenedor del compose raíz, certificado *.creup.es)
  |
  v
asambleas-app (Nitro / Node 24, puerto 3000, sin publicar)
  |
  v
postgresql (PostgreSQL 18 compartido, base de datos asambleas)
```

- En el VPS, todos los proyectos viven bajo un compose raíz compartido, `/home/<usuario>` (`COMPOSE_DIR`), que incluye el de cada proyecto (`include:`). La plataforma está en `asambleas/` (`REMOTE_DIR`) y usa los servicios `postgresql` y `nginx` del compose raíz.
- Todo comparte la red de Docker del compose raíz (`<proyecto>_default`): nginx llega a la app como `asambleas-app:3000`, y la app puede llamar a la Intranet como `http://intranet`.
- La imagen es `ghcr.io/creup-dev/asambleas:<commit>`, con los 8 primeros caracteres del commit, los mismos en el PC y en GitHub Actions (las de antes del 2026-12-11 llevan los que diera `git rev-parse --short`, 7 u 8). El compose la lee de `ASAMBLEAS_IMAGE`, en el `.env` del compose raíz, que escriben `scripts/deploy.sh` y `scripts/rollback.sh`.
- `pg-boss` usa la misma base de datos para las exportaciones y para los trabajos diarios (Europe/Madrid): la retención de datos (04:15), el borrado de las fotos de la sala que ya pasaron su plazo (04:30), el de las imágenes de documentos sin usar (04:45), la sincronización del listado de miembros (05:00), la revisión de accesos (05:30) y el resumen diario de avisos por correo (08:00).
- Los PDFs generados (`EXPORT_STORAGE_DIR`; dentro, `packages/` guarda los ZIP de «Descargar documentación» y sus piezas, que se pueden volver a generar y no necesitan copia) y los PDFs e imágenes subidos a los documentos (`UPLOAD_STORAGE_DIR`, las imágenes en `images/`, las fotos y logos de la sala en `seating/` y las fotos de las cuentas en `avatars/`) viven en `asambleas/data/`, montado en el contenedor. Sin esos montajes se pierden al recrearlo.
- La plataforma llama a la API de la Intranet por su URL pública, `https://intranet.creup.es/api/asambleas/v1`, con el token. También puede llamarla por dentro (más abajo). El contrato: [docs/intranet.md](docs/intranet.md).
- Los avisos por correo salen por SMTP hacia el servidor de correo del VPS (docker-mailserver), con un buzón propio (sección «Correo»).

## Requisitos

En tu máquina:

- Docker con Buildx (Docker Desktop).
- `bash`: Git Bash o WSL. Bajo WSL los scripts usan el `ssh.exe` de Windows, así que valen las claves de `%USERPROFILE%\.ssh`.
- `git` y acceso SSH al VPS.
- Permiso para publicar en `ghcr.io/creup-dev` (un PAT con `write:packages`).

En el VPS: el compose raíz con `postgresql` y `nginx`, y `docker login ghcr.io` hecho con un token que pueda leer los paquetes de `creup-dev` (el mismo que usan la web y la Intranet).

## Primer Despliegue

### 1. Cloudflare y Google

- DNS: `asambleas` como registro `A` (o `CNAME`) al VPS, con proxy. SSL/TLS ya está en Full (strict) para la zona.
- Rocket Loader desactivado para `asambleas.creup.es`: la CSP usa nonce y `strict-dynamic`, y Rocket Loader rompe los scripts.
- Google OAuth (cliente web): origen `https://asambleas.creup.es` y redirección `https://asambleas.creup.es/api/auth/callback/google`.

### 2. Base de datos en el PostgreSQL compartido

En el VPS, con una contraseña sin caracteres especiales (`openssl rand -hex 24`), para no tener que escaparla en `DATABASE_URL`:

```bash
cd ~
docker compose exec postgresql sh -c 'psql -U "$POSTGRES_USER" -d postgres'
```

```sql
CREATE ROLE asambleas LOGIN PASSWORD '<password>';
CREATE DATABASE asambleas OWNER asambleas;
```

La base de datos hereda la configuración regional del clúster (ICU `es-ES`). Las migraciones las aplica `scripts/deploy.sh`.

### 3. Directorio del proyecto en el VPS

```bash
mkdir -p ~/asambleas/data/exports ~/asambleas/data/uploads
```

Desde tu máquina, el compose del servicio:

```bash
scp docker-compose.production.example.yml <usuario>@<host del VPS>:asambleas/docker-compose.yml
```

Ese compose arranca la app con el sistema de ficheros de solo lectura y sin capacidades (sección «Endurecimiento del contenedor»).

`~/asambleas/.env` (con `chmod 600`):

```env
NUXT_SITE_URL=https://asambleas.creup.es
APP_SECRET=<openssl rand -base64 32>

INITIAL_ADMIN_EMAIL=<email del primer Admin>
GOOGLE_CLIENT_ID=<client-id>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<client-secret>

NUXT_INTRANET_API_URL=https://intranet.creup.es/api/asambleas/v1
NUXT_INTRANET_API_TOKEN=<token asm_... del gestor de contraseñas>
# NUXT_INTRANET_ROSTER_SYNC=false

DATABASE_URL=postgresql://asambleas:<password>@postgresql:5432/asambleas
DATABASE_MAX_CONNECTIONS=10

# Avisos por correo (sección «Correo»)
NUXT_SMTP_HOST=<host del servidor de correo>
NUXT_SMTP_PORT=587
NUXT_SMTP_SECURE=false
NUXT_SMTP_USER=asambleas@<dominio de correo>
NUXT_SMTP_PASS=<contraseña del buzón>
NUXT_SMTP_FROM_EMAIL=asambleas@<dominio de correo>
```

Notas:

- `NODE_ENV`, `TZ`, `EXPORT_STORAGE_DIR` y `UPLOAD_STORAGE_DIR` los fija el compose; no hace falta repetirlos.
- `DATABASE_URL` usa el host `postgresql`, el servicio compartido. El clúster admite 100 conexiones para todos los proyectos. La app abre como mucho unas 15: `DATABASE_MAX_CONNECTIONS`, 3 de `pg-boss` (una sola instancia para las exportaciones y todos los trabajos en segundo plano, también los diarios de la Intranet y el resumen de avisos), 1 en la que `pg-boss` escucha (LISTEN) para empezar los trabajos en cuanto se piden y 1 de las actualizaciones en directo. Durante un despliegue, las migraciones abren otra más. Las del pool principal se cierran tras 5 minutos sin uso, así que entre dos votaciones siguen abiertas.
- No pongas `SEED_DEMO`: el seed de producción cargaría los datos de demostración.
- `NUXT_SITE_URL` debe coincidir con el dominio real usado por OAuth.
- `NUXT_INTRANET_API_TOKEN` es el token en claro; la Intranet solo guarda su hash. Sin token, la plataforma no puede saber si una cuenta se ha borrado en la Intranet y no retira el acceso a nadie.
- No definas `NUXT_ROLE_API_URL`: la consulta de rol usa `${NUXT_INTRANET_API_URL}/user/role`. La ruta pública vieja (`https://intranet.creup.es/api/user/role`) ya no existe: con ese valor, cada consulta de rol fallaría (nadie pierde el acceso, pero no se actualizan roles ni miembros).
- Con `NODE_ENV=production`, las URL de la Intranet solo admiten `https:` o `http:` hacia un nombre sin punto (`http://intranet`). Cualquier otra cuenta como no configurada y deja un error `intranet.config` en los logs.
- `NUXT_INTRANET_ROSTER_SYNC=false` apaga la sincronización diaria del listado; sin ella, o con otro valor, queda activa.

### 4. Compose raíz

En `~/docker-compose.yml`, añadir el proyecto a `include:`:

```yaml
include:
  - postgresql/docker-compose.yml
  - otro-proyecto/docker-compose.yml
  - asambleas/docker-compose.yml
```

La lista de arriba es un ejemplo: añade solo la línea de `asambleas`, sin tocar las demás. Hazlo después de crear `asambleas/.env` y `asambleas/docker-compose.yml` (paso 3), y haz antes una copia del compose raíz.

Opcional, para tener todos los límites a la vista: repetir en `~/docker-compose.override.yml` los de `asambleas-app` (640M de límite y 192M de reserva). Si no se repiten, rigen los del compose del proyecto.

Comprobar al momento que el conjunto es válido, sin arrancar nada, y volver a la copia si no lo es:

```bash
cd ~ && docker compose config --quiet && docker compose config --services
```

No ejecutes `docker compose up -d` sin nombres de servicio: arrancaría o recrearía todo el VPS.

### 5. Vhost de nginx

El vhost necesita nginx 1.27.3 o posterior: su `upstream` usa `zone` y `server … resolve`, que antes solo traía NGINX Plus, y con una versión anterior `nginx -t` falla. Compruébalo en el VPS antes de copiarlo (`cd ~ && docker compose exec nginx nginx -v`).

Desde tu máquina:

```bash
scp deploy/nginx/asambleas.creup.es.conf <usuario>@<host del VPS>:config/nginx/conf.d/
```

El vhost usa el certificado comodín `*.creup.es` (`/etc/letsencrypt/live/creup.es`), y el servidor por defecto de `creup.es.conf` ya redirige el puerto 80 a HTTPS. Busca `asambleas-app` en el DNS de Docker cada 10 s (`resolve` en su `upstream`), así que nginx carga aunque la app no exista todavía y sigue al contenedor cuando cambia de dirección tras un despliegue; mientras tanto el sitio muestra la página «Estamos actualizando la plataforma» (503). Para aplicarlo:

```bash
cd ~ && docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload
```

Si `nginx -t` falla, borra el fichero en el momento: un vhost roto en `conf.d` tumba todos los sitios en el siguiente reinicio de nginx.

Si otro fichero de `conf.d` define a mano un `upstream` para esta app (de cuando el vhost no lo traía), bórralo después de recargar: ya no se usa, y no choca con el del vhost porque tiene otro nombre.

Lo que hace el vhost:

- No duplica CSP ni HSTS: las pone `nuxt-security`.
- Bloquea `/api/health` desde fuera.
- Mientras no llega a la app (un despliegue, un rollback, la app caída) responde 503 con una página propia, «Estamos actualizando la plataforma», que se recarga sola cuando la app vuelve. No responde 502 porque Cloudflare cambia todo 502 del origen por su página «Bad gateway» y deja pasar los 503. Solo cubre los errores de nginx: los 502 y 503 de la propia app ("Sincronizar") llegan tal cual.
- No guarda en búfer las actualizaciones en directo (`/api/assemblies/<asamblea>/live`, eventos SSE con latido cada 25 s, por debajo de los 100 s de Cloudflare).
- Reutiliza las conexiones con la app (`keepalive` en su `upstream`, con `proxy_http_version 1.1` y `Connection ""`): guarda hasta 16 en reposo y las cierra a los 60 s, antes que Node, que las mantiene 65 s (`server/plugins/http-keep-alive.ts`). Así no abre una conexión TCP por petición ni manda una petición por un socket que la app acaba de cerrar.
- Comprime con gzip el JSON de la API y el HTML hacia Cloudflare, que vuelve a comprimir hacia los navegadores; nunca el directo, que retendría los eventos. Su `gzip_types` sustituye, solo en este sitio, la lista del `nginx.conf` compartido. Los ficheros de `/_nuxt/` ya llegan comprimidos de Nitro y no se tocan.
- Deja pasar cuerpos de hasta 25 MB, por encima del límite de la propia app (22 MB para un PDF y 17 MB para importar un DOCX), que es la que responde con un error claro.
- No toca la IP del visitante: la recupera el `nginx.conf` compartido (`snippets/cloudflare-realip.conf`, en el bloque `http`), así que `X-Forwarded-For` ya lleva la del visitante y no la de Cloudflare. Por eso toda una sede tras un mismo NAT comparte IP, y el límite por IP de nuxt-security está apagado en `/api/assemblies/**`, `/api/exports/**` y `/api/me/**`. Lo que sigue limitado tiene un cupo por IP y regla: subidas (importar, PDF, imágenes, convocatoria) 300 cada 5 min; peticiones de exportación 1.000 cada 5 min; páginas, `/api/auth`, `/api/members` y ficheros subidos 12.000 cada 5 min entre todos.

### 6. Variables de despliegue en tu `.env` local

Junto a las de desarrollo:

```env
VPS_HOST=<usuario>@<host del VPS>
COMPOSE_DIR=/home/<usuario>
REMOTE_DIR=/home/<usuario>/asambleas
GHCR_USERNAME=<usuario de GitHub>
GHCR_TOKEN=<PAT con write:packages>
# Opcionales:
# NUXT_DEPLOY_SITE_URL=https://asambleas.creup.es
# NUXT_DEPLOY_UMAMI_HOST=https://umami.creup.es
# NUXT_DEPLOY_UMAMI_WEBSITE_ID=<id>
# DEPLOY_IMAGE_RETENTION=2
```

- La URL pública y Umami se incrustan en el bundle al compilar (`nuxt.config.ts`), así que salen de `NUXT_DEPLOY_*`, no del `NUXT_SITE_URL` local, que sigue en `localhost`. Sin `NUXT_DEPLOY_SITE_URL` se usa `https://asambleas.creup.es`.
- Umami solo se activa con las dos `NUXT_DEPLOY_UMAMI_*`; sin ellas la imagen sale sin analítica, sin aviso. El id es el de un sitio de `asambleas.creup.es` creado en Umami (Configuración, Sitios web). Con ellas, la CSP deja que la página envíe los datos a ese origen (`connect-src`).
- Si ya has hecho `docker login ghcr.io` en tu máquina, `GHCR_USERNAME` y `GHCR_TOKEN` sobran. Sin construir en local también hace falta el login: el script pregunta a GHCR si tiene la imagen.
- Las imágenes que construye GitHub Actions no leen este `.env`: sus `NUXT_DEPLOY_*` son variables del repositorio (sección «Imagen construida en GitHub Actions»), con los mismos valores.

### 7. Desplegar

La primera vez, con el seed de roles y permisos (la base de datos está vacía):

```bash
bash ./scripts/deploy.sh --seed
```

Con la primera imagen publicada, el paquete `ghcr.io/creup-dev/asambleas` aparece en GitHub. La imagen lleva la etiqueta `org.opencontainers.image.source`, que lo enlaza al repositorio `CREUP-DEV/asambleas` y le da sus permisos. Si el VPS no puede descargarlo, el despliegue se para antes de las migraciones: dale acceso al token del VPS desde la configuración del paquete y repite.

## Variables de entorno

La tabla única de variables (ARQ-44). El servidor las lee solo en `server/utils/core/env.ts`, en cada llamada (ESLint prohíbe `process.env` en el resto de `server/`), y `pnpm verify` comprueba que `.env.example` nombra cada una (`pnpm env:check`). El prefijo `NUXT_` es histórico: la app no usa `runtimeConfig`. «Vacía» cuenta como sin definir salvo donde se dice.

**App, en ejecución** (`server/utils/core/env.ts`):

| Variable                                                                                                     | Obligatoria          | Por defecto                                                                              | Qué hace                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                               | sí                   | —                                                                                        | PostgreSQL de la app, de `pg-boss` y del directo, recortada. Sin ella el servidor no arranca (`server/db`).                                                                                                                                                                                                   |
| `DATABASE_MAX_CONNECTIONS`                                                                                   | no                   | 20                                                                                       | Tamaño del pool principal. Un valor que no sea un entero positivo deja un error `db.config` y usa 20.                                                                                                                                                                                                         |
| `TZ`                                                                                                         | no                   | `Europe/Madrid`                                                                          | Zona de la sesión de PostgreSQL y de la hora de los logs, recortada (con solo espacios, por defecto). El compose la fija.                                                                                                                                                                                     |
| `NODE_ENV`                                                                                                   | no                   | —                                                                                        | `production` (la imagen) exige `https:` o un host interno para la Intranet y marca las cookies como seguras.                                                                                                                                                                                                  |
| `NITRO_SHUTDOWN_DISABLED`                                                                                    | no                   | —                                                                                        | De Nitro: con cualquier valor no hay parada ordenada, y la app no cierra los streams en directo al parar.                                                                                                                                                                                                     |
| `NITRO_SHUTDOWN_TIMEOUT`                                                                                     | no                   | `30000`                                                                                  | De Nitro, en ms: lo que espera a las conexiones y, otra vez, a los cierres. De ella sale el margen de los trabajos en curso. El compose la fija.                                                                                                                                                              |
| `APP_SECRET`                                                                                                 | sí                   | —                                                                                        | Secreto de better-auth y clave de las referencias de cuenta de los logs. Sin él el servidor no arranca. No definas ninguna `BETTER_AUTH_*`: la app no las lee, better-auth lee alguna por su cuenta (`BETTER_AUTH_SECRETS` sustituiría el secreto de las sesiones) y el arranque avisa (`config.betterAuth`). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                                   | sí                   | —                                                                                        | Cliente OAuth de Google. Sin ellos el servidor no arranca.                                                                                                                                                                                                                                                    |
| `NUXT_SITE_URL`                                                                                              | en producción        | `http://localhost:3000` (correos) y la de la petición (better-auth), fuera de producción | Origen público: base de better-auth, origen de confianza y enlaces de los correos. Con `NODE_ENV=production`, sin ella o con una URL no válida el servidor no arranca (`server/plugins/00-config.ts`). También se lee al compilar (abajo).                                                                    |
| `INITIAL_ADMIN_EMAIL`                                                                                        | no                   | —                                                                                        | La cuenta con ese correo recibe Admin al entrar por primera vez (sin distinguir mayúsculas).                                                                                                                                                                                                                  |
| `UPLOAD_STORAGE_DIR`                                                                                         | no                   | `private/uploads/documents`                                                              | Ficheros subidos y descargados (sección «Arquitectura»). El compose la fija. Vacía, por defecto; con espacios, tal cual.                                                                                                                                                                                      |
| `EXPORT_STORAGE_DIR`                                                                                         | no                   | `.data/exports`                                                                          | Exportaciones y paquetes. El compose la fija. Vacía, por defecto.                                                                                                                                                                                                                                             |
| `NUXT_INTRANET_API_URL`                                                                                      | no                   | —                                                                                        | API privada de la Intranet. Sin ella (o con un valor no válido, que deja un aviso `intranet.config`) no hay sincronización, asistentes de la sala, previsión de recuentos ni firmas del acta, ni consulta de rol salvo con `NUXT_ROLE_API_URL`.                                                               |
| `NUXT_INTRANET_API_TOKEN`                                                                                    | con la anterior      | —                                                                                        | Token de la Intranet. Sin él nadie pierde el acceso por la Intranet.                                                                                                                                                                                                                                          |
| `NUXT_ROLE_API_URL`                                                                                          | no                   | `${NUXT_INTRANET_API_URL}/user/role`                                                     | No la definas (sección 3).                                                                                                                                                                                                                                                                                    |
| `NUXT_INTRANET_ROSTER_SYNC`                                                                                  | no                   | activa                                                                                   | Interruptor (abajo): apagado, no hay sincronización diaria.                                                                                                                                                                                                                                                   |
| `SESSION_REVOKE_TOKEN`                                                                                       | no                   | —                                                                                        | Token con el que la Intranet llama a `POST /api/internal/sessions/revoke`. Al menos 32 caracteres (`openssl rand -hex 32`) y distinto en cada aplicación. Sin él, o más corto, el endpoint responde 503.                                                                                                      |
| `NUXT_SMTP_HOST`, `NUXT_SMTP_FROM_EMAIL`                                                                     | para enviar correo   | —                                                                                        | Sin las dos no sale ningún correo (sección «Correo»).                                                                                                                                                                                                                                                         |
| `NUXT_SMTP_PORT`                                                                                             | no                   | 465 con `SECURE`, si no 587                                                              | Un valor que no sea un entero positivo usa el de por defecto, sin aviso.                                                                                                                                                                                                                                      |
| `NUXT_SMTP_SECURE`                                                                                           | no                   | `false`                                                                                  | Interruptor (abajo): encendido, TLS directo.                                                                                                                                                                                                                                                                  |
| `NUXT_SMTP_USER`, `NUXT_SMTP_PASS`                                                                           | no                   | —                                                                                        | Credenciales del buzón.                                                                                                                                                                                                                                                                                       |
| `NUXT_SMTP_FROM_NAME`                                                                                        | no                   | `CREUP Asambleas`                                                                        | Nombre del remitente (sin comillas ni saltos de línea).                                                                                                                                                                                                                                                       |
| `NUXT_DRIVE_CLIENT_ID`, `NUXT_DRIVE_CLIENT_SECRET`, `NUXT_DRIVE_REFRESH_TOKEN`, `NUXT_DRIVE_SHARED_DRIVE_ID` | para copiar en Drive | —                                                                                        | Sin las cuatro no se copia nada (sección «Copia en Google Drive»).                                                                                                                                                                                                                                            |
| `NUXT_DRIVE_SYNC`                                                                                            | no                   | activa                                                                                   | Interruptor (abajo): apagado, pausa la copia.                                                                                                                                                                                                                                                                 |

**Interruptores** (`NUXT_INTRANET_ROSTER_SYNC`, `NUXT_SMTP_SECURE`, `NUXT_DRIVE_SYNC`; `readSwitch`): `true`, `1`, `yes` u `on` lo encienden y `false`, `0`, `no` u `off` lo apagan, sin distinguir mayúsculas ni contar espacios. Vacío o sin definir, su valor por defecto; otra palabra también, con un aviso `config.switch` al arrancar. `NITRO_SHUTDOWN_DISABLED` no es uno: la lee Nitro, y cualquier valor la activa.

**Compilación** (`nuxt.config.ts`, se incrustan en el bundle): `NUXT_SITE_URL` (URL base de i18n; por defecto `http://localhost:3000`), `NUXT_PUBLIC_UMAMI_HOST` y `NUXT_PUBLIC_UMAMI_WEBSITE_ID` (analítica, solo con las dos), y `NODE_ENV`. En la imagen salen de `NUXT_DEPLOY_*` (abajo).

**Scripts** (`drizzle/`, `drizzle.config.ts`, `ops/migrate.mjs`): `DATABASE_URL`, obligatoria; `SEED_DEMO=1` carga la demostración en `pnpm db:seed`, solo en desarrollo, nunca en producción.

**Compose local** (`docker-compose.yml`): `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`, `ADMINER_PORT`, `MAILPIT_SMTP_PORT`, `MAILPIT_WEB_PORT` y `TZ`. El de producción (`docker-compose.production.example.yml`) fija `NODE_ENV`, `NODE_OPTIONS`, `TZ`, `HOST`, `NITRO_PORT`, `NITRO_SHUTDOWN_TIMEOUT`, `EXPORT_STORAGE_DIR` y `UPLOAD_STORAGE_DIR`.

**Despliegue** (`.env` local, `scripts/deploy.sh` y `scripts/rollback.sh`, sección 6): `VPS_HOST`, `COMPOSE_DIR`, `REMOTE_DIR`, `GHCR_USERNAME`, `GHCR_TOKEN`, `NUXT_DEPLOY_SITE_URL`, `NUXT_DEPLOY_UMAMI_HOST`, `NUXT_DEPLOY_UMAMI_WEBSITE_ID` y `DEPLOY_IMAGE_RETENTION`; para clonar producción, además `COMPOSE_POSTGRES_SERVICE`, `DEPLOY_DB_NAME` y `DEPLOY_DB_USER` (sección «Clonar producción en local»).

**Pruebas y `pnpm verify`**: `DB_TEST` (las suites con base de datos), `VERIFY_SERIAL=1` (pasos uno tras otro).

## Qué Hace scripts/deploy.sh

1. Carga el `.env` local. Con cambios sin confirmar se para, salvo con `--allow-dirty` (`bash ./scripts/deploy.sh --allow-dirty`): es `--build` con ese árbol: lo construye en local (la imagen de GitHub Actions es la del commit, no la de ese árbol), con la etiqueta `<commit>-dirty-<fecha y hora UTC>`, distinta en cada build, y no mueve `latest`, que solo nombra builds confirmados. Mejor desplegar siempre un commit.
2. Pregunta al VPS si hay una asamblea `in_session`. Si la hay, la nombra y pide confirmación (`[y/N]`; cualquier otra respuesta cancela). Sin terminal (un script, una tarea programada) no puede preguntar y se para, salvo con `DEPLOY_ALLOW_IN_SESSION=1`, que despliega igualmente: a propósito, porque una sesión es el único momento en que desplegar hace daño. Si la consulta falla (primer despliegue, sin tablas), avisa y sigue. El VPS vuelve a mirarlo antes de migrar (paso 5.5). Después hace dos comprobaciones que solo leen: si algún usuario tiene dos cuentas de Google vinculadas se para, porque la migración `0078_google_identity` fallaría; y pide `/api/internal/` desde fuera, y avisa con un `WARNING`, sin pararse, si no responde el 404 de nginx (repite esta última al terminar).
3. Por defecto no construye: ejecuta `pnpm verify` y despliega la imagen que CI publica para el commit, esperándola si aún no está (sección «Imagen construida en GitHub Actions»). Con `--build` (o `--allow-dirty`), si GHCR ya tiene la etiqueta del commit (la publicó CI o un despliegue anterior), lo avisa y no construye ni publica: verifica y despliega esa imagen. Si no, construye la imagen para `linux/amd64`, etiquetada con el commit, en el Docker local y en segundo plano (su log va a un fichero temporal, que muestra si falla), y mientras tanto ejecuta `pnpm verify`: la lista de verificación de `AGENTS.md` menos el build (lint, formato, tipos, i18n y tests, a la vez). Si `verify` falla, para el build y no publica ni despliega nada. Bajo WSL la ejecuta el `pnpm` de Windows, el que instaló `node_modules`. La salta con `DEPLOY_SKIP_VERIFY=1`, o si ya pasó sobre este mismo árbol, con lo no confirmado incluido (al repetir un despliegue que falló en el VPS, o tras un `pnpm verify` a mano; el hash del árbol se lo pide a `node scripts/verify.mjs --tree-hash`, el mismo que `verify` deja al pasar); `DEPLOY_REVERIFY=1` la repite igualmente. Esperar a la imagen de CI no la salta. Build y verify comparten la CPU: si un test falla solo con la máquina cargada, `DEPLOY_BUILD_AFTER_VERIFY=1` construye después, como antes. Mientras `verify` corre, el build solo guarda la imagen en el Docker local: con el almacén de imágenes de containerd (el de Docker Desktop por defecto) sin desempaquetarla (`--output type=image,unpack=false`, entre 2 y 6 s menos que `--load`) si además el builder activo de buildx usa el driver `docker` (el de Docker Desktop); con el almacén clásico, o con un builder `docker-container` o remoto, que guardaría la imagen en su propio almacén y no en el Docker local, la carga como antes. Las dos imágenes base van fijadas por digest en el `Dockerfile` (la etiqueta, en un comentario), así que ningún build pregunta al registro por una etiqueta; para pasar a otro Node o a otra Debian se cambia el digest (`docker buildx imagetools inspect <etiqueta>`, su primer `Digest:`). Mientras construye, pregunta al registro a qué digest apunta hoy cada etiqueta fijada y, si ya no es el del `Dockerfile` (una versión de seguridad de Node o de la Debian de distroless), lo avisa con un `WARNING` al acabar el build: es el momento de mover el digest. Nunca para el despliegue por ello, y no dice nada si el registro no contestó a tiempo.
4. Con un build local y las dos cosas bien, publica la imagen en GHCR, las dos etiquetas (el commit y `latest`). Si `verify` ya había pasado o se salta (`DEPLOY_SKIP_VERIFY=1`, `DEPLOY_BUILD_AFTER_VERIFY=1`), no hay nada que esperar: el propio build la publica (`buildx --push`), las dos etiquetas en una sola operación.
5. Por SSH, en `COMPOSE_DIR`:
   1. Crea `asambleas/data/exports` y `asambleas/data/uploads` si faltan, como el usuario de despliegue, y se para si no son del uid 1000, el de la app: no podría escribir los PDFs.
   2. Comprueba que `postgresql` está en marcha y sano. Si estuviera parado lo arranca, pero nunca lo recrea: lo comparten todos los proyectos.
   3. Si la app en marcha está sana, guarda su imagen en `.last_asambleas_image`, por digest (`repo@sha256:...`), para el rollback. Si no lo está (un despliegue anterior falló), conserva la guardada.
   4. Descarga la imagen nueva si el VPS no la tiene.
   5. Vuelve a buscar una asamblea `in_session`: verificar y construir pueden tardar lo bastante para que se abra una. Si la hay y nadie lo había permitido (la confirmación del paso 2 o `DEPLOY_ALLOW_IN_SESSION=1`), se para sin migrar nada; al repetir el despliegue pregunta.
   6. Vuelca la base de datos `asambleas` con `pg_dump -Fc` en `backups/db/asambleas-predeploy-<fecha y hora UTC>.dump` y borra los volcados `asambleas-predeploy-*` más viejos que los 10 últimos (`DEPLOY_DUMP_RETENTION`), y los `.dump.partial` que haya dejado un volcado interrumpido; no toca los demás ficheros de `backups/db`. Si el volcado falla o queda vacío, se detiene sin migrar nada.
   7. Aplica las migraciones en un contenedor efímero (`/app/ops/migrate.mjs`, con un advisory lock y `lock_timeout` de 5 s). Si una falla, se detiene y sigue la imagen anterior. Las pendientes se aplican en una sola transacción: si una tabla está bloqueada más de 5 s (una transacción abierta de la app sobre `users`, por ejemplo), la migración falla entera con `lock_not_available` (55P03), no queda aplicada ninguna y basta con repetir el despliegue; así la app no se queda esperando detrás de un `ALTER TABLE`.
   8. Solo con `--seed`, ejecuta el seed de roles y permisos (`/app/ops/seed.mjs`). Vuelve a dar todos los permisos por defecto, también los que se hayan quitado a mano en Administración, y deja `rbac.seed` en el registro de auditoría. Hace falta en el primer despliegue y cuando el código añade una clave de permiso o un rol de sistema. No carga datos de demostración, salvo que `SEED_DEMO=1` esté en el `.env` del proyecto en el VPS (por eso no debe estar).
   9. Recrea solo `asambleas-app` y espera hasta 120 s a que esté `healthy`, con `docker compose up -d --no-deps --wait --wait-timeout 120 asambleas-app`: vuelve en cuanto pasa la comprobación de salud, que mientras arranca se repite cada segundo (`--start-interval=1s` en el `HEALTHCHECK`). Si el Compose del VPS no tiene `--wait-timeout` (anterior a la 2.17), lo sabe antes de volcar y migrar (lo dice al principio) y consulta el estado cada 3 s, como antes. Si no queda sana, o el contenedor ni siquiera se crea, muestra los últimos logs, el volcado previo y cómo volver: `scripts/rollback.sh` si no se aplicó ninguna migración; si se aplicó alguna, `scripts/rollback.sh` se negaría, así que dice cuántas y que hay que restaurar antes ese volcado (sección «Restaurar») o usar `--force`.
   10. Ya sana, guarda `ASAMBLEAS_IMAGE` en el `.env` raíz, para que un `up -d` posterior no vuelva a un `latest` viejo.
   11. Comprueba y recarga nginx, y borra las imágenes viejas del proyecto. Conserva la nueva, la del rollback y hasta `DEPLOY_IMAGE_RETENTION` (2 por defecto).
6. Si el lado remoto no llega al final, el script termina con error aunque la conexión no lo diga.
7. Cada paso dice cuánto tiempo lleva el despliegue (`m:ss`) y cada paso del VPS cuánto lleva el lado remoto (`+Ns`). El build resume lo que tardó y el desglose de `nuxt build`, así que un despliegue lento dice dónde se fue el tiempo.

Para volver a desplegar una imagen ya publicada sin compilar: `DEPLOY_SKIP_VERIFY=1 IMAGE=ghcr.io/creup-dev/asambleas:<etiqueta> bash ./scripts/deploy.sh`. Con `IMAGE` o `IMAGE_TAG` nunca espera a CI. Sin `DEPLOY_SKIP_VERIFY=1` verifica el árbol local, aunque no sea el de esa imagen. La imagen tiene que estar en GHCR: si no lo está, se para antes del VPS.

Recrear el contenedor corta el servicio unos segundos; mientras tanto nginx muestra la página de actualización. Evita desplegar durante una sesión de asamblea: por eso `scripts/deploy.sh` pregunta antes, y el VPS lo vuelve a comprobar antes de migrar.

Al parar, la app cierra en el acto los streams en directo (SSE) con la señal SIGTERM; los clientes se reconectan solos al contenedor nuevo. Sin eso, Nitro esperaba a que terminaran, cosa que un stream no hace nunca, y Docker la mataba a los 10 s sin parar en orden el hub ni pg-boss (OPS-5). `NITRO_SHUTDOWN_TIMEOUT: "8000"` en el compose del servicio deja 8 s para que acaben las peticiones en curso y otros 8 para los cierres, dentro de los 20 s de `stop_grace_period`; sin nada en curso, la app para enseguida. Como el resto del compose, en el VPS las dos líneas se cambian a mano y juntas: `stop_grace_period` tiene que ser más del doble de `NITRO_SHUTDOWN_TIMEOUT`. Con los valores anteriores (4 s y los 10 s de Docker) también para en orden, con menos margen para los trabajos.

De los cierres, los trabajos en curso (exportaciones, paquete, copia en Drive) tienen hasta 6 s para acabar (1,5 s menos que `NITRO_SHUTDOWN_TIMEOUT` si es menor; `export-worker.shutdown` dice cuáles había). Los que no acaban vuelven a la cola como un reintento y los recoge el contenedor nuevo; la copia en Drive se para antes de su siguiente escritura. Si el proceso muere sin parar (falta de memoria, SIGKILL), pg-boss los devuelve en uno o dos minutos por falta de latido, salvo los encolados por una versión anterior a esta, que esperan a caducar (hasta una hora).

### Imagen construida en GitHub Actions

Decisión del 2026-12-11: la imagen del último commit de cada push a `main` se construye en GitHub Actions, así que desplegar ese commit ya no espera al build: sin `verify` pendiente, queda en torno a 1 min. Si un push lleva varios commits, solo el último tiene imagen; para desplegar uno anterior, `bash ./scripts/deploy.sh --build` la construye en local. Decisión del 2026-12-12: `scripts/deploy.sh` usa esa imagen por defecto y, si aún no está, la espera en vez de construir en local, así que se puede desplegar justo después del push.

1. Un push a `main` lanza `.github/workflows/verify.yml`. Si el job `verify` pasa, el job `image` construye la imagen del último commit del push con el `Dockerfile` para `linux/amd64` y la publica como `ghcr.io/creup-dev/asambleas:<8 primeros caracteres del commit>`, la misma etiqueta que calcula `scripts/deploy.sh`. Si GHCR ya tiene esa etiqueta (la publicó antes `scripts/deploy.sh`), no construye ni publica nada y lo dice en un aviso del run; si no puede preguntar a GHCR, el job falla en vez de arriesgarse a sobrescribirla. Se autentica con el `GITHUB_TOKEN` del propio run (`packages: write` solo en ese job). No mueve `latest`, que sigue nombrando solo las imágenes que construye `scripts/deploy.sh`. Las capas quedan en la caché de GitHub Actions para el siguiente build. Las pull requests pasan `verify` y, si tocan algo más que documentación o pruebas, el job `image-check`: construye la misma imagen sin publicarla, aplica las migraciones en una base vacía, la arranca, espera a que `/api/health` diga `ok` con las colas en marcha y comprueba que para en orden.
2. Desde el PC y con el árbol limpio en ese commit, en cuanto está en `main` (no hace falta esperar a que el run termine):

   ```bash
   bash ./scripts/deploy.sh
   ```

   Hace todos los pasos de arriba salvo construir y publicar, igual que el `deploy.sh` del proyecto web. Antes de nada exige un árbol limpio y que el commit esté en `origin/main` (hace `git fetch`): si no, se para y propone subirlo o `--build`. El `pnpm verify` local sigue siendo la barrera, igual que antes, y corre mientras CI construye: antes de verificar pregunta a GHCR por la imagen y, si aún no está, solo avisa. Después de verificar, si sigue sin estar, la espera hasta 900 s (`DEPLOY_IMAGE_WAIT`): pregunta a GHCR cada 15 s y, una vez por minuto, a la API pública de GitHub por el run del push de ese commit. Se para en el acto:
   - si no hay run para el commit (no fue el último de su push; a la punta de `origin/main` le da 90 s, lo que tarda GitHub en recoger un push);
   - si el run falló (el `verify` de CI o el job `image`);
   - si el run pasó y GHCR sigue sin la imagen (el paquete no da acceso de escritura al repositorio).

   Si la API no contesta (límite de 60 consultas por hora sin token), sigue esperando hasta agotar el tiempo. Nada de eso toca el VPS: al repetirlo, `verify` no vuelve a correr sobre el mismo árbol. `DEPLOY_SKIP_BUILD` ya no se lee: si está puesta, lo avisa. Como CI no mueve `latest`, por defecto `latest` solo se mueve con `--build`.

3. Con `--build` construye en local, como antes, salvo que GHCR ya tenga la etiqueta del commit: las etiquetas no se reutilizan nunca (el VPS descarga con `--policy missing` y no volvería a bajar una etiqueta publicada de nuevo), y CI y el PC pueden construir el mismo commit con ajustes distintos (las variables del repositorio y el `.env` local). Gana el primero que publica: si CI ya la publicó (o un despliegue anterior de ese commit), `scripts/deploy.sh` lo avisa y despliega esa imagen sin construir ni publicar, igual que con `DEPLOY_SKIP_BUILD=1`, y no mueve `latest`; si la publicó antes el PC, CI no la vuelve a publicar. Solo lo comprueba antes de construir: si CI publica mientras el PC construye, el PC la vuelve a publicar encima; por eso el build local queda para lo que CI no construye. Si no puede preguntar a GHCR, se para antes de construir. Los árboles con cambios sin confirmar (`--allow-dirty`) llevan su propia etiqueta con la fecha y se construyen siempre; con una etiqueta dada a mano (`IMAGE` o `IMAGE_TAG`) que GHCR ya tiene, se para, porque esa imagen no es ese árbol.
4. El SSH, los datos del VPS y sus claves nunca van al repositorio ni a sus secretos: el repositorio es público.

Una sola vez, quien administre la organización en GitHub:

- En el paquete `asambleas` de `creup-dev` (GitHub, organización `CREUP-DEV`, Packages, `asambleas`, Package settings), en «Manage Actions access», añade el repositorio `CREUP-DEV/asambleas` con el rol **Write**. Sin eso, el `GITHUB_TOKEN` del run no puede publicar en un paquete que ya existía (lo creó un PAT) y el job `image` falla al subir la imagen.
- Si tu `.env` local define `NUXT_DEPLOY_SITE_URL`, `NUXT_DEPLOY_UMAMI_HOST` o `NUXT_DEPLOY_UMAMI_WEBSITE_ID`, créalas con el mismo valor como variables del repositorio (Settings, Secrets and variables, Actions, pestaña Variables; variables, no secretos: el bundle las envía a cada visitante). Sin las dos de Umami, las imágenes de CI salen sin analítica y nadie lo avisa; sin `NUXT_DEPLOY_SITE_URL`, CI usa `https://asambleas.creup.es`, como el script.

Solo tiene efecto desde el primer push a `main` que lleve el job `image`: los commits anteriores no tienen imagen en GHCR y se despliegan como antes. El job usa el nombre `ghcr.io/creup-dev/asambleas` fijo: con otro `IMAGE_NAME` en el `.env`, `scripts/deploy.sh` no encuentra la imagen y espera hasta agotar el tiempo.

### Endurecimiento del contenedor

El compose del servicio (`docker-compose.production.example.yml`) arranca la app con:

- `read_only: true`: el sistema de ficheros de la imagen es de solo lectura. La app solo escribe en los dos volúmenes (`data/exports` y `data/uploads`) y en `/tmp`.
- `tmpfs: /tmp` de 64 MB (`size=64m,mode=1777`). Cuenta dentro del límite de memoria del contenedor (640M), por eso es pequeño. Hoy apenas se usa: sharp no vuelca nada a disco ni con la imagen más grande que se admite (64 Mpx), y los procesos de PDF, DOCX y SVG no escriben ficheros.
- `cap_drop: [ALL]`: ninguna capacidad de Linux. La app escucha en el 3000 como uid 1000, y sus procesos de render y de conversión solo suben su propio `oom_score_adj` y bajan su prioridad, que no necesitan ninguna.
- `security_opt: [no-new-privileges:true]`.
- `deploy.resources.limits.pids: 512` (procesos e hilos). Con un PDF, un DOCX, un SVG y sharp a la vez se midieron 53. Va junto a los demás límites porque Compose rechaza `pids_limit` cuando hay `deploy.resources.limits`.

Las migraciones y el seed (`docker compose run`) lo heredan. Se probó en local el 2026-12-08 con la imagen y exactamente este bloque: las migraciones se aplican, la app arranca y responde `/api/health`, renderiza un PDF, convierte un DOCX, dibuja un SVG y pasa por sharp una imagen de 64 Mpx, todo sin ningún `EROFS` ni `EPERM`; los procesos hijos quedan con `oom_score_adj` 1000 y su prioridad baja; y `docker diff` de la misma prueba sin endurecer no muestra ninguna escritura fuera de los volúmenes y `/tmp`. El seed no se probó aparte: solo habla con la base de datos, como las migraciones.

`scripts/deploy.sh` no copia el compose del servicio: el del VPS se actualiza a mano, añadiendo lo que falte sin tocar lo demás. Antes del siguiente despliegue, guarda el que hay:

```bash
cp ~/asambleas/docker-compose.yml ~/asambleas/docker-compose.yml.bak
```

En `~/asambleas/docker-compose.yml`, dentro de `asambleas-app` (al nivel de `volumes:`), añade:

```yaml
read_only: true
tmpfs:
  - /tmp:size=64m,mode=1777
cap_drop:
  - ALL
security_opt:
  - no-new-privileges:true
```

y, en `deploy.resources.limits`, junto a `cpus` y `memory`:

```yaml
pids: 512
```

Comprueba qué cambió y que el conjunto es válido, y vuelve a la copia si no lo es:

```bash
diff ~/asambleas/docker-compose.yml.bak ~/asambleas/docker-compose.yml
cd ~ && docker compose config --quiet
```

El despliegue siguiente recrea la app con él. Después, `docker inspect asambleas-app --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.PidsLimit}}'` debe decir `true [ALL] 512`. `scripts/deploy.sh` lo comprueba él mismo cuando la app ya está sana: si falta algo (solo lectura, `ALL` en `cap_drop`, un límite de procesos o `no-new-privileges`), lo avisa con un `WARNING` que remite a esta sección, sin deshacer el despliegue. Si una versión futura escribe fuera de esos sitios, los logs dirán `EROFS` (read-only file system): se arregla en el código (`AGENTS.md`), no quitando `read_only`.

### Rollback

```bash
bash ./scripts/rollback.sh                   # vuelve a la imagen guardada por el último despliegue
bash ./scripts/rollback.sh <commit>          # o a una etiqueta concreta
bash ./scripts/rollback.sh --force [<tag>]   # aunque la base tenga migraciones que la imagen no conoce
```

Recrea la app con esa imagen, espera a que esté sana y la deja en `ASAMBLEAS_IMAGE`.

Las migraciones no se revierten: son de un solo sentido. Si una migración hay que deshacerla, se escribe otra que la deshaga.

Antes de recrear nada, compara el diario de migraciones de la imagen (`drizzle/meta/_journal.json`) con `drizzle.__drizzle_migrations`. Si la base tiene migraciones posteriores a la última que conoce la imagen, se para sin tocar nada: esa versión leería un esquema que no es el suyo (tras la `0021`, por ejemplo, la anterior leía una columna borrada y la forma vieja del quórum, y rompía los recuentos en plena sesión). Entonces hay dos salidas: restaurar antes el volcado previo al despliegue (más abajo, «Restaurar») o, si se sabe que la versión anterior convive con esas migraciones, `--force`. También se para si no puede leer alguno de los dos lados.

## Comprobaciones

```bash
curl -I https://asambleas.creup.es    # 302 a /login
```

- Entra con `INITIAL_ADMIN_EMAIL`: queda como `Admin`.
- Entra con una cuenta Asociado y otra CEA, y comprueba en Administración que tienen el rol y el miembro correctos.
- Pulsa "Sincronizar" en Miembros.
- Sube un PDF a un documento y exporta otro. Tras otro `bash ./scripts/deploy.sh`, los dos siguen ahí.

Tras desplegar por primera vez la versión que guarda el id de la Intranet (migración `0012`), es normal que la primera sincronización del listado dé casi todos los miembros como actualizados, y que el primer inicio de sesión de cada cuenta deje un `user.role_sync` en Actividad: los dos guardan ese id.

## Llamar a la Intranet por dentro

Como `asambleas-app` está en la red de la Intranet, puede usar `NUXT_INTRANET_API_URL=http://intranet/api/asambleas/v1`, sin pasar por Cloudflare. Por esa red la llamada es HTTP, así que la Intranet tiene que aceptar HTTP en ella (cómo, en `docs/private/vps.md`). Cambiar el `.env` exige recrear el contenedor:

```bash
cd ~ && docker compose up -d --no-deps asambleas-app
```

`restart` conserva las variables viejas.

## Cuentas de Google y cierre de sesiones

La plataforma reconoce cada cuenta por su identificador de Google, no por su dirección. Antes de aplicar la migración `0078_google_identity`, comprueba que ningún usuario tiene dos cuentas de Google vinculadas, porque su índice único fallaría. `scripts/deploy.sh` lo comprueba antes de verificar y se para si no es así. Esta consulta debe dar 0:

```sql
SELECT COUNT(*) FROM (
  SELECT user_id FROM accounts WHERE provider_id = 'google'
  GROUP BY user_id HAVING COUNT(*) > 1
) d;
```

- **Renombrar una cuenta en Google**: nada que hacer. Al entrar se actualizan su dirección y su nombre. Si es la de `INITIAL_ADMIN_EMAIL`, cambia también la variable, y hazlo antes de dar la dirección antigua a otra cuenta: mientras la variable la nombre y no haya otro Admin que pueda entrar, esa otra cuenta se quedaría con el usuario, su rol y su historial.
- **Borrar una cuenta y volver a crearla, o dar su dirección a otra persona**: la cuenta nueva no puede entrar hasta que alguien responda al aviso de Usuarios, «Volver a vincular» o «Es otra persona». Si se deshace el cambio en Google, el aviso se cierra cuando la cuenta original vuelve a entrar, o con «Descartar». La de `INITIAL_ADMIN_EMAIL` se vincula sola si no hay otro Admin con cuenta de Google que pueda responder y es una cuenta de Workspace (o de Gmail).
- **Intercambiar las direcciones de dos cuentas, o renombrar una a la dirección de otra que ya usa la plataforma**: «Liberar la dirección» en el aviso. Nadie pierde el rol, el miembro ni los permisos.
- **`/api/internal/`**: solo para la Intranet, por la red de Docker. El vhost responde 404 desde fuera (`deploy/nginx/asambleas.creup.es.conf`); hay que copiar ese bloque al del VPS.

## Correo

Los avisos por correo (`/admin/notificaciones`, docs/design.md, «Email notifications») salen por SMTP con `nodemailer`, como los de la web. Sin `NUXT_SMTP_HOST` o sin `NUXT_SMTP_FROM_EMAIL` no se envía nada: los avisos quedan en el registro de envíos como «Sin servidor de correo», y no se acumulan para salir de golpe cuando se configure.

En producción se usa el docker-mailserver del VPS, con un buzón propio (`asambleas@<dominio de correo>`):

1. Crea el buzón (el nombre del contenedor puede ser otro; `docker ps` lo dice):

   ```bash
   docker exec -it mailserver setup email add asambleas@<dominio de correo>
   ```

2. Pon en `~/asambleas/.env` las variables `NUXT_SMTP_*` de arriba: puerto 587 con STARTTLS (`NUXT_SMTP_SECURE=false`) o 465 con TLS directo (`NUXT_SMTP_SECURE=true`). Usa como host el nombre del certificado del servidor de correo (el `mail.` del dominio): si llamas al contenedor por su nombre de la red de Docker, el certificado no coincide y la conexión TLS falla.
3. Comprueba que el dominio de correo tiene SPF, DKIM y DMARC que cubran ese servidor, o los avisos acabarán en spam.
4. Recrea el contenedor (`restart` conserva las variables viejas):

   ```bash
   cd ~ && docker compose up -d --no-deps asambleas-app
   ```

5. En `/admin/notificaciones`, «Enviarme una prueba» manda un correo a tu cuenta y lo anota en el registro. Si falla, el registro muestra el primer renglón del error del servidor (sin direcciones).

Una carga masiva en producción por la API (como la recreación de la 80.ª AGO) dispara los avisos como cualquier otro cambio: «Documento asignado», «Documento publicado»… a cada miembro. Antes de una carga así, apaga el interruptor general en `/admin/notificaciones` y vuelve a encenderlo después; lo que se haga con el interruptor apagado no se avisa nunca.

La versión que trae los avisos añade el permiso `notification:manage`: despliégala con `bash ./scripts/deploy.sh --seed` para que la Secretaría y la Presidencia lo reciban.

La versión que trae la hoja de control añade `control_sheet:view` y `control_sheet:edit`: despliégala también con `--seed`, para que la CEA, el Moderador, Secretaría y Presidencia los reciban. Sin él, nadie salvo un Admin ve la hoja.

La versión que trae la sala (`docs/seating-plan.md`) añade `seating:view` y `seating:edit` y la migración 0034, que va después de la 0033 de la hoja de control: no se despliega sin ella. Despliégala con `--seed`, para que la CEA, el Moderador, Secretaría y Presidencia reciban los permisos; sin él, nadie salvo un Admin ve la sala. La sala lee los inscritos de la Intranet (`GET .../asambleas/{tipo}/{número}/asistentes` y las rutas de imágenes, `docs/intranet.md`); mientras la Intranet no tenga esas rutas, la sala funciona con grupos hechos a mano y su línea no avisa de nada (solo quien pulsa «Sincronizar» ve un aviso). Las fotos y logos que guarda van en `UPLOAD_STORAGE_DIR/seating/`, dentro de `asambleas/data/uploads`, así que entran en las mismas copias.

La versión que trae las votaciones de punto y «Se vota el punto» añade la migración 0035, que va después de la 0034 de la sala: no se despliega sin ella, ni antes. No añade permisos. Después de desplegarla, «Se vota el punto» está apagado en todos los puntos: actívalo (Orden del día, editar el punto) en los que se votan sin documentos que se voten, como la ratificación de la Mesa o las elecciones, o la hoja de control los seguirá leyendo «No aplica» hasta su votación. Volver con `scripts/rollback.sh --force` a una versión anterior deja las votaciones de punto sin palabras propias: la actividad las enseña a quien ve la asamblea, sin su punto, la proyección las llama «Votación» y un asentimiento marcado por unanimidad vuelve a leerse como asentimiento.

La versión que guarda las fotos de las cuentas añade la migración 0036 (la tabla `user_avatars`), que va después de la 0035 de las votaciones de punto: no se despliega sin ella, ni antes. Solo crea una tabla, así que la versión anterior sigue funcionando sobre ella mientras se aplica. Para volver a ella hace falta `scripts/rollback.sh --force` (el script se niega sin él, porque la base de datos ya tiene una migración que esa imagen no conoce) o restaurar antes el volcado previo («Restaurar»). Con `--force`, la versión anterior no lee `user_avatars`: manda otra vez la dirección de Google y su CSP la deja cargar, así que las fotos vuelven a venir de Google hasta volver a desplegar; entonces la carga del arranque quita las de las cuentas que perdieron el acceso entretanto y pone en la cola las nuevas. No añade permisos ni variables. Las fotos se guardan en `UPLOAD_STORAGE_DIR/avatars/`, dentro de `asambleas/data/uploads`, así que entran en las mismas copias. Las que ya hay llegan solas: al arrancar, la app pone en la cola `user-avatars` cada cuenta con foto de Google sin copia guardada, y cada inicio de sesión pone la suya. Hasta que llega, el avatar enseña sus letras. El navegador ya no carga nada de `lh3.googleusercontent.com` (la CSP lo quita de `img-src`); el contenedor sí necesita salir por HTTPS a ese host. En los logs, `auth.avatars` nombra la cuenta por su id, nunca por el correo ni la URL de la foto.

La versión que borra las fotos de los asistentes de la sala añade la migración 0070 (`seating_plans.photos_removed_at`, una columna que admite nulos, sin datos que rellenar): la versión anterior sigue funcionando sobre ella, así que `scripts/rollback.sh --force` vuelve sin restaurar nada (la anterior no mira la marca y volvería a pedir a la Intranet las fotos de una sala ya purgada si alguien la sincroniza; al volver a esta versión, ni la página ni la ruta de imágenes usan esas fotos, y la siguiente ejecución de las 04:30 vacía su `photo_file`, borra los ficheros y, si había alguna, deja otro `seating_photos_removed` en Actividad con el recuento). No añade permisos, variables ni seed. La cola `seating-photo-retention` corre cada día a las 04:30 (Europe/Madrid) y la comprobación de salud la cuenta entre las obligatorias: borra las fotos (nunca los logos ni los nombres) de las salas cuya asamblea se cerró hace 30 días o más (el último paso a «Cerrada», o su fecha de fin si se cerró sin ese evento, como una asamblea cargada), deja `seating_photos_removed` en Actividad (solo si alguna fila tenía foto guardada) y `seating.retention` en los logs, solo con recuentos (ni nombres ni ids de personas). Su primera ejecución, a las 04:30 siguientes al arranque de la imagen, borra de golpe las de todas las salas que ya hayan pasado ese plazo. Una vez borradas no vuelven, aunque se reabra la asamblea. El trabajo solo alcanza lo que guarda la app: las copias de `asambleas/data/uploads` en restic, los `backups/prod-uploads-<fecha>.tar.gz` de «Clonar producción en local» y el `private/` de un clon local conservan las fotos más allá del plazo (sección «Clonar producción en local»). También la caché de los navegadores que abrieron la sala: desde esta versión una foto se sirve `private, max-age=86400`, pero las que se pidieron antes (todas las de la 80.ª AGO) se sirvieron `private, max-age=31536000, immutable`, y en cualquier caso el navegador guarda los bytes hasta que su caché los desaloja. La página ya no nombra una foto borrada, así que no se ve; si se quiere que no quede copia, los equipos de la Mesa y de Secretaría pueden borrar los datos del sitio tras la purga.

Operación:

```sql
-- Eventos pendientes de repartir y envíos por estado
SELECT count(*) FROM notification_outbox WHERE processed_at IS NULL;
SELECT status, reason, count(*) FROM email_deliveries GROUP BY 1, 2;
```

En los logs, `email.sent`, `email.send_failed` y `email.digest` (el resumen diario, cola `notifications-digest` a las 08:00, Europe/Madrid) identifican la cuenta por `accountRef`, nunca por la dirección.

## Copia en Google Drive

La plataforma copia la documentación pública de cada asamblea vinculada (convocatoria, orden del día, textos presentados y consolidados en PDF y Word, PDF subidos y enmiendas publicadas) en la unidad compartida «Asamblea General». Escribe con una cuenta propia del dominio, no con la de una persona: si esa persona deja la asociación o cambia la contraseña, la copia no se para, y una credencial suya no abre el resto de cuentas. Sin las cuatro variables `NUXT_DRIVE_*` no se copia nada; `NUXT_DRIVE_SYNC=false` la pausa aunque estén.

Puesta en marcha (una vez):

1. En la consola de administración de Google Workspace, crea la cuenta de la plataforma (por ejemplo `plataforma@<dominio>`), con contraseña larga del gestor de contraseñas y verificación en dos pasos. No le des ningún rol de administrador.
2. En la unidad compartida «Asamblea General», añade esa cuenta como «Gestor de contenido» (no «Administrador»: no debe poder cambiar los miembros ni borrar la unidad). Solo esa unidad.
3. En Google Cloud, con un proyecto de la organización: activa la API de Google Drive; en «Pantalla de consentimiento de OAuth» elige tipo **Interno** (solo cuentas del dominio pueden autorizar); crea un ID de cliente de OAuth de tipo **Aplicación de escritorio**. Guarda el ID y el secreto en el gestor de contraseñas.
4. En tu máquina, con un navegador, pide el refresh token iniciando sesión con la cuenta de la plataforma (no con la tuya):

   ```bash
   NUXT_DRIVE_CLIENT_ID=<id> NUXT_DRIVE_CLIENT_SECRET=<secreto> \
   NUXT_DRIVE_SHARED_DRIVE_ID=<id de la unidad> pnpm drive:authorize
   ```

   El script escucha en un puerto de `127.0.0.1`, imprime la dirección que hay que abrir y, al terminar, dice con qué cuenta se ha autorizado, si ve la unidad, y el refresh token. No guarda nada en disco. El id de la unidad es lo que sigue a `/drive/folders/` en su enlace.

5. Pon en `~/asambleas/.env` del servidor (nunca en el repositorio ni en el `.env` local):

   ```bash
   NUXT_DRIVE_CLIENT_ID=<id>
   NUXT_DRIVE_CLIENT_SECRET=<secreto>
   NUXT_DRIVE_REFRESH_TOKEN=<refresh token>
   NUXT_DRIVE_SHARED_DRIVE_ID=<id de la unidad>
   ```

   y recrea el contenedor (`cd ~ && docker compose up -d --no-deps asambleas-app`). El contenedor necesita salir por HTTPS a `oauth2.googleapis.com` y `www.googleapis.com`.

6. Vincula cada asamblea con su carpeta de la unidad en «Ajustes › Copia en Drive» de la asamblea: «Crear la carpeta» la hace la plataforma dentro de la carpeta de su tipo («01. AGO», «02. AGE», «03. AGET», que ya deben existir; usa la de la asamblea si ya está), o se pega el enlace de una carpeta que ya existe. El formulario de alta de una asamblea ofrece lo mismo. Antes de la primera copia de una asamblea que ya tiene cosas subidas a mano, mira lo que haría en «Más › Ver qué cambiaría». Sin la pantalla, la API hace lo mismo: `POST /api/assemblies/<asamblea>/drive/folder` (crear la carpeta), `PUT …/drive` (con el enlace) y `GET …/drive/preview`.

El refresh token sirve mientras la cuenta exista y nadie lo revoque: deja de valer si se revoca el acceso de la aplicación en la cuenta, si se borra el cliente o, según las políticas del dominio, al cambiar la contraseña. Entonces cada copia falla con `unauthorized`: el estado de la asamblea muestra el error y los logs `drive.sync`; repite el paso 4 y cambia la variable.

La versión que trae la copia añade la migración 0065 (`drive_assemblies` y `drive_folders`), que va después de la 0064 de los idiomas. Las versiones siguientes añaden la 0066 (la tabla `drive_items`, lo que la copia acaba de escribir), la 0067 (`root_folder_name` y `failing_since` en `drive_assemblies`; rellena `failing_since` con `last_attempt_at` en las copias que ya fallaban, de lo que «Avisos» cuenta la hora), la 0068 (una carpeta solo puede estar vinculada a una asamblea: restricción única de `root_folder_id`, que falla si dos asambleas comparten carpeta; desvincula una antes de desplegar), y la 0071 (`drive_written_roots`, en qué carpetas escribió ya la copia; párrafo siguiente). Todas solo añaden: la versión anterior sigue funcionando sobre ellas, así que `scripts/rollback.sh`, que se niega a volver a una imagen que no conoce todas las migraciones aplicadas, vuelve con `--force` sin restaurar nada. Una versión anterior a la 0067 no conoce `failing_since`: si una copia que fallaba sincroniza bien con ella, la columna se queda con la hora de entonces, y al volver a esta versión el siguiente fallo de esa copia se avisa enseguida («Avisos» y la línea del resumen) en vez de a la hora. No añaden permisos: la pantalla «Copia en Drive» y todo `…/drive` piden `assembly:manage`, y `GET /api/drive`, que dice si el servidor tiene la cuenta de Drive, pide `assembly:create`; el formulario de alta ofrece la carpeta solo a quien tiene los dos. Desvincular una asamblea («Más › Dejar de copiar»), o quitar las variables, para la copia; lo que ya está en Drive se queda.

La versión que registra en qué carpetas ha escrito la copia añade la migración 0071 (la tabla `drive_written_roots`, que se rellena en la misma migración con cada vinculación por la que ya pasó una sincronización, `last_attempt_at`). Solo añade: la versión anterior no mira la tabla y sigue funcionando sobre ella, así que `scripts/rollback.sh --force` vuelve sin restaurar nada, y tras volver sus sincronizaciones siguen contando porque ponen `last_attempt_at`, que esta versión también lee; al arrancar, esta versión vuelve a rellenar la tabla con las vinculaciones que la anterior sincronizó entretanto (mientras el despliegue aplica las migraciones o tras un rollback). Desde la versión siguiente a 8a95a53 ya no lo hace: la anterior ya escribe la tabla. Mientras sirve la versión anterior, los dos huecos siguen abiertos. Con ella, una asamblea que vuelve a borrador retira su copia aunque se haya dejado de copiar y vinculado otra vez la misma carpeta antes de la retirada, y no se puede eliminar mientras su primera copia aún está subiendo. No añade permisos, variables ni seed.

Qué hace con lo que hay en la carpeta: solo toca lo que ha subido ella. Lo reconoce por unas marcas (`appProperties` `creupAssembly`, `creupSlot` y `creupKey`) que solo puede poner y leer su cliente de OAuth: por eso **no se cambia nunca de cliente** (un refresh token nuevo se pide al mismo); con otro, no reconocería lo que ya subió. Usa la carpeta de un punto que alguien hizo a mano si se llama igual (o lleva el mismo número y ningún otro punto se llama como ella), sin renombrarla ni moverla; si encuentra un archivo de una persona con el mismo nombre que el que iba a subir, no sube el suyo. Lo que deja de publicarse va a una carpeta «Retirados» al lado, nunca a la papelera (dentro de la carpeta de una persona, si estaba en ella); una carpeta que hizo ella para un punto que ya no está va también allí, renombrada «Retirado». Si una asamblea convocada vuelve a borrador, todo lo que había copiado pasa a «Retirados» (nunca a la papelera) y vuelve a su sitio cuando se convoca de nuevo; mientras esa retirada no se haya hecho, la asamblea en borrador no se puede eliminar (el aviso pide esperar unos minutos o usar «Dejar de copiar»); vale también si se dejó de copiar y se volvió a vincular la misma carpeta, o si la primera copia aún estaba subiendo. Si se vincula la asamblea a otra carpeta, lo que subió a la anterior se queda donde estaba, salvo los archivos que sigue necesitando, que se mueven a la nueva.

En los logs, `drive.queue`, `drive.sync` y `drive.reconcile`; nunca el token ni el contenido de los archivos.

## Backups

No hace falta nada propio: el volcado del VPS (`docs/private/vps.md`) guarda el clúster entero de PostgreSQL con `pg_dumpall` (incluida la base de datos `asambleas` y su rol) en `~/backups/`, y restic se lleva fuera esa carpeta y los ficheros del host, `~/asambleas/data/` incluido. Restic no entra en `/var/lib/docker`: los datos de la plataforma no pueden vivir en volúmenes de Docker.

Además, cada `scripts/deploy.sh` vuelca la base de datos `asambleas` antes de migrar (`backups/db/asambleas-predeploy-<fecha>.dump`, formato custom de `pg_dump`, los 10 últimos), y restic se los lleva con el resto de `~/backups/`.

Copia manual solo de esta base de datos:

```bash
cd ~
docker compose exec -T postgresql pg_dump -U asambleas asambleas | zstd > "backups/db/asambleas-$(date +%Y%m%d-%H%M%S).sql.zst"
```

## Restaurar

Para volver la base de datos al momento anterior a un despliegue (una migración que terminó bien pero dejó mal los datos), con el volcado que `scripts/deploy.sh` hizo antes de migrar. Se pierde todo lo escrito después en la plataforma: anota antes lo que haya pasado en la sala (votaciones, recuentos) para volver a registrarlo.

```bash
cd ~
ls -1 backups/db/asambleas-predeploy-*.dump | tail -n 3   # el último es el de este despliegue
docker compose stop asambleas-app
```

Recrear la base vacía y restaurar en ella. `pg_restore --clean` solo borra lo que está en el volcado: las tablas que crearon las migraciones nuevas se quedarían y el siguiente despliegue fallaría al crearlas otra vez.

```bash
docker compose exec -T postgresql sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE asambleas WITH (FORCE)" -c "CREATE DATABASE asambleas OWNER asambleas"'
docker compose exec -T postgresql pg_restore -U asambleas -d asambleas --clean --if-exists < backups/db/asambleas-predeploy-<fecha>.dump
```

`pg_restore` sigue ante un error y al final dice cuántos hubo: revisa los que imprima antes de seguir.

Después, desde tu máquina, vuelve a la imagen anterior; con la base restaurada, `scripts/rollback.sh` ya no encuentra migraciones que la imagen desconozca:

```bash
bash ./scripts/rollback.sh
```

Si lo que se perdió son ficheros (PDFs subidos, imágenes, exportaciones), se recuperan de restic, con su configuración del VPS, en un directorio aparte para copiar solo lo que falte:

```bash
restic restore latest --include /home/<usuario>/asambleas/data --target /tmp/asambleas-restore
```

Los ficheros quedan en `/tmp/asambleas-restore/home/<usuario>/asambleas/data/`. Cópialos a `~/asambleas/data/` conservando el uid 1000.

Un volcado del clúster entero es SQL de `pg_dumpall`: de él se restaura solo la base `asambleas` recortando su parte, así que para un despliegue es mejor el volcado previo.

## Clonar producción en local

`scripts/clone-prod-db.sh` sustituye la base de datos local y los PDF e imágenes subidos en local por los de producción, para probar con datos reales:

```bash
bash ./scripts/clone-prod-db.sh                 # base de datos y ficheros subidos
bash ./scripts/clone-prod-db.sh --skip-uploads  # solo la base de datos
bash ./scripts/clone-prod-db.sh --skip-migrate  # sin pnpm db:migrate al final
```

1. Guarda la base local (`backups/local-<fecha>.dump`) y los ficheros subidos en local (`backups/local-uploads-<fecha>.tar.gz`).
2. Por SSH, vuelca la base `asambleas` de producción con `pg_dump -Fc` dentro de su contenedor (`backups/prod-<fecha>.dump`) y empaqueta `asambleas/data/uploads` (`backups/prod-uploads-<fecha>.tar.gz`). Si alguno sale vacío, se para sin tocar nada.
3. Recrea vacía la base local (`DROP DATABASE … WITH (FORCE)`, que corta las conexiones del servidor de desarrollo) y restaura en ella el volcado, sin dueños ni permisos de producción. Nunca restaura con `--clean` sobre la vieja: las tablas de migraciones aún no desplegadas se quedarían y `pnpm db:migrate` fallaría al crearlas.
4. Sustituye los ficheros subidos en local (`UPLOAD_STORAGE_DIR`, o `private/uploads/documents`).
5. Borra todas las sesiones (son las de producción) y vacía las tablas `drive_*` (las vinculaciones con la unidad compartida y los identificadores de lo que copió producción), y después aplica las migraciones aún no desplegadas. Hay que volver a iniciar sesión, y en local ninguna asamblea queda vinculada a Drive: aunque el `.env` local tuviera las variables `NUXT_DRIVE_*`, el servidor de desarrollo no escribiría en la unidad real hasta que alguien vincule una carpeta.

Usa las mismas variables del `.env` local que `scripts/deploy.sh` (`VPS_HOST`, `COMPOSE_DIR`, `REMOTE_DIR`, `COMPOSE_POSTGRES_SERVICE`, `DEPLOY_DB_NAME`, `DEPLOY_DB_USER`) y, para el lado local, `POSTGRES_USER` y `POSTGRES_DB`. Ninguna contraseña: los volcados y la restauración corren dentro de sus contenedores. La cola de pg-boss viaja con la base, así que el servidor de desarrollo puede retomar trabajos pendientes de producción, como exportaciones.

Lo que trae son datos personales: correos, IP y navegadores del registro de actividad, y qué ha leído y abierto cada cuenta. `backups/` está en `.gitignore`. Los volcados no deben salir de tu máquina; bórralos cuando ya no los necesites.

Las fotos de los asistentes de la sala (`seating/<sala>/photo-*.webp`) se borran en producción 30 días después de cerrarse la asamblea, pero los `prod-uploads-<fecha>.tar.gz`, los `local-uploads-<fecha>.tar.gz` y los ficheros del clon las conservan. Borra esos tarballs a los 30 días como mucho, o quita las fotos de los ficheros del clon cuando no las necesites (`seating/*/photo-*` bajo `UPLOAD_STORAGE_DIR`; los logos, `logo-*`, pueden quedarse). En el clon local la marca `photos_removed_at` viaja con la base, así que el servidor de desarrollo no vuelve a pedir las fotos de una sala ya purgada.

## Operación

Logs y estado:

```bash
cd ~
docker compose logs -f asambleas-app
docker compose ps asambleas-app
```

`app-jobs.degraded` avisa de colas paradas más de dos minutos (`queues` dice cuáles) y se repite cada hora hasta `app-jobs.recovered`. `/api/health` sigue respondiendo 200 con `status: degraded`: reiniciar la app cortaría la sala sin arreglar la cola. Busca antes la causa en `export.queue` (PostgreSQL inaccesible, un worker que no arrancó).

Base de datos:

```bash
docker compose exec postgresql psql -U asambleas -d asambleas
```

Jobs `pg-boss`:

```sql
SELECT state, COUNT(*) FROM pgboss.job GROUP BY state;
SELECT id, name, state, createdon, completedon
FROM pgboss.job
ORDER BY createdon DESC
LIMIT 20;
```

Sincronización diaria del listado (cola `members-roster-sync`, cada día a las 05:00, Europe/Madrid):

```sql
SELECT id, state, createdon, completedon
FROM pgboss.job
WHERE name = 'members-roster-sync'
ORDER BY createdon DESC
LIMIT 7;
```

- Corre en la instancia de `pg-boss` de la app, la de las exportaciones: no abre conexiones propias.
- Si falla (la Intranet no responde), reintenta dos veces cada 15 minutos. Si el servidor estaba parado a las 05:00, la hace una vez al arrancar.
- Nunca desactiva muchos miembros de golpe: si la Intranet devolviera una lista incompleta, deja `members.sync_blocked` en Actividad y un aviso `members.schedule` en los logs. Revisar la Intranet y, si la baja es real, sincronizar a mano desde Miembros, que pide confirmación.

Revisión diaria de accesos (cola `users-access-recheck`, cada día a las 05:30, Europe/Madrid): vuelve a consultar en la Intranet, una cada medio segundo, las cuentas con sesión abierta, y retira el acceso a las que ya no existen. Corre siempre que haya `NUXT_INTRANET_API_TOKEN`, aunque `NUXT_INTRANET_ROSTER_SYNC=false`. Si la Intranet dijera no tener más de max(3, 30 %) de las cuentas, no retira nada: deja `users.access_recheck_blocked` en Actividad y un error `access.recheck` en los logs; revisar entonces `NUXT_INTRANET_API_URL` y la Intranet. Tras 5 fallos seguidos se detiene y reintenta dos veces cada 15 minutos.

```sql
SELECT id, state, createdon, completedon
FROM pgboss.job
WHERE name = 'users-access-recheck'
ORDER BY createdon DESC
LIMIT 7;
```

Limpieza diaria de imágenes (cola `document-images-cleanup`, cada día a las 04:45, Europe/Madrid): borra las imágenes de documentos que no muestra ninguna versión del documento ni ninguna de sus enmiendas y que llevan más de 14 días guardadas (las de un texto que nunca se guardó con ellas). Deja `document_images.cleanup` en Actividad, una fila por documento con el número de imágenes, y `imageCleanup.done` en los logs. También borra los ficheros de `UPLOAD_STORAGE_DIR/images/` sin fila en la base con más de 14 días de antigüedad (los que deja una asamblea borrada entera). Así que, tras restaurar un volcado de la base más antiguo que los ficheros, las imágenes subidas después del volcado se borran en la siguiente limpieza si tienen más de 14 días: guarda antes una copia de `images/`. Si falla, reintenta dos veces cada 10 minutos.

```sql
SELECT id, state, createdon, completedon
FROM pgboss.job
WHERE name = 'document-images-cleanup'
ORDER BY createdon DESC
LIMIT 7;
```

Retención de datos (cola `data-retention`, cada día a las 04:15, Europe/Madrid): vacía la IP y el navegador de las filas de `audit_log` e `impersonations` con más de 12 meses (las filas se quedan), borra las sesiones 7 días después de caducar, las verificaciones caducadas y los PDF exportados 7 días después de terminar. No deja nada en Actividad, solo `data.retention` con los recuentos en los logs. Los plazos están en [docs/design.md](docs/design.md), «Data retention».

La imagen lleva en `/app/ops` todo lo que empaqueta `pnpm build:ops` (la lista `ENTRIES` de `scripts/build-ops.mjs`, la única: el `Dockerfile` copia `dist/ops` entero). Un script de operaciones nuevo solo se añade ahí.

Recalcular los enlaces de los documentos (`/app/ops/reslug-documents.mjs`, en local `pnpm db:reslug`): da a cada documento el enlace de su título actual con la regla de hoy, por ejemplo tras ampliar el límite de longitud. Los enlaces anteriores dejan de funcionar. Deja `documents.reslug` en Actividad por cada asamblea que cambie y, si se repite, no cambia nada. No va en `scripts/deploy.sh`: se lanza a mano una vez, primero con `--dry-run`, que solo enseña qué cambiaría.

```bash
cd ~
docker compose run -T --rm --no-deps asambleas-app /app/ops/reslug-documents.mjs --dry-run </dev/null
docker compose run -T --rm --no-deps asambleas-app /app/ops/reslug-documents.mjs </dev/null
```

Recalcular los códigos de las enmiendas (`/app/ops/recode-amendments.mjs`, en local `pnpm db:recode-amendments`): da a cada enmienda presentada el código de la regla de hoy, sin espacio y con la sigla que muestra el avatar de quien la presenta (`UGR1`, `ANEM3`, `CEA2`), contando por sigla y documento en el orden en que se presentaron. Las enmiendas de antes se numeraban al publicarse y con la sigla del consejo (`CGEUGR 1`). La sigla de la universidad solo llega con la sincronización de miembros: se lanza después de "Sincronizar" en Miembros (y con la Intranet ya desplegada), o los consejos se quedan con su propia sigla. Cambia también los códigos guardados en el historial, deja `amendments.recode` en Actividad por cada documento que cambie y, si se repite, no cambia nada. No va en `scripts/deploy.sh`: se lanza a mano una vez, primero con `--dry-run`.

```bash
cd ~
docker compose run -T --rm --no-deps asambleas-app /app/ops/recode-amendments.mjs --dry-run </dev/null
docker compose run -T --rm --no-deps asambleas-app /app/ops/recode-amendments.mjs </dev/null
```

Cuentas sin acceso: una cuenta borrada en la Intranet pierde el acceso la próxima vez que inicia sesión o, si mantiene una sesión abierta, en la revisión de las 05:30; desde ese momento cada petición suya recibe 401 en todos sus dispositivos ([docs/intranet.md](docs/intranet.md), sección 2). Administración > Usuarios, con "Solo cuentas sin acceso", las lista. No hay forma de devolver el acceso a mano: lo recupera sola cuando la Intranet vuelve a tener la cuenta. Las cuentas `Admin`, `Secretaría`, `Presidencia` y `Moderador` nunca lo pierden; en su lugar queda `user.intranet_missing` en Actividad.

## Problemas Frecuentes

| Síntoma                                                         | Revisión                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/deploy.sh` falla en el push                            | `docker login ghcr.io` en tu máquina, o `GHCR_USERNAME` y `GHCR_TOKEN` con `write:packages`. Con verify ya pasado, publica el propio build: el error sale en su log                                                                                                                                                                  |
| `scripts/deploy.sh` falla en el pull del VPS                    | El token del `docker login` del VPS no puede leer `ghcr.io/creup-dev/asambleas`: darle acceso al paquete                                                                                                                                                                                                                             |
| `scripts/deploy.sh` falla en las migraciones                    | `DATABASE_URL` en `asambleas/.env` (host `postgresql`, rol y base `asambleas`). Un lock atascado: `SELECT pid FROM pg_locks WHERE locktype = 'advisory';` y `pg_terminate_backend(pid)`. Con `lock_not_available` (55P03), una transacción retuvo una tabla más de 5 s: no se aplicó ninguna, repite el despliegue.                  |
| `scripts/deploy.sh` se para: "belongs to uid"                   | `sudo chown -R 1000:1000 ~/asambleas/data`: la app corre con el uid 1000 y no podría escribir los PDFs                                                                                                                                                                                                                               |
| `EROFS` (read-only file system) en los logs                     | Algo escribe fuera de `data/exports`, `data/uploads` y `/tmp`: sección «Endurecimiento del contenedor»                                                                                                                                                                                                                               |
| `scripts/deploy.sh` se para: "uncommitted changes"              | Confirma los cambios o, si de verdad hay que desplegarlos así, `--allow-dirty`                                                                                                                                                                                                                                                       |
| `scripts/deploy.sh` se para en "Verify"                         | Lo que falle de `pnpm verify`: arréglalo antes de desplegar. Solo en una emergencia, `DEPLOY_SKIP_VERIFY=1`                                                                                                                                                                                                                          |
| `scripts/deploy.sh` se para: "pg_dump of asambleas failed"      | Espacio en disco (`df -h ~`) y que `backups/db` sea del usuario de despliegue. No se ha migrado nada                                                                                                                                                                                                                                 |
| `scripts/rollback.sh` se para: "migration(s) newer than"        | La imagen es anterior a migraciones ya aplicadas: restaurar el volcado previo (sección «Restaurar») o, si la versión convive con ellas, `--force`                                                                                                                                                                                    |
| "the remote deploy stopped before its last step"                | El script remoto terminó antes de tiempo (conexión cortada o un comando que se comió la entrada): revisar la salida y repetir                                                                                                                                                                                                        |
| La app no llega a `healthy`                                     | Los logs que imprime el script: `APP_SECRET`, `DATABASE_URL`, credenciales OAuth. Para volver, lo que diga el script: `scripts/rollback.sh` si no se migró nada; si se aplicó alguna migración, restaurar antes el volcado que nombra (sección «Restaurar») o `scripts/rollback.sh --force` si la versión anterior convive con ellas |
| `scripts/deploy.sh` se para: "entered session during the build" | Se abrió una sesión mientras se verificaba y construía; no se ha migrado nada. Repetir el despliegue (la imagen ya está publicada: `DEPLOY_SKIP_BUILD=1 DEPLOY_SKIP_VERIFY=1 IMAGE=...`) y confirmar, o esperar a que acabe la sesión                                                                                                |
| «Estamos actualizando la plataforma» fuera de un despliegue     | `docker compose ps asambleas-app`; el contenedor tiene que estar en la red del compose raíz                                                                                                                                                                                                                                          |
| OAuth falla                                                     | Callback en Google, `NUXT_SITE_URL`, cabecera `X-Forwarded-Proto` en el vhost                                                                                                                                                                                                                                                        |
| Las actualizaciones en directo no llegan                        | El `location` de `/live` del vhost (`proxy_buffering off`) y que Cloudflare no lo esté desafiando                                                                                                                                                                                                                                    |
| Export PDF falla                                                | `asambleas/data/exports` existe y es del uid 1000                                                                                                                                                                                                                                                                                    |
| Jobs no avanzan                                                 | Logs del worker, tabla `pgboss.job`, conexión PostgreSQL                                                                                                                                                                                                                                                                             |
| PDFs o descargas 404 tras recrear                               | Los dos montajes de `asambleas/docker-compose.yml`: `docker inspect asambleas-app -f '{{range .Mounts}}{{.Destination}} {{end}}'`                                                                                                                                                                                                    |
| "Sincronizar" responde 503                                      | `NUXT_INTRANET_API_URL` falta o se rechaza (en producción, solo `https:` o `http://intranet`); buscar `intranet.config` en los logs                                                                                                                                                                                                  |
| "Sincronizar" responde 502                                      | La Intranet no responde o rechaza la llamada: token erróneo, URL mal puesta, Cloudflare desafiando la llamada (403 en HTML con `cf-ray`: excepción para `/api/asambleas/`) o, por dentro, la Intranet sin aceptar HTTP en su red (`docs/private/vps.md`)                                                                             |
| Miembros pide confirmar la sincronización                       | Desactivaría todos los miembros de un tipo o más de max(3, 30 %): revisar el listado de la Intranet antes de confirmar                                                                                                                                                                                                               |
| Una cuenta no puede entrar: "ya no existe en la Intranet"       | La Intranet la ha borrado o la ha dejado sin tipo o, si ya estaba sin acceso, la Intranet no responde. Recupera el acceso sola cuando la Intranet vuelve a devolverla                                                                                                                                                                |
| Nadie puede entrar y los logs muestran `auth.hook.access`       | Error de base de datos al comprobar el acceso: el inicio de sesión se rechaza para no dejar entrar a una cuenta borrada. Revisar PostgreSQL                                                                                                                                                                                          |
