# Laboratorio Deriv y Nequi

El backend Node.js comparte eventos de **simulación** mediante REST y WebSocket. Los dos proyectos tienen una ruta independiente `/laboratorio.html` que abre el panel correspondiente. El laboratorio usa su propia base SQLite. El acuse de Nequi representa la recepción del evento por su panel de pruebas.

## Ejecutar en local

Requiere Node.js 22.13 o superior, npm y Python 3 para servir el panel estático en desarrollo.

1. En `de/integration-lab`, instala las dependencias del laboratorio con `npm ci`.
2. Desde `de/bot-app`, arranca TradeLab con el laboratorio activado. La ruta de Deriv conserva el acceso por cuenta de prueba de TradeLab. Puedes crear una cuenta para la prueba desde `/admin`.

   ```bash
   npm ci --include=dev
   NEXT_PUBLIC_APP_BUILD=false npm --ignore-scripts run build
   export DATA_DIR="$(mktemp -d)" PORT=4003
   export ADMIN_PASSWORD="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
   export LAB_ACCESS_CODE="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
   export LAB_DB_PATH="$DATA_DIR/simulations.sqlite"
   export LAB_ORIGIN=http://127.0.0.1:4003
   export LAB_FRAME_ORIGINS=http://127.0.0.1:4011
   DATABASE_URL= node server.js
   ```

3. Desde `nequi`, sirve una copia temporal del panel con el origen local. El archivo del repositorio conserva el origen de Render.

   ```bash
   panel_dir="$(mktemp -d)"
   sed 's|https://tradelab-bot-vcnw.onrender.com|http://127.0.0.1:4003|' laboratorio.html > "$panel_dir/laboratorio.html"
   python3 -m http.server 4011 --bind 127.0.0.1 --directory "$panel_dir"
   ```

4. Abre `/laboratorio.html` en el puerto 4003 tras iniciar sesión en TradeLab y abre la misma ruta en el puerto 4011 desde una segunda sesión. Ingresa el mismo `LAB_ACCESS_CODE` en ambos.
5. En el panel local de Nequi, genera un código de vinculación `LAB-…` e ingrésalo en el panel local de Deriv. Caduca en cinco minutos y admite un solo uso.
6. Programa un retiro de prueba en Deriv. A los 240 segundos estará disponible para Nequi. Cuando Nequi lo recibe, envía el acuse y Deriv actualiza el estado. El registro de simulación muestra el importe bruto, la comisión del 15 %, el neto y, si hay tasa de prueba, la conversión estimada a pesos. El importe publicado en el aviso corresponde a esa estimación o al neto en USD si falta la tasa.

El laboratorio también se puede ejecutar como servidor independiente. Desde `de/integration-lab`, configura `.env` a partir de `.env.example`, añade un código de acceso aleatorio y ejecuta `npm start`. Los paneles independientes están en `/panel?app=deriv` y `/panel?app=nequi`.

## Variables y despliegue

| Variable | Uso |
| --- | --- |
| `LAB_HOST` | Dirección de escucha. Por defecto `127.0.0.1`. Usa `0.0.0.0` si el proxy privado está en otro contenedor. |
| `LAB_PORT` | Puerto interno del backend. Por defecto `4010`. |
| `LAB_ORIGIN` | Origen que utiliza el navegador para el backend, con protocolo y sin ruta. |
| `LAB_FRAME_ORIGINS` | Orígenes de los dos paneles, separados por comas, sin rutas. Solo esos orígenes y el del propio backend pueden incrustarlo. |
| `LAB_DB_PATH` | Ruta a SQLite. En despliegue, usa un volumen persistente con permisos de escritura. |
| `LAB_USD_COP_RATE` | Tasa de prueba opcional en COP por USD. Queda guardada con cada evento nuevo. |
| `LAB_ACCESS_CODE` | Código compartido de un grupo de pruebas de confianza. Usa un valor aleatorio y consérvalo en la configuración privada del backend. |

Para los servicios Render existentes:

