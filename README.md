# TradeLab — estructura del proyecto

```
/ (raíz del repo)
  render.yaml           ← Blueprint de Render (PostgreSQL + Web Service)
  bot-app/              ← EL PROYECTO PRINCIPAL. npm install AQUÍ.
    server.js             (servidor con login por código de un solo uso)
    auth/login.html       (pantalla de inicio de sesión)
    auth/admin.html       (panel administrativo: crear cuentas / códigos)
    public/home.html      (Home — avatar con las iniciales del usuario)
    public/options.html   (Options → tarjeta "Bot Builder" a la app real)
    public/assets/sim/    (js + imágenes de home/options)
    src/...               (app real del bot)
    DEPLOY.md             ← guía paso a paso de Render + PostgreSQL
    LEEME.md              ← detalle del fix de nav
  README.md             ← este archivo
```

## Cómo funciona el acceso

1. En `/admin` (con `ADMIN_PASSWORD`) creas una cuenta: nombre, teléfono e
   iniciales. Se genera un código de 6 dígitos.
2. La persona abre el sitio, ve `/login`, escribe el código y entra a
   `home.html` con sus iniciales en el avatar.
3. El código queda marcado como usado: no sirve una segunda vez, y en ese
   dispositivo la pantalla de login ya no vuelve a salir.
4. Todo el bot-app (`home.html`, `options.html`, app React, assets) solo se
   sirve con sesión válida.

Las cuentas se guardan en PostgreSQL (`DATABASE_URL`). Sin esa variable
(pruebas locales) se usan en `bot-app/data/db.json`.

## Correr localmente

```bash
cd bot-app
npm install
npm run build
npm start        # http://localhost:4003  (admin local: admin123)
```

## Conexión de prueba con el sitio de Nequi

1. En Nequi abre **Tu info → Estado de conexión de pruebas** y pulsa **Generar código**. Copia el código `CON-…` antes de que venzan cinco minutos.
2. Inicia sesión en TradeLab, abre **Datos personales → Vincular Nequi de prueba** y pega el código. El estado aparece en cada sitio después de canjearlo.
3. Para cerrar la conexión, pulsa **Desvincular** desde cualquiera de los sitios. El código anterior admite un solo canje.

La vinculación funciona con la sesión y la base de datos habituales de TradeLab. En Render, el backend autoriza el origen `https://nequi-ys45.onrender.com` por defecto. Para probar con otro origen, configura `NEQUI_CONNECTION_ORIGIN` en TradeLab y el origen de TradeLab en `nequi/conexion-pruebas.js`. La base guarda el vínculo y el navegador de Nequi conserva una clave dedicada para consultar o cerrar ese vínculo. Entre ambos sitios solo circulan el código, la clave del navegador y el estado de la conexión.

### Actividad de retiros de prueba

Con los sitios vinculados, cada retiro simulado aparece de inmediato como **Pendiente** en **Tu info → Estado de conexión de pruebas → Actividad de prueba**. El plazo de cuatro minutos se cuenta desde que TradeLab registra la solicitud. El detalle muestra la hora de solicitud y la disponibilidad programada en `America/Bogota`.

TradeLab aplica un descuento del 15 % al importe en USD y guarda la tasa de prueba junto con la solicitud. Por defecto usa `4000` COP por USD. Puedes cambiarla para solicitudes futuras con `TEST_USD_COP_RATE` en el servicio de TradeLab. El neto en pesos es una estimación de prueba. Los reenvíos conservan el importe, la tasa y la hora originales. Los registros anteriores a este cambio conservan sus datos en USD.


## Desplegar en Render

Ver `bot-app/DEPLOY.md`.
