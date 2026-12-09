// Turns a quote request in JSON (from /api/cotizar, usually filled in by an AI reading an email)
// into the same jobs the calculator screen builds, and prices them with the same functions.
import { PRODUCTS, MAX_MODELS, K_MOD_DEFAULT, DEFAULT_SHEET, PRICE_TIERS, DOUBLE_SIDED_SURCHARGE } from "../data/products.js";
import { quoteRuns, summarizeRuns } from "./quote.js";
import { buildEmailMessage, buildWhatsAppMessage, quoteConditions, formatCurrency, jobName, tierLabel } from "./format.js";

const norm = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

// Other names people use for each product.
const PRODUCT_ALIASES = {
  stickers: ["sticker", "stickers", "etiqueta", "etiquetas", "autoadhesivo", "autoadhesivos", "calco", "calcos", "calcomania", "calcomanias"],
  tags: ["tag", "tags", "postal", "postales", "tarjeta", "tarjetas", "cartulina", "etiqueta colgante", "etiquetas colgantes"],
};

function findProduct(value) {
  const v = norm(value);
  if (!v) return null;
  if (PRODUCTS[v]) return v;
  return Object.keys(PRODUCTS).find((id) => PRODUCT_ALIASES[id]?.includes(v) || norm(PRODUCTS[id].label) === v) ?? null;
}

// By id, then by full name, then by a part of the name that matches only one paper.
function findPaper(product, value) {
  const papers = product.papers;
  if (value == null || value === "") return { paper: papers[0], defaulted: true };
  const v = norm(value);
  const exact = papers.find((p) => norm(p.id) === v || norm(p.name) === v);
  if (exact) return { paper: exact };
  const partial = papers.filter((p) => norm(p.name).includes(v));
  if (partial.length === 1) return { paper: partial[0] };
  return { error: partial.length > 1 ? "ambiguous" : "unknown", options: partial.length > 1 ? partial : papers };
}

const num = (v) => (typeof v === "string" ? parseFloat(v.replace(",", ".")) : Number(v));
const isCircle = (forma) => ["circulo", "circular", "redondo", "redonda", "circle"].includes(norm(forma));

// Catalog the AI needs to fill in a request: products, papers, sizes and limits.
export function catalogo() {
  return {
    productos: Object.entries(PRODUCTS).map(([id, p]) => ({
      id,
      nombre: p.label,
      descripcion: p.description,
      alias: PRODUCT_ALIASES[id] ?? [],
      papeles: p.papers.map((x) => ({ id: x.id, nombre: x.name })),
      medidasSugeridasCm: p.sizePresets.map(([w, h]) => ({ ancho: w, alto: h })),
      medidaMinimaCm: p.minDim ?? null,
      pliegoCm: { ancho: p.sheet.w, alto: p.sheet.h },
      admiteFrenteYDorso: p.doubleSided,
      modelosIncluidos: p.includedModels,
      unidad: p.unitPlural,
    })),
    reglas: {
      maximoModelosPorPresupuesto: MAX_MODELS,
      recargoPorModeloExtra: K_MOD_DEFAULT,
      recargoFrenteYDorso: `+${DOUBLE_SIDED_SURCHARGE * 100}% sobre el precio del pliego`,
      escalasDePrecio: PRICE_TIERS.map((_, i) => tierLabel(i)),
      formas: ["rect", "circulo"],
      medidas: "En centímetros. Para un círculo, ancho es el diámetro y alto se ignora.",
    },
  };
}

