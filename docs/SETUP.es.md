# Configurar Rokuyomu (clon / fork)

Esta guía explica cómo ejecutar Rokuyomu localmente y desplegar tu propia copia.

Idiomas: [Bahasa Indonesia](./SETUP.md) · [English](./SETUP.en.md) · [简体中文](./SETUP.zh-CN.md)

Este repositorio es un monorepo:

| Carpeta | Función | Runtime |
|---------|---------|---------|
| `frontend/` | Interfaz SvelteKit, API Worker, caché KV y páginas de la aplicación | Node.js 20+, pnpm, Cloudflare Workers |
| `scraper/` | API Express para anime, películas, manga y novelas; caché MongoDB opcional | Node.js 24+, npm |

El frontend usa el scraper remoto para algunas fuentes y procesa otras directamente en Cloudflare Worker. Para el desarrollo local, ejecuta el scraper o configura el frontend para usar un despliegue activo del scraper.

---

## Funciones

Estas funciones están disponibles en la aplicación actual. Las fuentes y los filtros dependen de lo que admita cada sitio:

- **Explorar y buscar:** consulta las novedades de una o varias fuentes preferidas; busca títulos y filtra por fuente, idioma, tipo de contenido y tipos de título compatibles.
- **Deep Search:** busca títulos en distintas fuentes en `/deep-search`.
- **Leer manga/cómics y novelas:** las páginas de título muestran detalles y capítulos; los cómics se leen en el lector de imágenes y las novelas en el lector de texto.
- **Explorar y ver anime:** selecciona Anime en el encabezado, elige una fuente, busca o abre la lista de episodios y reproduce los streams disponibles.
- **Anime y películas sin conexión:** reproduce los videos descargados desde la página Download; las portadas de películas también enlazan con la página de detalle de su fuente.
- **Opciones de lectura y visualización:** configura temas, diseño de la página principal, modo de lectura de cómics y preferencias del lector en Settings.
- **Marcadores, historial y notificaciones:** guarda títulos, sigue el progreso de lectura, marca capítulos como leídos y consulta las novedades de los títulos seguidos.
- **Descargas y lectura sin conexión:** descarga manga/cómics como carpeta local o ZIP; descarga capítulos de novelas en PDF o EPUB. La página Download administra las descargas y los capítulos sin conexión.
- **Almacenamiento local:** los datos de la aplicación se guardan en el navegador (IndexedDB). Los navegadores compatibles permiten usar carpetas locales mediante File System Access API; se recomiendan Chrome y Edge.
- **Historial de lectura:** el modo Browser cache almacena hasta 80 títulos. El modo Local disk guarda el historial en IndexedDB y `history.json`, con un límite interno aproximado de 10.000 títulos.
- **Copias de seguridad:** Settings permite exportar e importar copias JSON de los datos compatibles. Los archivos de capítulos sin conexión no se incluyen y deben descargarse otra vez después de restaurar.
- **Cuentas opcionales:** Firebase puede utilizarse para autenticar y sincronizar los datos compatibles.
- **Comunidad y administración:** foro de la comunidad, formularios para informar problemas o solicitar fuentes, estadísticas y herramientas de administración.
- **Privacidad:** controles de contenido para adultos y confirmación de edad, opción para desactivar el guardado del historial y sesiones de incógnito.

---

## 0. Requisitos previos

### Obligatorios

