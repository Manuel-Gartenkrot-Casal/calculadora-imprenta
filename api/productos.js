// GET /api/productos — productos, papeles y reglas, para que la IA sepa qué puede pedir.
// Público y sin precios: el formulario del sitio web lo lee para listar los papeles.
import { catalogo } from "../src/utils/pedido.js";

export default function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=300");
  return res.status(200).json(catalogo());
}
