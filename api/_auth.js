// Clave de acceso: header "x-api-key: <clave>" o "Authorization: Bearer <clave>".
export function checkAuth(req, res) {
  const key = process.env.COTIZADOR_API_KEY;
  if (!key) {
    res.status(500).json({ ok: false, errores: ["Falta configurar COTIZADOR_API_KEY en Vercel."] });
    return false;
  }
  const auth = req.headers.authorization || "";
  const sent = req.headers["x-api-key"] || (auth.startsWith("Bearer ") ? auth.slice(7) : "");
  if (sent !== key) {
    res.status(401).json({ ok: false, errores: ["Clave de API inválida o ausente."] });
    return false;
  }
  return true;
}
