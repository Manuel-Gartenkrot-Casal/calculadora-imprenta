/**
 * Responde pedidos de presupuesto que llegan a info@ (casilla IMAP de toWebs), usando Gemini y la API de la calculadora.
 * Lo corre GitHub Actions cada 10 minutos (.github/workflows/presupuestos-imap.yml).
 *
 * Por cada mail nuevo de la Bandeja de entrada:
 *  - Lo lee (formulario del sitio → JSON directo; otro mail → Gemini) y cotiza con la API.
 *  - Guarda un BORRADOR de respuesta en la carpeta Borradores de la casilla. Nunca envía nada.
 *  - Lo marca con la palabra clave IMAP $CotizadorProcesado (invisible: no lo mueve ni lo marca como leído).
 *  - Si hay que mirarlo a mano, copia el mail a la carpeta Cotizador-Revisar.
 *
 * Sin duplicados: el borrador lleva un Message-ID derivado del mail original y, antes de guardarlo,
 * se busca en Borradores (y en Cotizador-Revisar antes de copiar). Si una vuelta se corta a mitad, la siguiente no repite.
 *
 * El repo es público y el registro de Actions también: acá NUNCA se registra nada del cliente
 * (ni remitente, ni asunto, ni contenido). Solo conteos y códigos de error propios.
 *
 * Variables de entorno: IMAP_HOST, IMAP_USER, IMAP_PASSWORD, GEMINI_API_KEY, COTIZADOR_URL, COTIZADOR_API_KEY.
 * Opcionales: IMAP_PORT (993), GEMINI_MODEL, DIAS (2), SOLO_PROBAR=1 (no guarda borradores ni marca nada).
 */
import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { pedidoDelFormulario, resolver, asuntoRespuesta, instruccionesGemini, MAX_CARACTERES_MAIL } from "./logica.mjs";

const PROCESADO = "$CotizadorProcesado";
const FALLOS = ["$CotizadorFallo1", "$CotizadorFallo2"]; // al tercer fallo va a Cotizador-Revisar
const CARPETA_REVISAR = "Cotizador-Revisar";
const MAX_MAILS_POR_VUELTA = 10;
const TIMEOUT_MS = 60_000;
// Si un pedido trabado está a menos de esto de salir de la ventana DIAS, la vuelta falla para que GitHub avise.
// (Se mide contra la ventana y no contra la edad del mail: si no, un mail de ayer haría fallar cada vuelta apenas se activa.)
const MARGEN_ALERTA_MS = 12 * 3600_000;

// Errores con mensaje propio (nunca datos del cliente): son los únicos cuyo texto se imprime.
class ErrorPropio extends Error {}
// Configuración (clave mal, URL mal, casilla rara): corta la vuelta sin contar fallos en los mails.
class ErrorFatal extends ErrorPropio {}
// Caída pasajera de un servicio (503, 429, timeout): se reintenta en la próxima vuelta sin contar fallo.
class ErrorPasajero extends ErrorPropio {}

// Lo que se puede imprimir de un error: el texto si es propio; si no, solo el código o el tipo.
const textoSeguro = (err) => (err instanceof ErrorPropio ? err.message : err?.authenticationFailed ? "IMAP: usuario o contraseña incorrectos" : err?.code || err?.name || "error");

function config() {
  const e = process.env;
  const faltan = ["IMAP_HOST", "IMAP_USER", "IMAP_PASSWORD", "GEMINI_API_KEY", "COTIZADOR_URL", "COTIZADOR_API_KEY"].filter((k) => !e[k]);
  if (faltan.length) throw new ErrorFatal("Faltan variables: " + faltan.join(", "));
  return {
    host: e.IMAP_HOST,
    port: Number(e.IMAP_PORT || 993),
    user: e.IMAP_USER,
    pass: e.IMAP_PASSWORD,
    geminiKey: e.GEMINI_API_KEY,
    geminiModel: e.GEMINI_MODEL || "gemini-flash-latest",
    url: e.COTIZADOR_URL.replace(/\/+$/, ""),
    apiKey: e.COTIZADOR_API_KEY,
    dias: Number(e.DIAS || 2),
    soloProbar: e.SOLO_PROBAR === "1" || e.SOLO_PROBAR === "true",
  };
}

