# Presupuestos automáticos por mail

```
Mail del cliente → Gemini lo interpreta → /api/cotizar calcula → borrador de respuesta en info@ (IMAP)
```

La IA solo lee el mail y arma el pedido. **El precio sale siempre de la calculadora**, y la respuesta queda como **borrador**: nada se envía sin que lo revises.

## 1. API en Vercel

En el proyecto de Vercel: **Settings → Environment Variables**.

| Variable | Obligatoria | Qué poner |
|---|---|---|
| `COTIZADOR_API_KEY` | Sí | Una clave larga inventada por vos (por ejemplo, el resultado de `openssl rand -hex 24`). Sin ella la API no cotiza. |
| `COEFICIENTE_MINIMO` | Recomendada | Piso del coeficiente del dólar, por ejemplo `1.12`. La web nunca baja el coeficiente aunque baje el dólar; la API no tiene memoria, así que usa este valor como piso. También se usa si dolarapi.com no responde. Copiá el que ves en Ajustes de la calculadora y actualizalo de vez en cuando. |

Después hacé **Redeploy** para que tome las variables.

Endpoints:

- `GET /api/productos` — catálogo (productos, papeles, medidas mínimas). Público, sin precios.
- `POST /api/cotizar` — presupuesto exacto. Header `x-api-key: <tu clave>`.
- `POST /api/orientativo` — precios de referencia cuando falta la medida, la cantidad o el papel: cotiza 3 medidas típicas del producto × 100/250/500/1000 unidades y arma el mail con las preguntas para cerrar el pedido. Lo que el cliente sí definió se respeta. Mismo header.

Ejemplo:

```bash
curl -X POST https://TU-PROYECTO.vercel.app/api/cotizar \
  -H "Content-Type: application/json" -H "x-api-key: TU_CLAVE" \
  -d '{"trabajos":[{"producto":"stickers","papel":"kraft","modelos":[{"ancho":5,"alto":5,"cantidad":500}]}]}'
```

Devuelve `total`, `trabajos` (subtotal y valor unitario de cada uno), `condiciones`, `avisos` y `mensajeMail` (`text` y `html`, el mismo mail que arma la calculadora). Si falta un dato o algo no entra en el pliego, responde `400` con `errores` en español.

La pinza (5 mm) y el recargo por modelo extra ($10.000) son los valores por defecto de la calculadora.

## 2. IA: Gemini (gratis)

