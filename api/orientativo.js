// POST /api/orientativo — precios de referencia cuando el cliente todavía no definió medida o cantidad.
// Mismo formato que /api/cotizar, pero ancho/alto/cantidad/papel/modelos pueden faltar:
// cotiza medidas típicas del producto × 100/250/500/1000 unidades y arma el mail con las preguntas.
// Cuerpo: { "trabajos": [ { "producto": "stickers", "modelos": [ {}, { "ancho": 7, "alto": 7 } ] } ],
//           "preguntas": ["¿Qué medida tendría cada diseño?"] }   ← preguntas es opcional
import { checkAuth } from "./_auth.js";
import { getCoeficiente } from "./_dolar.js";
import { cotizarOrientativo } from "../src/utils/pedido.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false, errores: ["Usá POST."] });
  if (!checkAuth(req, res)) return;

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ ok: false, errores: ["El cuerpo no es JSON válido."] });
    }
  }

  let dolar;
  try {
    dolar = await getCoeficiente();
  } catch (err) {
    return res.status(503).json({ ok: false, errores: [err.message] });
  }

  const { status, body: out } = cotizarOrientativo(body, { coeficiente: dolar.coeficiente });
  if (out.ok) out.coeficienteDolar = dolar.coeficiente;
  return res.status(status).json(out);
}