async function pedir(url, opciones) {
  try {
    return await fetch(url, { ...opciones, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new ErrorPasajero(`sin respuesta de ${new URL(url).host} (${err.name})`);
  }
}

async function llamarApi(c, ruta, cuerpo) {
  const res = await pedir(`${c.url}/api/${ruta}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": c.apiKey },
    body: JSON.stringify(cuerpo),
  });
  if (res.status === 401) throw new ErrorFatal("La API respondió 401: COTIZADOR_API_KEY no coincide con la de Vercel.");
  if (res.status === 404) throw new ErrorFatal("La API respondió 404: revisá COTIZADOR_URL.");
  if ([429, 502, 503, 504].includes(res.status)) throw new ErrorPasajero(`api-${res.status}`);
  if (res.status >= 500) throw new ErrorPropio(`api-${res.status}`); // puede ser un pedido raro: cuenta como fallo del mail
  try {
    return await res.json(); // 200 o 400 con { ok, errores }
  } catch {
    throw new ErrorPropio(`api-${res.status}-no-json`);
  }
}

async function leerConGemini(c, catalogo, de, asunto, cuerpo) {
  const mail = `De: ${de}\nAsunto: ${asunto}\n\n${cuerpo.slice(0, MAX_CARACTERES_MAIL)}`;
  const res = await pedir(`https://generativelanguage.googleapis.com/v1beta/models/${c.geminiModel}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": c.geminiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instruccionesGemini(catalogo) }] },
      contents: [{ role: "user", parts: [{ text: mail }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 },
    }),
  });
  if (res.status !== 200) {
    const err = await res.text().catch(() => "");
    // Solo el código de estado de Google (UNAVAILABLE, RESOURCE_EXHAUSTED…): es un valor fijo, nunca trae datos del mail.
    const estado = (err.match(/"status"\s*:\s*"([A-Z_]{3,40})"/) || [])[1] || "";
    const cod = `gemini-${res.status}${estado ? ` ${estado}` : ""} (modelo ${c.geminiModel})`;
    // Clave o modelo mal: es configuración. Un 400 por otra causa puede venir del mail: cuenta como fallo de ese mail.
    if (res.status === 401 || res.status === 403 || res.status === 404 || /API_KEY_INVALID|API key not valid/i.test(err))
      throw new ErrorFatal(`${cod}: revisá GEMINI_API_KEY o GEMINI_MODEL.`);
    if (res.status === 429 || res.status >= 500) throw new ErrorPasajero(cod);
    throw new ErrorPropio(cod);
  }
  let lectura;
  try {
    lectura = JSON.parse((await res.json()).candidates?.[0]?.content?.parts?.[0]?.text);
  } catch {
    throw new ErrorPropio("gemini-json-invalido"); // sin el texto: puede traer datos del cliente
  }
  if (!lectura || typeof lectura.esPedidoDePresupuesto !== "boolean") throw new ErrorPropio("gemini-formato-inesperado");
  return lectura;
}

// Message-ID fijo para el borrador de cada mail: si ya existe en Borradores, no se guarda de nuevo.
const idBorrador = (parsed, uid, dominio) =>
  `<cotizador-${createHash("sha256").update(parsed.messageId || `uid-${uid}-${parsed.date?.toISOString()}`).digest("hex").slice(0, 32)}@${dominio}>`;

// Arma el borrador como respuesta al mail (mismo hilo en el programa de correo).
function armarBorrador(c, parsed, mail, messageId) {
  const yo = c.user.toLowerCase();
  const candidatos = [parsed.replyTo?.value?.[0], parsed.from?.value?.[0]];
  const destino = candidatos.find((d) => d?.address && d.address.toLowerCase() !== yo && /.+@.+\..+/.test(d.address));
  if (!destino) throw new ErrorPropio("sin-destinatario");
  const refs = [].concat(parsed.references || [], parsed.messageId || []);
  return new MailComposer({
    from: c.user,
    to: destino.name ? { name: destino.name, address: destino.address } : destino.address,
    subject: asuntoRespuesta(parsed.subject),
    messageId,
    inReplyTo: parsed.messageId,
    references: refs.length ? refs : undefined,
    text: mail.text,
    html: mail.html,
  }).compile().build();
}

async function carpetas(client) {
  const lista = await client.list();
  const borradores = lista.find((m) => m.specialUse === "\\Drafts") ||
    lista.find((m) => /^(INBOX[./])?(Drafts|Borradores)$/i.test(m.path));
  if (!borradores) throw new ErrorFatal("No encontré la carpeta de Borradores en la casilla.");
  // cPanel usa "INBOX." como prefijo de carpetas: se copia del de Borradores.
  const prefijo = borradores.path.slice(0, borradores.path.length - borradores.name.length);
  const revisar = prefijo + CARPETA_REVISAR;
  return { borradores: borradores.path, revisar, existeRevisar: lista.some((m) => m.path === revisar) };
}

// ¿Ya hay en la carpeta un mensaje con este Message-ID? Usa una segunda conexión para no soltar la Bandeja de entrada.
async function yaEsta(aux, carpeta, messageId) {
  if (!messageId) return false;
  const lock = await aux.getMailboxLock(carpeta);
  try {
    const encontrados = await aux.search({ header: { "message-id": messageId } }, { uid: true });
    return Array.isArray(encontrados) && encontrados.length > 0;
  } finally {
    lock.release();
  }
}

function nuevoCliente(c, errores) {
  const client = new ImapFlow({ host: c.host, port: c.port, secure: true, auth: { user: c.user, pass: c.pass }, logger: false });
  // Sin este listener, un corte de conexión tira una excepción no capturada con el volcado del error.
  client.on("error", (err) => errores.push(err));
  return client;
}

async function main() {
  const c = config();
  const dominio = c.user.split("@")[1] || "localhost";
  const erroresSocket = [];
  const client = nuevoCliente(c, erroresSocket);
  const aux = nuevoCliente(c, erroresSocket);
  const cuenta = { revisados: 0, ignorar: 0, borrador: 0, orientativo: 0, "faltan-datos": 0, revisar: 0, reintentar: 0 };
  let catalogo = null;
  let atrasado = false;

  await client.connect();
  await aux.connect();
  try {
    const dirs = await carpetas(client);
    const lock = await client.getMailboxLock("INBOX");
    try {
      const pf = client.mailbox.permanentFlags;
      if (pf && !pf.has("\\*")) throw new ErrorFatal("La casilla no permite palabras clave IMAP propias.");

      const desde = new Date(Date.now() - c.dias * 864e5);
      const uids = (await client.search({ since: desde, unKeyword: PROCESADO }, { uid: true })) || [];
      const yo = c.user.toLowerCase();

      for (const uid of uids.slice(-MAX_MAILS_POR_VUELTA)) {
        if (erroresSocket.length) throw new ErrorFatal("Se cortó la conexión IMAP.");
        const msg = await client.fetchOne(uid, { source: true, flags: true, internalDate: true }, { uid: true });
        if (!msg) continue;
        cuenta.revisados++;
        let parsed = null;

        // Si el servidor ignorara la marca, el mail se procesaría en cada vuelta: se comprueba y, si no quedó, se corta todo.
        const marcar = async (flags) => {
          if (c.soloProbar) return;
          await client.messageFlagsAdd(uid, flags, { uid: true });
          const ahora = await client.fetchOne(uid, { flags: true }, { uid: true });
          if (!flags.every((f) => ahora?.flags?.has(f))) throw new ErrorFatal("El servidor no guardó la marca IMAP; se corta para no repetir borradores.");
        };
        const aRevisar = async () => {
          if (c.soloProbar) return;
          if (!dirs.existeRevisar) {
            await client.mailboxCreate(dirs.revisar);
            await client.mailboxSubscribe(dirs.revisar);
            dirs.existeRevisar = true;
          }
          if (!(await yaEsta(aux, dirs.revisar, parsed?.messageId))) await client.messageCopy(uid, dirs.revisar, { uid: true });
        };

        try {
          parsed = await simpleParser(msg.source);
          const de = parsed.from?.value?.[0]?.address?.toLowerCase() || "";
          if (de === yo) { cuenta.ignorar++; await marcar([PROCESADO]); continue; }

          const cuerpo = parsed.text || String(parsed.html || "").replace(/<[^>]+>/g, " ");
          let lectura = pedidoDelFormulario(cuerpo);
          if (!lectura) {
            if (catalogo === null) {
              const res = await pedir(`${c.url}/api/productos`, {});
              if (res.status === 404) throw new ErrorFatal("/api/productos respondió 404: revisá COTIZADOR_URL.");
              if (!res.ok) throw new ErrorPasajero(`api-productos-${res.status}`);
              catalogo = await res.text();
            }
            lectura = await leerConGemini(c, catalogo, parsed.from?.text || "", parsed.subject || "", cuerpo);
          }
          const r = await resolver(lectura, (ruta, body) => llamarApi(c, ruta, body));
          cuenta[r.categoria]++;
          console.log(`mail ${cuenta.revisados}: ${r.categoria}${r.motivo ? ` (${r.motivo})` : ""}`);

          if (r.mail && !c.soloProbar) {
            const id = idBorrador(parsed, uid, dominio);
            if (!(await yaEsta(aux, dirs.borradores, id))) await aux.append(dirs.borradores, armarBorrador(c, parsed, r.mail, id), ["\\Draft", "\\Seen"]);
          }
          if (r.categoria === "revisar") await aRevisar();
          await marcar([PROCESADO]);
        } catch (err) {
          if (err instanceof ErrorFatal || erroresSocket.length) throw err;
          if (err instanceof ErrorPasajero) {
            // El servicio está caído: no tiene sentido seguir esperando con los demás mails de esta vuelta.
            cuenta.reintentar++;
            console.log(`mail ${cuenta.revisados}: ${textoSeguro(err)} (se reintenta en la próxima vuelta)`);
            const fecha = msg.internalDate || parsed?.date;
            if (fecha && Date.now() - new Date(fecha).getTime() > c.dias * 864e5 - MARGEN_ALERTA_MS) atrasado = true;
            break;
          }
          // Falla de este mail: hasta 3 intentos y después a Cotizador-Revisar.
          const n = FALLOS.filter((f) => msg.flags?.has(f)).length;
          console.log(`mail ${cuenta.revisados}: error ${textoSeguro(err)} (fallo ${n + 1} de 3)`);
          if (n < FALLOS.length) { cuenta.reintentar++; await marcar([FALLOS[n]]); }
          else { cuenta.revisar++; await aRevisar(); await marcar([PROCESADO]); }
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
    await aux.logout().catch(() => {});
  }
  console.log(`${c.soloProbar ? "[solo probar] " : ""}Resumen: ${JSON.stringify(cuenta)}`);
  // Termina en error (GitHub avisa por mail) si un pedido lleva horas sin poder procesarse: pasados DIAS se dejaría de mirar.
  if (atrasado) throw new ErrorFatal(`Hay un pedido que no se pudo procesar porque un servicio no responde, y en menos de 12 horas sale de los ${c.dias} días que mira el script.`);
}

main().catch((err) => {
  console.error(`Error: ${textoSeguro(err)}`);
  process.exit(1);
});
