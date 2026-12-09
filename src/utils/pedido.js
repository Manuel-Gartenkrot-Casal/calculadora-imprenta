// Turns a quote request in JSON (from /api/cotizar, usually filled in by an AI reading an email)
// into the same jobs the calculator screen builds, and prices them with the same functions.
import { PRODUCTS, MAX_MODELS, K_MOD_DEFAULT, DEFAULT_SHEET, PRICE_TIERS, DOUBLE_SIDED_SURCHARGE, QTY_PRESETS } from "../data/products.js";
import { quoteRuns, summarizeRuns } from "./quote.js";
import { buildEmailMessage, buildWhatsAppMessage, quoteConditions, formatCurrency, jobName, tierLabel, ABOUT, VALIDITY } from "./format.js";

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
      cantidadesSugeridas: QTY_PRESETS,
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

// ── Presupuesto orientativo ──
// When the client doesn't know the size or the quantity yet, quote a small table with typical sizes
// and quantities so they get an idea of prices, plus the questions needed to close the order.

const OPCIONES_MEDIDA = 3;

const tieneMedida = (m) => num(m?.ancho) > 0 && (isCircle(m?.forma) || num(m?.alto) > 0);
const tieneCantidad = (m) => Math.round(num(m?.cantidad)) > 0;

// Typical sizes of a product, skipping rotated duplicates (9 x 5 is the same sheet use as 5 x 9).
function medidasTipicas(product) {
  const out = [];
  for (const [w, h] of product.sizePresets) {
    if (out.some(([a, b]) => (a === w && b === h) || (a === h && b === w))) continue;
    out.push([w, h]);
    if (out.length === OPCIONES_MEDIDA) break;
  }
  return out;
}

const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const medidaTexto = (m) => `${String(m.ancho).replace(".", ",")} x ${String(isCircle(m.forma) ? m.ancho : m.alto).replace(".", ",")} cm`;

// Is every design of every job complete (product, size and quantity)? Then a normal quote applies.
export function pedidoCompleto(body) {
  const trabajos = Array.isArray(body?.trabajos) ? body.trabajos : [];
  return (
    trabajos.length > 0 &&
    trabajos.every((t) => Array.isArray(t?.modelos) && t.modelos.length > 0 && t.modelos.every((m) => tieneMedida(m) && tieneCantidad(m)))
  );
}

// body: same shape as cotizarPedido, but sizes, quantities, paper and designs may be missing.
// body.preguntas (optional): questions to the client; without them, generic ones from what is missing.
export function cotizarOrientativo(body, opts = {}) {
  const trabajos = Array.isArray(body?.trabajos) ? body.trabajos : [];
  if (!trabajos.length) return { status: 400, body: { ok: false, errores: ['Falta "trabajos" con al menos el producto.'] } };

  const errores = [];
  const preguntasAuto = [];
  const tablas = [];

  trabajos.forEach((t, ti) => {
    const tn = `Trabajo ${ti + 1}`;
    const productId = findProduct(t?.producto);
    if (!productId) {
      errores.push(`${tn}: producto "${t?.producto ?? ""}" desconocido. Opciones: ${Object.keys(PRODUCTS).join(", ")}.`);
      return;
    }
    const product = PRODUCTS[productId];
    const found = findPaper(product, t.papel);
    const paper = found.paper ?? product.papers[0];
    const doubleSided = !!t.dobleFaz && product.doubleSided;
    const modelos = Array.isArray(t.modelos) && t.modelos.length ? t.modelos : [{}];

    const faltaMedida = !modelos.every(tieneMedida);
    const faltaCantidad = !modelos.every(tieneCantidad);
    const medidas = faltaMedida ? medidasTipicas(product) : [null];
    const cantidades = faltaCantidad ? QTY_PRESETS : [null];

    const filas = medidas.map((medida) => ({
      // A design that already has its size keeps it; the others take this row's typical size.
      medida: [...new Set(modelos.map((m) => (tieneMedida(m) ? medidaTexto(m) : `${medida[0]} x ${medida[1]} cm`)))].join(" / "),
      precios: cantidades.map((cantidad) => {
        const lleno = modelos.map((m) => ({
          ...m,
          ...(medida && !tieneMedida(m) ? { ancho: medida[0], alto: medida[1], forma: "rect" } : {}),
          ...(cantidad && !tieneCantidad(m) ? { cantidad } : {}),
        }));
        const r = cotizarPedido({ trabajos: [{ producto: productId, papel: paper.id, dobleFaz: doubleSided, modelos: lleno }] }, opts);
        const unidades = lleno.reduce((s, m) => s + Math.round(num(m.cantidad)), 0);
        return {
          cantidadPorDiseno: cantidad ?? null,
          unidades,
          total: r.body.ok ? r.body.total : null,
          valorUnitario: r.body.ok ? Math.round((r.body.total / unidades) * 100) / 100 : null,
        };
      }),
    }));

    const n = modelos.length;
    if (faltaMedida) preguntasAuto.push(`¿Qué medida tendría${n > 1 ? " cada diseño" : ""}? (${tn.toLowerCase()}, ${product.label.toLowerCase()})`);
    if (faltaCantidad) preguntasAuto.push(`¿Qué cantidad necesitás${n > 1 ? " de cada diseño" : ""}?`);
    if (found.defaulted || found.error) preguntasAuto.push(`¿En qué papel lo querés? Opciones: ${product.papers.map((p) => p.name).join(", ")}.`);

    tablas.push({
      nombre: tn,
      producto: product.label,
      unidad: product.unitSingular,
      papel: paper.name,
      papelElegidoPorElCliente: !found.defaulted && !found.error,
      impresion: doubleSided ? "Frente y dorso" : "Frente",
      disenos: n,
      faltaMedida,
      faltaCantidad,
      // Some designs have a quantity and others don't: label the columns with the total units.
      cantidadMixta: faltaCantidad && modelos.some(tieneCantidad),
      filas,
    });
  });

  if (errores.length) return { status: 400, body: { ok: false, errores } };

  const preguntas = Array.isArray(body.preguntas) && body.preguntas.length ? body.preguntas.map(String) : preguntasAuto;
  return {
    status: 200,
    body: {
      ok: true,
      orientativo: true,
      tablas,
      preguntas,
      mensajeMail: mailOrientativo(tablas, preguntas),
    },
  };
}

