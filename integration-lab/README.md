# Laboratorio Deriv y Nequi

El backend Node.js comparte eventos de **simulación** mediante REST y WebSocket. Los dos proyectos tienen una ruta independiente `/laboratorio.html` que abre el panel correspondiente. El laboratorio usa su propia base SQLite. El acuse de Nequi representa la recepción del evento por su panel de pruebas.

## Ejecutar en local

Requiere Node.js 22.13 o superior, npm y Python 3 para servir el panel estático en desarrollo.

1. En `de/integration-lab`, instala, configura un código local aleatorio y arranca el backend. Ejecuta la copia de configuración inicial solo si todavía no existe `.env`.

   ```bash
   npm ci
   cp -n .env.example .env
   # Primera ejecución. Añade el código sin imprimirlo.
   if grep -qx 'LAB_ACCESS_CODE=' .env; then
     node --input-type=module - <<'JS'
   import { randomBytes } from 'node:crypto';
   import { readFileSync, writeFileSync } from 'node:fs';
   const file = '.env';
   const config = readFileSync(file, 'utf8');
   writeFileSync(file, config.replace(/^LAB_ACCESS_CODE=$/m, 'LAB_ACCESS_CODE=' + randomBytes(24).toString('hex')));
   JS
   fi
   chmod 600 .env
   npm start
   ```

2. En otra terminal, desde `de/bot-app`, arranca TradeLab. La ruta de Deriv conserva el acceso por cuenta de prueba de TradeLab. El panel `/admin` permite crear esa cuenta y obtener su código de acceso.

   ```bash
   npm ci --include=dev
   NEXT_PUBLIC_APP_BUILD=false npm --ignore-scripts run build
   export DATA_DIR="$(mktemp -d)" PORT=4003
   export ADMIN_PASSWORD="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
   DATABASE_URL= node server.js
   ```

3. En otra terminal, desde `nequi`, sirve únicamente su página del laboratorio para la prueba local.

   ```bash
   panel_dir="$(mktemp -d)"
   cp laboratorio.html "$panel_dir/"
   python3 -m http.server 4011 --bind 127.0.0.1 --directory "$panel_dir"
   ```

4. Abre `/laboratorio.html` en el puerto 4003 tras iniciar sesión en TradeLab. Abre la misma ruta en el puerto 4011 en un segundo navegador o perfil. Ingresa el valor de `LAB_ACCESS_CODE` en ambos paneles. El código se conserva durante la sesión de la pestaña cuando el navegador permite almacenamiento de sesión embebido.
5. Programa un retiro de prueba en Deriv. Al pasar 240 segundos estará disponible para Nequi. Su panel enviará el acuse al recibirlo y Deriv actualizará el estado. Puedes cerrar ambas páginas: al regresar, el servidor conserva los plazos y devuelve el estado registrado.

## Variables y despliegue

| Variable | Uso |
| --- | --- |
| `LAB_HOST` | Dirección de escucha. Por defecto `127.0.0.1`. Usa `0.0.0.0` si el proxy privado está en otro contenedor. |
| `LAB_PORT` | Puerto interno del backend. Por defecto `4010`. |
| `LAB_ORIGIN` | Origen que utiliza el navegador para el backend, con protocolo y sin ruta. |
| `LAB_FRAME_ORIGINS` | Orígenes de los dos paneles, separados por comas, sin rutas. Solo esos orígenes y el del propio backend pueden incrustarlo. |
| `LAB_DB_PATH` | Ruta a SQLite. En despliegue, usa un volumen persistente con permisos de escritura. |
| `LAB_ACCESS_CODE` | Código compartido de un grupo de pruebas de confianza. Usa un valor aleatorio y consérvalo en la configuración privada del backend. |

Para usar dominios y dispositivos distintos, coloca una instancia del backend detrás de HTTPS con soporte de WebSocket en `/ws`. Configura `LAB_ORIGIN` con su origen HTTPS y `LAB_FRAME_ORIGINS` con los dos orígenes autorizados. Cambia el origen del `src` del iframe en ambos archivos `laboratorio.html`, conservando `/panel?app=deriv` y `/panel?app=nequi`, respectivamente. Sirve las páginas por HTTPS y habilita ese origen de iframe en la política CSP del alojamiento si aplica. Mantén el backend como una sola instancia activa para que todos los sockets compartan la misma presencia y el mismo programador. El código da acceso a todo el grupo de pruebas.

La política de almacenamiento de cada navegador puede pedir el código de nuevo al recargar un iframe de otro sitio. El historial y los estados se recuperan del servidor al reconectar.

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