1. Entrá a [Google AI Studio](https://aistudio.google.com/apikey) con tu cuenta de Google y creá una **API key**.
2. El script usa `gemini-flash-latest`, que apunta siempre al modelo Flash vigente. Tiene capa gratuita y alcanza de sobra para algunas decenas de mails por día.

**Privacidad:** en la capa gratuita, Google puede usar el contenido de las consultas para mejorar sus productos. Si no querés que los mails de clientes se usen así, activá la facturación en AI Studio (el costo por mail es de centavos).

## 3. Lectura de info@ (GitHub Actions + IMAP)

La casilla `info@imprentaecologica.com` está en el servidor de toWebs, no en Gmail. El script `imap/presupuestos.mjs` entra por IMAP cada 10 minutos (workflow **Presupuestos por mail**, `.github/workflows/presupuestos-imap.yml`) y guarda los borradores en la carpeta **Borradores** de esa misma casilla. Los revisás y los enviás desde tu correo de siempre (webmail de toWebs, Outlook, celular). **Nunca envía nada solo.**

En GitHub → este repo → **Settings → Secrets and variables → Actions**:

| Tipo | Nombre | Valor |
|---|---|---|
| Variable | `IMAP_HOST` | `mail.imprentaecologica.com` (el `.com.ar` da error de certificado) |
| Variable | `IMAP_USER` | `info@imprentaecologica.com` |
| Variable | `COTIZADOR_URL` | `https://calculadora-imprenta-seven.vercel.app` |
| Secret | `IMAP_PASSWORD` | La contraseña de la casilla info@ (la del cPanel / webmail) |
| Secret | `GEMINI_API_KEY` | La clave de AI Studio |
| Secret | `COTIZADOR_API_KEY` | La misma clave que pusiste en Vercel |

Mientras falte `IMAP_HOST`, el workflow no hace nada.

Para probar: **Actions → Presupuestos por mail → Run workflow** con "Solo probar" tildado. Lee y clasifica los mails de los últimos 2 días sin guardar borradores ni marcar nada; el registro muestra cuántos de cada tipo encontró. Destildado, hace la vuelta real.

Variables opcionales (en el workflow o como variables de Actions): `GEMINI_MODEL`, `DIAS` (cuántos días hacia atrás mira, 2 por defecto).

**El repo es público y los registros de Actions también.** Por eso el script no registra nada del cliente: ni remitente, ni asunto, ni contenido. Solo conteos y códigos de error. No agregues `console.log` con datos de los mails.

**Límites de GitHub Actions:** los procesos programados pueden demorarse 5 a 15 minutos. En repos públicos, GitHub los desactiva si el repo pasa 60 días sin commits: te avisa por mail y se reactivan desde la pestaña Actions con un clic.

## Formulario del sitio web

El formulario de presupuesto de imprentaecologicaweb (Web3Forms) muestra el papel y una fila por diseño (ancho, alto y cantidad de cada uno) cuando eligen **Etiquetas y stickers**, **Tarjetas de presentación** o **Tags y postales**. El mail que llega trae esos datos legibles y además un campo `pedido_cotizador` con el pedido en el formato de la API.

El script reconoce ese campo y cotiza directo, sin pasar por Gemini (más preciso y sin gastar cuota). Los pedidos de otros productos o los mails escritos a mano siguen pasando por Gemini.

El borrador se responde a la dirección de **Reply-To** del mail. Web3Forms la completa con el correo que dejó el cliente, así que la respuesta le llega a él y no a Web3Forms. Si ves borradores dirigidos a `notify@web3forms.com`, revisá en el panel de Web3Forms que el "Reply-To" esté activado.

Para que el formulario liste los papeles desde la calculadora se usa `GET /api/productos`; si no responde, el sitio usa una lista fija. **Si agregás o cambiás papeles en la calculadora, actualizá también la lista `PAPELES` de `index.html` del sitio.**

## Cuando el cliente no sabe bien qué quiere

El script decide así:

1. **Pedido completo** (producto, medida y cantidad de cada diseño): presupuesto exacto → borrador.
2. **Se sabe el producto pero falta algo** ("quiero etiquetas para mis frascos, ¿cuánto salen?"): precios de referencia con medidas y cantidades habituales, más las preguntas que hacen falta, con sugerencias concretas → borrador. Así el cliente ya tiene una idea de precio y le es más fácil decidir.
3. **No se sabe ni el producto** ("necesito algo para mi marca"): un mail solo con preguntas → borrador.
4. **Pide algo que la calculadora no cotiza** (packaging, folletos): sin borrador → carpeta Cotizador-Revisar.

Gemini nunca inventa medidas ni cantidades: si el cliente no las dice o da un rango ("500 o 1000"), quedan vacías y se cotizan como referencia.

## Cómo queda en la casilla

| Dónde | Significa |
|---|---|
| Carpeta **Borradores** | Un borrador por pedido: presupuesto exacto, precios de referencia con preguntas, o solo preguntas. Revisalo y envialo. |
| Carpeta **Cotizador-Revisar** | Copia de los mails que no se pudieron cotizar solos (no entra en el pliego, producto que no está en la calculadora, o falló 3 veces seguidas). El original sigue en la Bandeja de entrada. |
| Bandeja de entrada | No cambia: el script no mueve mails ni los marca como leídos. Los que ya miró llevan la marca IMAP invisible `$CotizadorProcesado`. |

Para que el script vuelva a mirar un mail, quitale esa marca (desde un cliente que muestre palabras clave, como Thunderbird) o reenviátelo.

## Límites conocidos

- Si el cliente pide varias cantidades alternativas ("500 o 1000"), recibe la tabla de referencia con 100, 250, 500 y 1000.
- Productos que no están en la calculadora van a `cotizador/revisar`.
- Mirá siempre el borrador antes de enviarlo: la IA puede interpretar mal un pedido confuso.