function mailOrientativo(tablas, preguntas) {
  const intro =
    "Hola, ¿cómo estás? Gracias por escribirnos. Para que tengas una idea, te paso precios de referencia con medidas y cantidades habituales. Cuando definas los detalles te paso el presupuesto exacto.";
  const multi = tablas.length > 1;
  const cant = (p, t) => (p.cantidadPorDiseno && !t.cantidadMixta ? `${p.cantidadPorDiseno.toLocaleString("es-AR")} u.${t.disenos > 1 ? " c/diseño" : ""}` : `${p.unidades.toLocaleString("es-AR")} u.${t.disenos > 1 ? " en total" : ""}`);
  const precio = (p, t) => (p.total == null ? "no entra en el pliego" : `${formatCurrency(p.total)} (${formatCurrency(Math.round(p.valorUnitario))} c/${t.unidad})`);
  const titulo = (t) =>
    `${multi ? `${t.nombre}: ` : ""}${t.producto}, ${t.papel}${t.impresion === "Frente y dorso" ? ", frente y dorso" : ""}${t.disenos > 1 ? `, ${t.disenos} diseños` : ""}`;
  const notaPapel = tablas.some((t) => !t.papelElegidoPorElCliente) ? "Los precios con otros papeles varían; te los paso cuando elijas." : "";
  // Billing and shipping only: the payment terms depend on the final total.
  const condiciones = quoteConditions(0).filter(([k]) => k === "Factura" || k === "Envíos");

  const text = [
    intro,
    "",
    ABOUT,
    "",
    "PRECIOS DE REFERENCIA",
    ...tablas.flatMap((t) => [
      titulo(t),
      ...t.filas.flatMap((f) => [`- ${f.medida}:`, ...f.precios.map((p) => `   ${cant(p, t)}: ${precio(p, t)}`)]),
      "",
    ]),
    ...(notaPapel ? [notaPapel, ""] : []),
    ...(preguntas.length ? ["PARA PASARTE EL PRESUPUESTO EXACTO", ...preguntas.map((q) => `- ${q}`), ""] : []),
    ...condiciones.map(([k, v]) => `${k}: ${v}`),
    "",
    `Valores orientativos. ${VALIDITY}`,
    "",
    "Quedo a disposición por cualquier consulta.",
    "Saludos.",
  ].join("\n");

  const th = 'style="text-align:left;padding:6px 10px;border-bottom:1px solid #ccc"';
  const td = 'style="padding:6px 10px;border-bottom:1px solid #eee"';
  const tabla = (t) => {
    const cols = t.filas[0].precios;
    return `<p style="margin:12px 0 4px"><b>${esc(titulo(t))}</b></p>
<table style="border-collapse:collapse;font-size:14px"><tr><th ${th}>Medida</th>${cols.map((p) => `<th ${th}>${esc(cant(p, t))}</th>`).join("")}</tr>
${t.filas.map((f) => `<tr><td ${td}>${esc(f.medida)}</td>${f.precios.map((p) => `<td ${td}>${p.total == null ? "—" : `<b>${esc(formatCurrency(p.total))}</b><br><span style="color:#666">${esc(formatCurrency(Math.round(p.valorUnitario)))} c/${esc(t.unidad)}</span>`}</td>`).join("")}</tr>`).join("\n")}
</table>`;
  };
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1d1b18">
<p>${esc(intro)}</p>
<p><i>${esc(ABOUT)}</i></p>
<p style="margin:18px 0 6px"><b>PRECIOS DE REFERENCIA</b></p>
${tablas.map(tabla).join("\n")}
${notaPapel ? `<p>${esc(notaPapel)}</p>` : ""}
${preguntas.length ? `<p style="margin:18px 0 6px"><b>PARA PASARTE EL PRESUPUESTO EXACTO</b></p><ul style="margin:0">${preguntas.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
<ul style="margin:16px 0 0">${condiciones.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join("")}</ul>
<p style="margin-top:16px">Valores orientativos. ${esc(VALIDITY)}</p>
<p>Quedo a disposición por cualquier consulta.<br>Saludos.</p>
</div>`;
  return { text, html };
}