- [Node.js 24+](https://nodejs.org/) (`node -v`)
- [pnpm 9+](https://pnpm.io/) para el frontend:
  ```bash
  corepack enable
  corepack prepare pnpm@9.15.4 --activate
  ```
- npm (incluido con Node.js) para el scraper
- Git

### Opcionales

- Cuenta de [Cloudflare](https://dash.cloudflare.com/) para desplegar el frontend
- Cuenta de [Vercel](https://vercel.com/) u otro host Node.js para el scraper
- Docker para ejecutar Byparr con fuentes protegidas por Cloudflare
- MongoDB Atlas (solo para la caché opcional de respuestas del scraper)
- Proyecto Firebase para autenticación/sincronización opcional
- Chrome o Edge para guardar archivos en carpetas locales

---

## 1. Clonar el repositorio

```bash
git clone https://github.com/mikoroku/rokuyomu.git
cd rokuyomu
```

Si usas un fork, sustituye la URL de clonación por la de tu fork.

---

## 2. Ejecutar el scraper

El scraper es necesario para las fuentes que no se procesan directamente en el Worker.

```bash
cd scraper
npm install
npx tsx src/index.ts
```

De forma predeterminada, el scraper se ejecuta en `http://localhost:3000`. En otra terminal, comprueba el endpoint de estado:

```bash
curl http://localhost:3000/health
```

Una respuesta correcta contiene `"ok": true`. Si utilizas otro puerto, configura `PORT` y actualiza la URL del scraper en la configuración del frontend.

MongoDB no es necesario para ejecutar el scraper. Para activar opcionalmente la caché de respuestas,
crea `scraper/.env` a partir de `.env.example` y configura `MONGODB_URI` con tu cadena de conexión.
La caché usa la base de datos `rokuyomu` y la colección `scrape_cache`; su vigencia predeterminada
es de 30 minutos y puede configurarse entre 15 y 60 mediante `SCRAPE_CACHE_TTL_MINUTES`. Si MongoDB
no está configurado o no está disponible, el scraper sigue consultando las fuentes directamente.
Git ignora `.env`; no subas la cadena de conexión al repositorio.

### Byparr (opcional)

Byparr solo es necesario si una fuente requiere resolver desafíos de Cloudflare y el scraper puede acceder a Byparr.

```bash
docker run -d --name byparr -p 8191:8191 --restart unless-stopped \
  ghcr.io/thephaseless/byparr:latest
```

Ejecuta el scraper con la URL de Byparr:

```bash
# Bash / Git Bash
BYPARR_URL=http://localhost:8191 npx tsx src/index.ts
```

```powershell
# Windows PowerShell
$env:BYPARR_URL = "http://localhost:8191"
npx tsx src/index.ts
```

Sin `BYPARR_URL`, la integración con Byparr queda desactivada.

---

## 3. Ejecutar el frontend localmente

Abre una segunda terminal desde la raíz del repositorio:

```bash
cd frontend
pnpm install
pnpm dev
```

Abre [http://localhost:5173](http://localhost:5173).

### Conectar con un scraper local

El frontend lee `SCRAPER_BASE_URL`. Para desarrollo, configúralo como `http://localhost:3000` mediante la configuración de entorno de Wrangler/desarrollo utilizada por el proyecto. La configuración del repositorio puede apuntar a un scraper público; no cambies accidentalmente el valor de producción ni subas una URL local al repositorio.

### Comandos del frontend

Ejecuta estos comandos desde `frontend/`:

| Comando | Función |
|---------|---------|
| `pnpm dev` | Inicia el servidor de desarrollo |
| `pnpm preview` | Compila y ejecuta una vista previa local con Wrangler |
| `pnpm check` | Ejecuta las comprobaciones de TypeScript y Svelte |
| `pnpm check:watch` | Ejecuta las comprobaciones de TypeScript y Svelte en modo watch |
| `pnpm build` | Genera una compilación de producción |
| `pnpm format` | Formatea los archivos con Prettier |
| `pnpm lint` | Comprueba el formato con Prettier y ejecuta ESLint |
| `pnpm sync-worker-sources` | Sincroniza los adaptadores de fuentes para el Worker |
| `pnpm deploy` | Sincroniza los adaptadores, compila y despliega con Wrangler |
| `pnpm cf-typegen` | Regenera los tipos de Cloudflare Worker |

---

## 4. Configurar tu propio despliegue

### 4.1 Cloudflare Worker y KV

Archivo de configuración: `frontend/wrangler.jsonc`.

- `name`: nombre del Worker en tu cuenta de Cloudflare.
- `kv_namespaces[0].id`: ID de tu espacio de nombres KV; crea uno propio y no uses el ID de otra persona.
- `vars.SCRAPER_BASE_URL`: URL pública del scraper accesible desde el Worker.
- `triggers.crons`: calendario para precalentar la caché y sincronizar fuentes.

Crea un espacio de nombres KV:

```bash
cd frontend
npx wrangler login
npx wrangler kv namespace create MIKOROKU_CACHE
```

Copia el ID generado en `kv_namespaces[0].id` dentro de `wrangler.jsonc`.

### 4.2 Firebase (opcional)

Las funciones locales siguen disponibles sin Firebase. Para la autenticación o la sincronización de datos compatible:

1. Crea un proyecto en [Firebase Console](https://console.firebase.google.com/).
2. Activa el proveedor de autenticación utilizado por la aplicación.
3. Introduce la configuración del proyecto en `frontend/src/lib/firebase.ts`.

No incluyas credenciales de servidor ni claves privadas en el frontend.

### 4.3 Marca y dominio

- Logotipos y recursos: `frontend/src/lib/assets/` y `frontend/static/`.
- Título y metadatos de la aplicación: `frontend/src/app.html` y los layouts relacionados.
- Dominio personalizado: configura el dominio del Worker en Cloudflare.

---

## 5. Almacenamiento sin conexión

1. Abre la aplicación con Chrome o Edge.
2. Conecta una carpeta principal desde Settings o desde la solicitud de acceso durante una descarga.
3. Concede acceso cuando el navegador lo solicite. Es posible que vuelva a pedir permiso después de un tiempo.
4. En Settings, selecciona el modo de descarga: carpeta local o ZIP/archivo mediante las descargas del navegador.
5. En History, selecciona el modo de historial: Browser cache o Local disk.

Estructura predeterminada de carpetas:

```text
Rokuyomu/
├── Download/
│   ├── Manga/<Title>/...
│   ├── Novel/<Title>/...
│   ├── Anime/<Title>/...
│   └── Movie/<Title>/...
├── Bookmark/
│   ├── bookmarks.json
│   └── covers/
└── History/                 # se utiliza en modo Local disk
    ├── history.json
    └── covers/
```

Las carpetas existentes no se trasladan automáticamente si cambia la ubicación o la estructura de almacenamiento. El historial Browser cache tiene un límite de 80 títulos; Local disk tiene un límite interno aproximado de 10.000 títulos (no es ilimitado).

---

## 6. Desplegar

### 6.1 Scraper

Ejemplo de despliegue en Vercel:

```bash
cd scraper
npm install
npx vercel
```

Después del despliegue, guarda la URL HTTPS del scraper. El Worker de Cloudflare debe poder acceder a ella. Si usas Byparr, comprueba que también sea accesible desde el entorno del scraper; `localhost` solo funciona si Byparr se ejecuta en ese mismo entorno.

Para la caché MongoDB opcional, configura `MONGODB_URI` como variable de entorno/secreto en el servicio del scraper. `SCRAPE_CACHE_TTL_MINUTES` puede configurarse entre `15` y `60` minutos (predeterminado: `30`). No incluyas la cadena de conexión en la configuración del frontend ni la subas a Git.

### 6.2 Desplegar el frontend en Cloudflare Workers

#### Opción A: Despliegue automático mediante Git Integration (Cloudflare Dashboard)

Si conectas el repositorio de GitHub directamente a Cloudflare Workers (**Workers & Pages > [nombre del Worker] > Settings > Builds**), configura **Build configuration** y **Build watch paths** de esta manera:

- **Build configuration:**
  - **Build command:** `pnpm install && pnpm run build`
  - **Deploy command:** `npx wrangler deploy`
  - **Version command:** `npx wrangler versions upload`
  - **Root directory:** `/frontend`
- **Build watch paths:**
  - **Include paths:** `*`
  - **Exclude paths:** `node_modules/**, .git/`
- **API token:** crea un token para la cuenta correcta con estos permisos:
  - **Account > Workers Scripts: Edit**
  - **Account > Workers KV Storage: Edit** si usas la vinculación `MIKOROKU_CACHE`
  - **Account > Workers Builds Configuration: Edit** para compilar y desplegar mediante Git
- Comprueba que Account Resources del token incluya la cuenta propietaria del Worker `rokuyomu` y del espacio de nombres KV. No uses un espacio de nombres de otra cuenta.
- Si los registros muestran `code: 10013`, es posible que falte el permiso Workers Scripts, que el token pertenezca a otra cuenta o que no incluya esa cuenta. Crea otro token con los permisos anteriores o vuelve a conectar Cloudflare Git Integration.

Para las fuentes protegidas por Turnstile/Cloudflare, añade estos secretos al Worker:

- `CF_COOKIE_SORARAW_COM`
- `CF_UA_SORARAW_COM`
- `BYPARR_URL` (opcional; debe ser una URL pública)

Configura las cookies y el user agent en **Worker > Settings > Variables**, no en `wrangler.jsonc`, y nunca subas valores de cookies reales al repositorio.

#### Opción B: Despliegue manual mediante CLI

1. Configura el ID KV y la URL pública del scraper en `frontend/wrangler.jsonc`.
2. Inicia sesión en Cloudflare:
   ```bash
   cd frontend
   npx wrangler login
   ```
3. Despliega:
   ```bash
   pnpm deploy
   ```

`pnpm deploy` sincroniza las fuentes del Worker, compila la aplicación y ejecuta `wrangler deploy`.

---

## 7. Solución de problemas

| Síntoma | Qué comprobar |
|---------|---------------|
| La página principal está vacía o fallan las solicitudes a fuentes | Comprueba `SCRAPER_BASE_URL`, que el scraper esté activo y sea accesible desde el Worker, y luego consulta `GET /health`. Algunas fuentes se ejecutan directamente en el Worker y no necesitan el scraper. |
| NontonganimeID aparece vacío en producción, pero funciona localmente | El Worker prueba primero la fuente directamente y vuelve a intentarlo a través del scraper si encuentra un desafío. Comprueba que `BYPARR_URL` esté activo y sea accesible desde el scraper; verifica `byparr: true` en `GET /health`. |
| Una fuente falla por un desafío | Puede necesitar Byparr; comprueba `BYPARR_URL` y que el scraper pueda acceder a Byparr. |
| La carpeta sin conexión no está disponible | Usa Chrome/Edge, conecta una carpeta y concede acceso. Las descargas ZIP/archivo del navegador siguen disponibles como alternativa. |
| El anime no se reproduce o no se descarga | Comprueba `/api/anime/sources`, prueba otra fuente y confirma que el episodio ofrezca un stream HLS, MP4 o embed. Para descargar episodios sin conexión se necesita MP4 directo. |
| El historial solo muestra 80 títulos como máximo | La página History aún usa Browser cache. Cambia a Local disk para elevar el límite interno a unos 10.000 títulos. |
| KV falla durante el despliegue | Comprueba que la vinculación se llame `MIKOROKU_CACHE` y que el ID del espacio de nombres en `wrangler.jsonc` pertenezca a tu cuenta de Cloudflare. |
| Check falla después de cambiar dependencias | Desde `frontend/`, ejecuta `pnpm install` y luego `pnpm check`. |

---

## 8. Flujo de trabajo diario

Ejecuta el scraper y el frontend en terminales separados:

```bash
# Terminal 1
cd scraper
npx tsx src/index.ts
```

```bash
# Terminal 2
cd frontend
pnpm dev
```

Los adaptadores del scraper están en `scraper/src/sources/impl/`. La interfaz está en `frontend/src/routes/` y los componentes compartidos en `frontend/src/lib/`. Después de cambiar la lista de fuentes del Worker, ejecuta `pnpm sync-worker-sources` desde `frontend/`.

---

## 9. Archivos importantes

| Archivo | Función |
|---------|---------|
| `frontend/wrangler.jsonc` | Nombre del Worker, vinculación KV, URL del scraper y calendario cron |
| `frontend/src/lib/firebase.ts` | Configuración opcional de Firebase |
| `frontend/src/lib/utils/localFs.ts` | Acceso a carpetas locales y nombres de carpetas sin conexión |
| `frontend/src/lib/stores/history.ts` | Administración del historial y límites según el modo |
| `frontend/src/lib/stores/preferences.ts` | Preferencias de tema, lector, descargas, privacidad e historial |
| `frontend/src/lib/utils/backup.ts` | Exportación e importación de copias JSON |
| `scraper/src/index.ts` | Punto de entrada de la API scraper |
| `scraper/src/db.ts` | Conexión MongoDB opcional para la caché de respuestas del scraper |
| `scraper/src/lib/fetchWithCf.ts` | Gestión de fetch e integración con Byparr |

---

## 10. Licencia y contribuciones

Consulta `LICENSE.txt` en la raíz del repositorio. Al contribuir, respeta la estructura del proyecto y no subas `node_modules/`, archivos `.env` con secretos ni IDs KV que pertenezcan a otra persona.
