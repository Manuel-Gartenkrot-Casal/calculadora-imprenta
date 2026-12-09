// Dólar oficial para la API, con el mismo cálculo de coeficiente que la calculadora web.
// Los archivos que empiezan con "_" no son endpoints en Vercel.
import { DOLAR_API_URL, coefFromDolar } from "../src/data/dolar.js";

const TTL = 5 * 60 * 1000;
let cache = null;

// COEFICIENTE_MINIMO (opcional): piso para el coeficiente. La web nunca baja el coeficiente aunque baje
// el dólar; con esta variable la API tampoco baja de ese valor. También se usa si dolarapi.com no responde.
export async function getCoeficiente() {
  const minimo = parseFloat(process.env.COEFICIENTE_MINIMO) || 0;
  if (cache && Date.now() - cache.at < TTL) return { ...cache.data, coeficiente: Math.max(cache.data.coeficiente, minimo) };
  try {
    const res = await fetch(DOLAR_API_URL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const oficial = (await res.json()).find((d) => d.casa === "oficial");
    if (!oficial) throw new Error("sin dólar oficial");
    const data = { coeficiente: Math.max(1, coefFromDolar(oficial.venta)), dolar: oficial.venta, fecha: oficial.fechaActualizacion };
    cache = { at: Date.now(), data };
    return { ...data, coeficiente: Math.max(data.coeficiente, minimo) };
  } catch (err) {
    if (minimo) return { coeficiente: minimo, dolar: null, fecha: null, aviso: `No se pudo consultar el dólar (${err.message}); se usó COEFICIENTE_MINIMO.` };
    if (cache) return { ...cache.data, aviso: "No se pudo actualizar el dólar; se usó el último valor obtenido." };
    throw new Error(`No se pudo consultar el dólar oficial: ${err.message}`);
  }
}
