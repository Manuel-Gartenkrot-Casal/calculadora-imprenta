// POST /api/cotizar — cotiza un pedido con la misma lógica que la calculadora.
// Ejemplo de cuerpo:
// { "trabajos": [ { "producto": "stickers", "papel": "kraft_r", "dobleFaz": false,
//     "modelos": [ { "ancho": 5, "alto": 5, "cantidad": 500 }, { "forma": "circulo", "ancho": 7, "cantidad": 200 } ] } ] }
import { checkAuth } from "./_auth.js";
import { getCoeficiente } from "./_dolar.js";
import { cotizarPedido, catalogo } from "../src/utils/pedido.js";

export default async function handler(req, res) {
  if (req.method === "GET") return res.status(200).json({ uso: "POST con JSON { trabajos: [...] }", ...catalogo() });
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

  const { status, body: out } = cotizarPedido(body, { coeficiente: dolar.coeficiente });
  if (out.ok) {
    out.dolar = { oficialVenta: dolar.dolar, fecha: dolar.fecha };
    if (dolar.aviso) out.avisos.push(dolar.aviso);
  }
  return res.status(status).json(out);
}
