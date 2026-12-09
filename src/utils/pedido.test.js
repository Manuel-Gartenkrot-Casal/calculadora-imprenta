import { describe, it, expect } from "vitest";
import { cotizarPedido, leerPedido, catalogo } from "./pedido.js";
import { computePrice } from "./pricing.js";
import { impose } from "./layout.js";
import { PRODUCTS, K_MOD_DEFAULT, DEFAULT_SHEET } from "../data/products.js";

const stickers = (modelos, extra = {}) => ({ trabajos: [{ producto: "stickers", papel: "blanco", modelos, ...extra }] });

describe("cotizarPedido", () => {
  it("da el mismo total que la calculadora para un trabajo simple", () => {
    const product = PRODUCTS.stickers;
    const paper = product.papers[0];
    const models = [{ w: 5, h: 5, qty: 500 }];
    const layout = impose(models, { ...product.sheet, margin: DEFAULT_SHEET.margin });
    const esperado = computePrice({ layout, models, paper, setupFee: product.setupFee, coeficiente: 1.2, kMod: K_MOD_DEFAULT, includedModels: product.includedModels });
    const { status, body } = cotizarPedido(stickers([{ ancho: 5, alto: 5, cantidad: 500 }]), { coeficiente: 1.2 });
    expect(status).toBe(200);
    expect(body.total).toBe(esperado.total);
    expect(body.pliegos).toBe(esperado.sheetsNeeded);
    expect(body.mensajeMail.text).toContain("TOTAL:");
  });

  it("suma los trabajos y cobra cada uno por separado", () => {
    const uno = cotizarPedido(stickers([{ ancho: 5, alto: 5, cantidad: 500 }])).body.total;
    const dos = cotizarPedido({ trabajos: [stickers([{ ancho: 5, alto: 5, cantidad: 500 }]).trabajos[0], stickers([{ ancho: 5, alto: 5, cantidad: 500 }]).trabajos[0]] });
    expect(dos.body.total).toBe(uno * 2);
    expect(dos.body.trabajos).toHaveLength(2);
  });

  it("acepta nombres alternativos de producto y papel, comas decimales y círculos", () => {
    const { status, body } = cotizarPedido({
      trabajos: [{ producto: "Etiquetas", papel: "kraft resistente", modelos: [{ forma: "círculo", ancho: "4,5", cantidad: "300" }] }],
    });
    expect(status).toBe(200);
    expect(body.trabajos[0].papel).toBe("Autoadhesivo Kraft resistente");
    expect(body.trabajos[0].modelos[0].medidaCm).toBe("4.5 x 4.5");
  });

  it("frente y dorso cuesta más que solo frente", () => {
    const pedido = (dobleFaz) => ({ trabajos: [{ producto: "tarjetas", dobleFaz, modelos: [{ ancho: 9, alto: 5, cantidad: 1000 }] }] });
    expect(cotizarPedido(pedido(true)).body.total).toBeGreaterThan(cotizarPedido(pedido(false)).body.total);
  });

  it("avisa cuando aplica la medida mínima o el papel por defecto", () => {
    const { body } = cotizarPedido({ trabajos: [{ producto: "stickers", modelos: [{ ancho: 2, alto: 2, cantidad: 100 }] }] });
    expect(body.avisos.join(" ")).toMatch(/medida mínima/);
    expect(body.avisos.join(" ")).toMatch(/no se indicó papel/);
  });

  it("devuelve errores claros cuando faltan datos o no se puede imprimir", () => {
    expect(cotizarPedido({}).status).toBe(400);
    expect(leerPedido(stickers([{ ancho: 5, alto: 5 }])).errores[0]).toMatch(/falta la cantidad/);
    expect(leerPedido({ trabajos: [{ producto: "lonas", modelos: [] }] }).errores[0]).toMatch(/producto "lonas" desconocido/);
    expect(leerPedido(stickers([{ ancho: 5, alto: 5, cantidad: 1 }], { papel: "autoadhesivo" })).errores[0]).toMatch(/coincide con varios/);
    expect(leerPedido(stickers([{ ancho: 5, alto: 5, cantidad: 1 }], { dobleFaz: true })).errores[0]).toMatch(/frente y dorso/);
    const grande = cotizarPedido(stickers([{ ancho: 50, alto: 50, cantidad: 10 }]));
    expect(grande.status).toBe(400);
    expect(grande.body.errores[0]).toMatch(/no entra en el pliego/);
  });
});

describe("catalogo", () => {
  it("lista todos los productos con sus papeles", () => {
    const c = catalogo();
    expect(c.productos.map((p) => p.id)).toEqual(Object.keys(PRODUCTS));
    expect(c.productos[0].papeles.length).toBeGreaterThan(0);
  });
});