// Validates the request and builds the jobs. Returns { groups, avisos } or { errores }.
export function leerPedido(body) {
  const errores = [];
  const avisos = [];
  const trabajos = Array.isArray(body?.trabajos) ? body.trabajos : null;
  if (!trabajos || !trabajos.length) return { errores: ['Falta "trabajos": una lista con al menos un trabajo.'] };

  const totalModelos = trabajos.reduce((s, t) => s + (Array.isArray(t?.modelos) ? t.modelos.length : 0), 0);
  if (totalModelos > MAX_MODELS) errores.push(`El presupuesto tiene ${totalModelos} modelos; el máximo es ${MAX_MODELS}.`);

  const groups = trabajos.map((t, ti) => {
    const tn = `Trabajo ${ti + 1}`;
    const productId = findProduct(t?.producto);
    if (!productId) {
      errores.push(`${tn}: producto "${t?.producto ?? ""}" desconocido. Opciones: ${Object.keys(PRODUCTS).join(", ")}.`);
      return null;
    }
    const product = PRODUCTS[productId];
    const found = findPaper(product, t.papel);
    if (found.error) {
      const ops = found.options.map((p) => `${p.id} (${p.name})`).join(", ");
      errores.push(`${tn}: papel "${t.papel}" ${found.error === "ambiguous" ? "coincide con varios" : "no existe para " + product.label}. Opciones: ${ops}.`);
      return null;
    }
    if (found.defaulted) avisos.push(`${tn}: no se indicó papel; se usó ${found.paper.name}.`);
    const paper = found.paper;
    const doubleSided = !!t.dobleFaz;
    if (doubleSided && !product.doubleSided) {
      errores.push(`${tn}: ${product.label} no se imprime frente y dorso.`);
      return null;
    }
    if (!Array.isArray(t.modelos) || !t.modelos.length) {
      errores.push(`${tn}: falta "modelos", la lista de diseños con su medida y cantidad.`);
      return null;
    }
    const models = t.modelos.map((m, mi) => {
      const mn = `${tn}, modelo ${mi + 1}`;
      const circle = isCircle(m?.forma);
      const rawW = num(m?.ancho);
      const rawH = circle ? rawW : num(m?.alto);
      const qty = Math.round(num(m?.cantidad));
      if (!(rawW > 0)) errores.push(`${mn}: falta el ancho en cm${circle ? " (diámetro)" : ""}.`);
      if (!circle && !(rawH > 0)) errores.push(`${mn}: falta el alto en cm.`);
      if (!(qty > 0)) errores.push(`${mn}: falta la cantidad.`);
      const floor = (v) => (product.minDim ? Math.max(v, product.minDim) : v);
      const floorApplied = !!product.minDim && (rawW < product.minDim || rawH < product.minDim);
      if (floorApplied && rawW > 0 && rawH > 0)
        avisos.push(`${mn}: la medida mínima es ${product.minDim} cm; se cotiza como ${floor(rawW)} x ${floor(rawH)} cm.`);
      const label = String(m?.nombre ?? "").trim();
      return {
        id: ti * 100 + mi + 1,
        name: label || `Modelo ${mi + 1}`,
        pos: mi + 1,
        label,
        groupId: ti + 1,
        productId,
        product,
        paper,
        doubleSided,
        shape: circle ? "circle" : "rect",
        rawW,
        rawH,
        w: floor(rawW),
        h: floor(rawH),
        qty,
        floorApplied,
      };
    });
    return { id: ti + 1, models };
  });

  if (errores.length) return { errores };
  return { groups, avisos };
}

// Prices a request. Returns { status, body } ready to send as JSON.
export function cotizarPedido(body, { coeficiente = 1, margin = DEFAULT_SHEET.margin, kMod = K_MOD_DEFAULT } = {}) {
  const pedido = leerPedido(body);
  if (pedido.errores) return { status: 400, body: { ok: false, errores: pedido.errores } };

  const runs = quoteRuns(pedido.groups, { margin, coeficiente, kMod });
  const failed = runs.find((r) => !r.price);
  if (failed) {
    const { error, model } = failed.layout;
    const m = failed.models[model];
    const why =
      error === "too-big"
        ? `el modelo ${m?.pos} (${m?.rawW} x ${m?.rawH} cm) no entra en el pliego de ${failed.sheet.w} x ${failed.sheet.h} cm`
        : "los modelos no entran en el pliego";
    return { status: 400, body: { ok: false, errores: [`Trabajo ${failed.n}: ${why}.`] } };
  }

  const result = summarizeRuns(runs);
  const mail = buildEmailMessage({ runs, result });
  return {
    status: 200,
    body: {
      ok: true,
      total: result.total,
      totalTexto: formatCurrency(result.total),
      unidades: result.unitsRequested,
      pliegos: result.sheetsNeeded,
      coeficienteDolar: coeficiente,
      trabajos: runs.map((r) => ({
        nombre: jobName(r),
        producto: r.product.label,
        papel: r.paper.name,
        impresion: r.doubleSided ? "Frente y dorso" : "Frente",
        pliegos: r.price.sheetsNeeded,
        modelos: r.models.map((m, i) => ({
          nombre: m.label || `Modelo ${m.pos}`,
          medidaCm: `${m.rawW} x ${m.rawH}`,
          cantidad: m.qty,
          cantidadQueSaleImpresa: r.price.unitsProduced[i],
        })),
        subtotal: r.price.total,
        valorUnitario: Math.round((r.price.total / r.price.unitsRequested) * 100) / 100,
      })),
      condiciones: quoteConditions(result.total).map(([titulo, texto]) => ({ titulo, texto })),
      avisos: pedido.avisos,
      mensajeMail: mail,
      mensajeWhatsApp: buildWhatsAppMessage({ runs, result }),
    },
  };
}
