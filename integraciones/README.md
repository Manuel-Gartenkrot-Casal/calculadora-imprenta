# Presupuestos automáticos por mail

```
Mail del cliente → Gemini lo interpreta → /api/cotizar calcula → borrador de respuesta en Gmail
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

## 3. Script de Gmail (Google Apps Script)

1. Entrá a [script.google.com](https://script.google.com) con la **cuenta de Gmail que recibe los pedidos** → **Nuevo proyecto**.
2. Borrá el contenido y pegá `gmail-presupuestos.gs`.
3. **Configuración del proyecto** (engranaje) → **Propiedades del script** → agregá:

   | Propiedad | Valor |
   |---|---|
   | `GEMINI_API_KEY` | La clave de AI Studio |
   | `COTIZADOR_URL` | `https://TU-PROYECTO.vercel.app` |
   | `COTIZADOR_API_KEY` | La misma clave que pusiste en Vercel |
   | `BUSQUEDA` (opcional) | Qué mails mirar. Por defecto: `in:inbox newer_than:2d -from:me -label:cotizador-procesado`. Si tenés un filtro de Gmail que etiqueta los pedidos, usá algo como `label:pedidos -label:cotizador-procesado`. |
   | `GEMINI_MODEL` (opcional) | Otro modelo de Gemini, si querés cambiarlo. |

4. Elegí la función `procesarMails` y tocá **Ejecutar**. Google te pide permisos para Gmail y conexiones externas: aceptalos. Mirá el **Registro de ejecución** y los borradores en Gmail.
5. Cuando funcione, ejecutá una vez `instalarDisparador`: desde ahí corre solo cada 10 minutos.

## Formulario del sitio web

El formulario de presupuesto de imprentaecologicaweb (Web3Forms) muestra el papel y una fila por diseño (ancho, alto y cantidad de cada uno) cuando eligen **Etiquetas y stickers**, **Tarjetas de presentación** o **Tags y postales**. El mail que llega trae esos datos legibles y además un campo `pedido_cotizador` con el pedido en el formato de la API.

El script reconoce ese campo y cotiza directo, sin pasar por Gemini (más preciso y sin gastar cuota). Los pedidos de otros productos o los mails escritos a mano siguen pasando por Gemini.

El borrador se responde a la dirección de **Reply-To** del mail. Web3Forms la completa con el correo que dejó el cliente, así que la respuesta le llega a él y no a Web3Forms. Si ves borradores dirigidos a `notify@web3forms.com`, revisá en el panel de Web3Forms que el "Reply-To" esté activado.

Para que el formulario liste los papeles desde la calculadora se usa `GET /api/productos`; si no responde, el sitio usa una lista fija. **Si agregás o cambiás papeles en la calculadora, actualizá también la lista `PAPELES` de `index.html` del sitio.**

## Cuando el cliente no sabe bien qué quiere

El script decide así:

1. **Pedido completo** (producto, medida y cantidad de cada diseño): presupuesto exacto → `cotizador/borrador`.
2. **Se sabe el producto pero falta algo** ("quiero etiquetas para mis frascos, ¿cuánto salen?"): precios de referencia con medidas y cantidades habituales, más las preguntas que hacen falta, con sugerencias concretas → `cotizador/orientativo`. Así el cliente ya tiene una idea de precio y le es más fácil decidir.
3. **No se sabe ni el producto** ("necesito algo para mi marca"): un mail solo con preguntas → `cotizador/faltan-datos`.
4. **Pide algo que la calculadora no cotiza** (packaging, folletos): sin borrador → `cotizador/revisar`.

Gemini nunca inventa medidas ni cantidades: si el cliente no las dice o da un rango ("500 o 1000"), quedan vacías y se cotizan como referencia.

## Cómo queda en Gmail

| Etiqueta | Significa |
|---|---|
| `cotizador/borrador` | Hay un borrador con el presupuesto. Revisalo y envialo. |
| `cotizador/orientativo` | Hay un borrador con precios de referencia y preguntas. |
| `cotizador/faltan-datos` | Hay un borrador solo con preguntas (no se sabe qué producto quiere). |
| `cotizador/revisar` | No se pudo cotizar solo (algo no entra en el pliego, producto que no está en la calculadora, error). El motivo está en **Ejecuciones** del script. |
| `cotizador/procesado` | Ya se miró. Los mails que no son pedidos quedan solo con esta. |

## Límites conocidos

- Si el cliente pide varias cantidades alternativas ("500 o 1000"), recibe la tabla de referencia con 100, 250, 500 y 1000.
- Productos que no están en la calculadora van a `cotizador/revisar`.
- Mirá siempre el borrador antes de enviarlo: la IA puede interpretar mal un pedido confuso.