- TradeLab (`tradelab-bot-vcnw.onrender.com`) aloja el backend bajo `/integration-lab` y su panel en `/laboratorio.html`. Usa la rama `claude/project-thread-vx0kxw`, la raíz del repositorio como directorio del servicio, el comando de compilación `npm ci --prefix bot-app --include=dev && npm ci --prefix integration-lab --omit=dev && npm --prefix bot-app run build` y el arranque `cd bot-app && node server.js`. La raíz permite que Render incluya ambos directorios.
- Configura el código secreto `LAB_ACCESS_CODE` y `LAB_FRAME_ORIGINS=https://nequi-ys45.onrender.com` en TradeLab. Ajusta `LAB_DB_PATH` a un archivo SQLite en el volumen persistente del servicio. El origen se deduce de `RENDER_EXTERNAL_URL` y se puede fijar con `LAB_ORIGIN=https://tradelab-bot-vcnw.onrender.com`. TradeLab comparte su puerto HTTPS y WebSocket con el laboratorio. Las variables `LAB_HOST` y `LAB_PORT` se aplican al modo independiente. La aplicación también carga `tradelab-lab.env` de Render si está disponible. Las variables definidas en Environment tienen prioridad.
- Nequi (`nequi-ys45.onrender.com`) sirve el panel `/laboratorio.html` desde `version-ryan-castro`. El iframe ya apunta a TradeLab. Si el alojamiento impone CSP, autoriza `https://tradelab-bot-vcnw.onrender.com` como origen del iframe.
- Al autorizar el origen de Nequi, el servidor limita el acceso entre sitios a los controles de vinculación del rol de Nequi, autenticados con el código del laboratorio. Verifica `GET /integration-lab/health`, `/integration-lab/ws` y los dos paneles. Mantén una sola instancia activa para compartir presencia y programación. El código concede acceso a todo el grupo de pruebas.


Si `/integration-lab/health` devuelve 503, el campo `reason` indica el ajuste pendiente. Por ejemplo, `access_code_missing` indica que falta el código, `database_path_missing` que falta `LAB_DB_PATH`, `database_unwritable` que SQLite no puede escribir en la ruta y `dependencies_unavailable` que el paquete del laboratorio no se pudo cargar. La respuesta de salud no incluye valores de configuración. Si las claves VAPID no son válidas, TradeLab registra un aviso y mantiene disponible la vinculación.

En los sitios desplegados, la vinculación se puede hacer desde las opciones de configuración. En Nequi, abre **Tu info → Estado de conexión de pruebas**, autentícate con `LAB_ACCESS_CODE` y pulsa **Generar código LAB**. En TradeLab, abre **Datos personales → Vincular Nequi de prueba** y pega el código `LAB-…`. La sesión de TradeLab autoriza ese paso.

La política de almacenamiento de cada navegador puede pedir el código de nuevo al recargar un iframe de otro sitio. El historial y los estados se recuperan del servidor al reconectar.

## Avisos push de simulación

Genera un par VAPID una vez desde `integration-lab` con `npm exec -- web-push generate-vapid-keys`. En el servicio de TradeLab configura `LAB_VAPID_PUBLIC_KEY`, `LAB_VAPID_PRIVATE_KEY` (secreto) y `LAB_VAPID_SUBJECT` (un contacto propio, por ejemplo en formato `mailto:`). Conserva las claves al actualizar el servicio.

En el panel de Nequi, una vez vinculado, selecciona **Abrir el panel para activar avisos**. En la pestaña nueva, autentícate en el laboratorio y concede permiso desde **Activar avisos push**. El permiso del navegador se concede en esa pestaña. Web Push requiere un navegador compatible y HTTPS en Render. El dispositivo debe mantener habilitados los avisos.

El servidor guarda los avisos pendientes en SQLite cuando vence el temporizador, reintenta los fallos transitorios y retira las suscripciones caducadas. Un aviso abre el detalle de la simulación. Desvincular elimina las suscripciones del grupo.

## API y adaptadores

`GET /health` comprueba que el proceso responde. Las rutas de eventos requieren `Authorization: Bearer <código>` y `X-Lab-Role: deriv|nequi`.

- `POST /api/events` recibe `{ "mode": "simulation", "requestId": "...", "amount": "12.34" }` desde Deriv. Reusar la clave con el mismo importe devuelve el evento existente. Un importe diferente para la misma clave devuelve un conflicto.
- `GET /api/events` devuelve una vista de los eventos y la presencia. En Nequi solo aparecen entregas disponibles o recibidas. La vista prioriza las pendientes de acuse.
- `POST /api/events/:id/ack` registra el primer acuse de Nequi. Los acuses repetidos conservan su fecha original.
- `/ws` recibe como primer mensaje `{ "role": "...", "code": "..." }` y transmite instantáneas actualizadas. Los clientes reconectan con espera progresiva. El servidor usa ping/pong para detectar conexiones caídas.

SQLite almacena creación, programación, disponibilidad y recepción como instantes UTC. Los paneles los muestran en `America/Bogota`. El servidor recupera plazos vencidos tras un reinicio y distingue la disponibilidad en el servidor de la recepción por el panel.

`adapters.mjs` define el punto de extensión de verificación. Para un proveedor real, la implementación deberá validar la autenticidad de la evidencia, correlacionar el retiro y devolver el identificador oficial, importe, moneda, estado y fecha efectiva de liquidación. El adaptador actual responde con `verified: false`. Las rutas y la base de este laboratorio aceptan exclusivamente simulaciones. Un futuro servicio financiero deberá tener persistencia y autorización propias.

## Verificación

Ejecuta `npm test` desde este directorio. La prueba cubre simultaneidad, duplicados, control de acceso, presencia, temporizadores, recuperación tras reinicio y acuses repetidos en una base temporal.
