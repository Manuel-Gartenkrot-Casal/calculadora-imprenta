import { describe, it, expect } from "vitest";
import { pedidoDelFormulario, pedidoCompleto, resolver, asuntoRespuesta, personalizar } from "./logica.mjs";

const MAIL = { text: "Hola, ¿cómo estás? Total $1", html: "<p>Hola, ¿cómo estás? Total $1</p>" };
const api = (respuestas) => async (ruta) => respuestas[ruta];

describe("pedidoDelFormulario", () => {
  it("lee el JSON del formulario aunque venga con entidades HTML y texto alrededor", () => {
    const html = 'Nombre: Ana\npedido_cotizador: {&quot;trabajos&quot;:[{&quot;producto&quot;:&quot;tags&quot;,&quot;modelos&quot;:[{&quot;ancho&quot;:5,&quot;alto&quot;:9,&quot;cantidad&quot;:100}]}]}\nGracias';
    expect(pedidoDelFormulario(html).pedido.trabajos[0].producto).toBe("tags");
    const directo = pedidoDelFormulario('pedido: {"trabajos":[{"producto":"stickers","modelos":[{"ancho":5,"alto":5,"cantidad":500}]}],"cliente":"Ana Pérez"} fin');
    expect(directo.nombreCliente).toBe("Ana");
    expect(directo.pedido.trabajos[0].producto).toBe("stickers");
  });
  it("devuelve null si no hay pedido o el JSON está roto", () => {
    expect(pedidoDelFormulario("Hola, quiero stickers")).toBeNull();
    expect(pedidoDelFormulario('{"trabajos": [ { roto }')).toBeNull();
  });
  it("no se confunde con llaves dentro de textos", () => {
    const l = pedidoDelFormulario('{"trabajos":[{"producto":"tags","modelos":[{"ancho":5,"alto":9,"cantidad":100,"nombre":"a}b"}]}]}');
    expect(l.pedido.trabajos[0].modelos[0].nombre).toBe("a}b");
  });
});

describe("pedidoCompleto", () => {
  it("pide medida y cantidad en cada modelo; el círculo no necesita alto", () => {
    expect(pedidoCompleto({ trabajos: [{ modelos: [{ ancho: "5,5", alto: 5, cantidad: 100 }] }] })).toBe(true);
    expect(pedidoCompleto({ trabajos: [{ modelos: [{ forma: "circulo", ancho: 7, cantidad: 100 }] }] })).toBe(true);
    expect(pedidoCompleto({ trabajos: [{ modelos: [{ ancho: 5, alto: null, cantidad: 100 }] }] })).toBe(false);
    expect(pedidoCompleto({ trabajos: [{ modelos: [] }] })).toBe(false);
  });
});

describe("resolver", () => {
  const completo = { esPedidoDePresupuesto: true, nombreCliente: "Ana", preguntas: [], pedido: { trabajos: [{ producto: "stickers", modelos: [{ ancho: 5, alto: 5, cantidad: 500 }] }] } };
  const incompleto = { ...completo, preguntas: ["¿Qué medida?"], pedido: { trabajos: [{ producto: "stickers", modelos: [{ ancho: null, alto: null, cantidad: null }] }] } };

  it("ignora lo que no es pedido", async () => {
    expect((await resolver({ esPedidoDePresupuesto: false }, api({}))).categoria).toBe("ignorar");
  });
  it("pedido completo → borrador con el nombre en el saludo", async () => {
    const r = await resolver(completo, api({ cotizar: { ok: true, mensajeMail: MAIL } }));
    expect(r.categoria).toBe("borrador");
    expect(r.mail.text).toContain("Hola Ana, ¿cómo estás?");
  });
  it("pedido completo que la API rechaza → revisar, sin borrador", async () => {
    const r = await resolver(completo, api({ cotizar: { ok: false, errores: ["no entra"] } }));
    expect(r).toEqual({ categoria: "revisar", motivo: "no-cotiza" });
  });
  it("falta medida → orientativo", async () => {
    expect((await resolver(incompleto, api({ orientativo: { ok: true, mensajeMail: MAIL } }))).categoria).toBe("orientativo");
  });
  it("orientativo que falla pero hay preguntas → faltan-datos", async () => {
    const r = await resolver(incompleto, api({ orientativo: { ok: false } }));
    expect(r.categoria).toBe("faltan-datos");
    expect(r.mail.html).toContain("<li>¿Qué medida?</li>");
  });
  it("producto fuera del catálogo y sin preguntas → revisar", async () => {
    const r = await resolver({ esPedidoDePresupuesto: true, preguntas: [], pedido: { trabajos: [{ producto: null }] } }, api({}));
    expect(r.categoria).toBe("revisar");
  });
  it("sin producto pero con preguntas → faltan-datos", async () => {
    const r = await resolver({ esPedidoDePresupuesto: true, preguntas: ["¿Qué producto?"], pedido: null }, api({}));
    expect(r.categoria).toBe("faltan-datos");
  });
});

describe("detalles del borrador", () => {
  it("agrega Re: una sola vez", () => {
    expect(asuntoRespuesta("Presupuesto")).toBe("Re: Presupuesto");
    expect(asuntoRespuesta("RE: Presupuesto")).toBe("RE: Presupuesto");
    expect(asuntoRespuesta("")).toBe("Re:");
  });
  it("el nombre no puede meter HTML", () => {
    expect(personalizar(MAIL, '<b>Ana</b>"').html).toContain("Hola bAna/b, ¿cómo estás?");
  });
});
