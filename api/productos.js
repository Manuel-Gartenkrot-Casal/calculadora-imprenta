// GET /api/productos — productos, papeles y reglas, para que la IA sepa qué puede pedir.
import { catalogo } from "../src/utils/pedido.js";

export default function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=300");
  return res.status(200).json(catalogo());
}
