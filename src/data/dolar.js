// Cotización de referencia: los precios de products.js están cargados con este dólar oficial.
export const DOLAR_API_URL = "https://dolarapi.com/v1/ambito/dolares";
export const DOLAR_BASE = 1505;
export const FECHA_BASE = "18/07/2026";

// Coeficiente que se aplica a los precios: dólar oficial de venta actual sobre el de referencia, redondeado a 4 decimales.
export function coefFromDolar(venta) {
  return Math.round((venta / DOLAR_BASE) * 10000) / 10000;
}
