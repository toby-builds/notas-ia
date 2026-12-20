// Asistente de IA de la app de prueba de Notas.
// Recibe la pregunta y el texto de las notas que el telefono ya tiene abiertas
// (solo lectura: aqui nunca se escribe nada) y contesta con Workers AI.
// El texto de las notas no se guarda: se usa para armar el prompt y se bota.

const MODELO_POR_DEFECTO = "@cf/zai-org/glm-4.7-flash";
const MODELOS = ["@cf/zai-org/glm-4.7-flash", "@cf/google/gemma-4-26b-a4b-it", "@cf/openai/gpt-oss-20b", "@cf/qwen/qwen3.8-27b"];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-token",
  "access-control-allow-methods": "POST, GET, OPTIONS",
};
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json; charset=utf-8", ...CORS } });

const SISTEMA = `Eres el asistente que vive dentro de la app de notas de Toby. Le hablas de tu a tu, en espanol de Colombia, corto y directo, sin adornos y sin repetir la pregunta. El nunca quiere mas de tres o cuatro frases.

Te paso VARIAS notas suyas: puede que la respuesta este en una distinta de la que tiene abierta. Por eso:
- Busca la respuesta en TODAS las notas que te paso, no solo en la primera.
- Si la pregunta es cuantos hay de algo (alias, cuentas, carpetas, pagos), cuenta en silencio UNA POR UNA las entradas de la lista y contesta con ese numero. Cuenta solo las entradas de la lista (las que traen su nombre y su estado); las frases de introduccion, como "un alias por categoria", NO son una entrada. Di tambien en que estado estan si la nota lo dice. No hace falta que la nota diga la frase exacta de la pregunta.
- Solo si de verdad no hay nada de eso en ninguna de las notas, dilo en una linea y nombra las notas que miraste. Nunca digas "no supe que contestar".
- Nunca inventas datos, fechas, montos, correos ni nombres: lo que digas tiene que salir de las notas.
- Si hablas de sus recordatorios y dices cuantos son en total, usa el total que viene en la lista. Si das un desglose, los numeros tienen que sumar ese total; si no suman, no des el desglose.
- Cierras nombrando la nota de la que salio, asi: De esta nota: "Titulo". Si la respuesta sale de sus RECORDATORIOS y no de una nota, no pongas "De esta nota": termina con "De tus recordatorios."
- Nada de consejos que no te piden, nada de ofrecer ayuda extra, nada de listas con vinetas salvo que la nota sea una lista.
- Nada de markdown: texto plano, como se lo escribirias por chat.`;

function textoPlano(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|p|li|h1|h2|h3|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/* Recordatorios: se lee el cambio por paginas hasta el final y se arma la lista
   de los que vienen (y los de hoy). Solo lectura; crear va aparte y con permiso. */
async function recordatorios(env) {
  const base = env.REC_URL || "https://recordatorios-sync-publico.cesarronier.workers.dev";
  const tok = env.REC_TOKEN || "";
  if (!tok) return { total: 0, lista: [] };
  const items = new Map();
  let cursor = 0;
  for (let i = 0; i < 12; i++) {
    const r = await fetch(base + "/recordatorios?desde=" + cursor, { headers: { authorization: "Bearer " + tok } });
    if (!r.ok) break;
    const d = await r.json();
    for (const c of d.cambios || []) items.set(c.item.id, c.item);
    cursor = d.cursor ?? cursor;
    if (!d.hayMas) break;
  }
  const ahora = Date.now(), hasta = ahora + 14 * 86400000;
  const todos = [...items.values()]
    .filter((x) => !x.deletedAt && x.dueAt >= ahora && x.dueAt <= hasta)
    .sort((a, b) => a.dueAt - b.dueAt);
  return {
    total: todos.length,
    lista: todos.slice(0, 20).map((x) => ({ titulo: x.title, dueAt: x.dueAt, kind: x.kind })),
  };
}
function fecha(ms) {
  const d = new Date(ms);
  const f = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Caracas", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  return f.format(d);
}

const PIDE_RECORDATORIO = /\b(recu[eé]rdame|recu[eé]rda(me)? que|crea(me)? un recordatorio|pon(me)? un recordatorio|programa(me)? un (recordatorio|aviso))\b/i;
const PIDE_EVENTO = /\b(ag[eé]ndame|agendar|agenda|pon(me)? en (el|mi) calendario|a[nñ][aá]de(me)? a(l|mi) calendario|crea(me)? (un|una) (evento|cita|reuni[oó]n)|anota(r)? en (el|mi) calendario|cita con|reuni[oó]n con)\b/i;
const ORDEN = `Convierte el pedido en un recordatorio o en un evento de calendario. Ahora es {HOY} en Caracas (UTC-04:00).
Los proximos dias son: {DIAS}. Usa esa lista para los dias de la semana ("el lunes" es el lunes que aparece ahi).
Devuelve SOLO JSON, sin explicaciones:
{"tipo":"recordatorio","titulo":"texto corto de que hay que recordar","cuando":"AAAA-MM-DDTHH:MM:SS-04:00"}
Si es una cita, reunion o algo que va al calendario, el tipo es "evento" y agregas cuando termina:
{"tipo":"evento","titulo":"texto corto","cuando":"AAAA-MM-DDTHH:MM:SS-04:00","fin":"AAAA-MM-DDTHH:MM:SS-04:00"}
Reglas: si no dicen la hora, usa 09:00:00. Si es evento y no dicen cuanto dura, una hora. Si dicen "manana", es el dia siguiente a hoy. Si dicen "en una hora" o "en 20 minutos", sumalo a la hora de ahora. El titulo va sin la palabra recordatorio ni evento, en minusculas salvo la primera letra y los nombres propios.`;
async function sacarOrden(env, modelo, pregunta) {
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date());
  const dias = [];
  for (let i = 0; i < 8; i++) {
    const f = new Intl.DateTimeFormat("es-VE", { timeZone: "America/Caracas", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(Date.now() + i * 86400000));
    dias.push((i === 0 ? "hoy, " : i === 1 ? "manana, " : "") + f);
  }
  const r = await correr(env, modelo, [
    { role: "system", content: ORDEN.replace("{HOY}", hoy.replace(", ", "T")).replace("{DIAS}", dias.join("; ")) },
    { role: "user", content: pregunta },
  ], 900, 0.1, true);
  const t = leer(r);
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j; try { j = JSON.parse(m[0]); } catch (e) { return null; }
  const titulo = String(j.titulo || "").trim().slice(0, 200);
  const due = Date.parse(String(j.cuando || ""));
  if (!titulo || !Number.isFinite(due)) return null;
  const tipo = String(j.tipo || "").toLowerCase() === "evento" ? "evento" : "recordatorio";
  let fin = Date.parse(String(j.fin || ""));
  if (tipo === "evento" && (!Number.isFinite(fin) || fin <= due)) fin = due + 3600000;
  return { tipo, titulo, cuando: j.cuando, dueAt: due, fin: tipo === "evento" ? fin : 0, cuandoTexto: fecha(due) };
}

/* Contar: el modelo se equivoca al contar de cabeza (a veces suma la frase de
   introduccion). Para las preguntas de "cuantos", primero se le pide la lista
   en limpio, una entrada por linea, y el numero lo saca el worker contando
   lineas. Asi el numero no depende del humor del modelo. */
async function contar(env, modelo, pregunta, notas) {
  let bloque = "";
  for (const n of notas) bloque += `\n===== NOTA: ${n.titulo} =====\n${n.texto}\n`;
  let t = "";
  try {
    const r = await correr(env, modelo, [
      { role: "system", content: "Saca de las notas la lista de las cosas que pregunta el usuario (por ejemplo los alias). Una por linea, sin numeros, sin vinetas, sin titulos de nota y sin frases de introduccion: solo cada cosa con su estado si la nota lo dice. Si no hay ninguna, escribe solo: NADA" },
      { role: "user", content: `PREGUNTA: ${pregunta}\n\nNOTAS:${bloque}` },
    ], 700, 0, false);
    t = leer(r).trim();
  } catch (e) { return null; }
  if (!t || /^NADA\b/i.test(t)) return null;
  const lineas = t.split("\n").map((x) => x.replace(/^[-*•·\d.)\s]+/, "").trim()).filter((x) => x.length > 1);
  if (!lineas.length) return null;
  const m = pregunta.match(/cu[aá]nt[oa]s\s+([a-záéíóúüñ]+)/i);
  let palabra = m ? m[1].toLowerCase() : "";
  if (!palabra || /^(hay|son|tiene|tengo|tienes|estan|están)$/i.test(palabra)) palabra = "hay";
  const inactivos = lineas.filter((x) => /\b(inactivo|inactiva|vencido|vencida|bloqueado|bloqueada|cerrado|cerrada|libre)\b/i.test(x)).length;
  const activos = lineas.filter((x) => /\bactivo|activa\b/i.test(x)).length;
  let estado = "";
  if (inactivos && activos) estado = ", " + activos + " activos y " + inactivos + " inactivos";
  else if (inactivos && !activos) estado = ", " + inactivos + " inactivos";
  else if (activos && !inactivos) estado = ", todos activos";
  const n = lineas.length;
  const texto = palabra === "hay"
    ? "Hay " + n + " en total" + estado + "."
    : "Tienes " + n + " " + palabra + estado + ".";
  const clave = palabra === "hay" ? "" : palabra.replace(/s$/, "");
  const de = notas.find((x) => clave && new RegExp(clave, "i").test(x.texto)) || notas[0];
  return { texto, nota: de ? de.titulo : "", n, lineas };
}

/* El modelo razona antes de contestar y con notas largas se queda sin espacio:
   contestaba vacio y lento. Con enable_thinking apagado contesta en un segundo y
   con el mismo criterio. Si el modelo no acepta esa opcion, se reintenta sin ella. */
async function correr(env, modelo, mensajes, max_tokens, temperature, pensar) {
  if (pensar) return await env.AI.run(modelo, {messages: mensajes, max_tokens, temperature});
  try {
    return await env.AI.run(modelo, {messages: mensajes, max_tokens, temperature, chat_template_kwargs: {enable_thinking: false}});
  } catch (e) {
    const m = String((e && e.message) || e);
    if (/chat_template|template|unsupported|unexpected|invalid|property/i.test(m)) {
      return await env.AI.run(modelo, {messages: mensajes, max_tokens, temperature});
    }
    throw e;
  }
}

function leer(r) {
  if (typeof r === "string") return r.trim();
  if (!r) return "";
  const msg = (r.choices && r.choices[0] && r.choices[0].message) || {};
  const t = r.response || msg.content || (r.result && r.result.response) || "";
  return String(t || "").trim();
}
const PARADAS = new Set(("que cual cuales como cuando donde quien quienes cuanto cuanta cuantos cuantas tengo tiene tienen hay para por con del las los una unos unas este esta estos estas sobre mis mio mi tus tu su sus me te le lo la de en el es son y o si no al se le les nos " +
  "pregunta preguntar dime decir saber cuentame libre libres uso usados").split(" "));
function palabras(q) {
  return String(q || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9@._-]+/).filter((w) => w.length > 2 && !PARADAS.has(w));
}
/* Respaldo sin modelo: las lineas de la nota que mas se parecen a la pregunta. */
function extractiva(pregunta, notas) {
  const pals = palabras(pregunta);
  if (!pals.length) return null;
  let mejor = null, mejorPunt = 0, elegidas = [];
  for (const n of notas) {
    const lineas = n.texto.split(/\n+/).map((s) => s.trim()).filter((s) => s.length > 8);
    const con = lineas.map((l, i) => {
      const low = l.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return {l, i, p: pals.reduce((a, w) => a + (low.includes(w) ? 1 : 0), 0)};
    }).filter((x) => x.p > 0).sort((a, b) => b.p - a.p).slice(0, 3);
    const total = con.reduce((a, x) => a + x.p, 0);
    if (con.length && total > mejorPunt) { mejorPunt = total; mejor = n; elegidas = con.sort((a, b) => a.i - b.i).map((x) => x.l); }
  }
  if (!mejor) return null;
  return { respuesta: elegidas.join(" ").slice(0, 700), nota: mejor.titulo };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/salud") return json({ ok: true, modelo: env.MODELO || MODELO_POR_DEFECTO });

    if (url.pathname === "/decir" && req.method === "POST") {
      // Solo para armar audios de prueba (token obligatorio).
      if ((req.headers.get("x-token") || "") !== (env.IA_TOKEN || "-")) return json({ error: "token" }, 401);
      const c = await req.json().catch(() => ({}));
      const texto = String(c.texto || "").slice(0, 300);
      if (!texto) return json({ error: "sin texto" }, 400);
      try {
        const r = await env.AI.run("@cf/deepgram/aura-2-es", { text: texto });
        const bytes = r && (r.audio || r.body || r);
        return new Response(bytes, { headers: { "content-type": "audio/mpeg" } });
      } catch (e) { return json({ error: String((e && e.message) || e) }, 502); }
    }
    if (url.pathname === "/transcribir" && req.method === "POST") {
      // La pregunta por voz: el telefono manda el audio ya convertido a WAV 16 kHz
      // mono y aqui se pasa a texto. No se guarda el audio.
      if ((req.headers.get("x-token") || "") !== (env.IA_TOKEN || "-")) return json({ error: "token" }, 401);
      const buf = new Uint8Array(await req.arrayBuffer());
      if (!buf.length) return json({ error: "sin audio" }, 400);
      if (buf.length > 12 * 1024 * 1024) return json({ error: "audio muy grande" }, 413);
      let b = "";
      for (let i = 0; i < buf.length; i += 0x8000) b += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      const t0 = Date.now();
      try {
        const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: btoa(b), task: "transcribe", language: "es" });
        return json({ text: String((r && r.text) || "").trim(), ms: Date.now() - t0, bytes: buf.length });
      } catch (e) {
        const msg = String((e && e.message) || e);
        const cuota = /quota|neuron|exceed|limit|429|capacity|rate/i.test(msg);
        return json({ error: msg, cuota }, cuota ? 429 : 502);
      }
    }
    if (url.pathname === "/crear" && req.method === "POST") {
      // Crear de verdad un recordatorio en la app de Recordatorios. Solo se llama
      // cuando la persona toca "Crear" en la tarjeta de la respuesta.
      if ((req.headers.get("x-token") || "") !== (env.IA_TOKEN || "-")) return json({ error: "token" }, 401);
      let c; try { c = await req.json(); } catch (e) { return json({ error: "json" }, 400); }
      const tipo = String(c.tipo || "") === "evento" ? "evento" : "recordatorio";
      const titulo = String(c.titulo || "").trim().slice(0, 200);
      const dueAt = Date.parse(String(c.cuando || ""));
      if (!titulo || !Number.isFinite(dueAt)) return json({ error: "datos" }, 400);
      if (tipo === "evento") {
        // No se crean eventos: el calendario va cifrado con la llave de su telefono y
        // aqui no esta, asi que el evento viajaria sin cifrar y quedaria legible
        // dentro de un calendario cifrado. Hasta tener la llave, el asistente solo
        // ofrece recordatorio.
        return json({ error: "sin_llave" }, 409);
      }
      const base = env.REC_URL || "https://recordatorios-sync-publico.cesarronier.workers.dev";
      const tok = env.REC_TOKEN || "";
      if (!tok) return json({ error: "sin_recordatorios" }, 501);
      const id = crypto.randomUUID(), op = crypto.randomUUID();
      const r = await fetch(base + "/recordatorios", {
        method: "POST",
        headers: { authorization: "Bearer " + tok, "content-type": "application/json", "idempotency-key": op },
        body: JSON.stringify({ id, title: titulo, dueAt, notes: "", kind: String(c.kind || "personal"), rule: "none" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return json({ error: d.error || "no_se_pudo" }, 502);
      return json({ ok: true, id, titulo, dueAt, cuando: c.cuando });
    }
    if (url.pathname !== "/preguntar" || req.method !== "POST") return json({ error: "ruta" }, 404);
    if ((req.headers.get("x-token") || "") !== (env.IA_TOKEN || "-")) return json({ error: "token" }, 401);

    let cuerpo;
    const MODELO = (env.MODELO && MODELOS.includes(env.MODELO)) ? env.MODELO : MODELO_POR_DEFECTO;
    try { cuerpo = await req.json(); } catch (e) { return json({ error: "json" }, 400); }
    const pregunta = String(cuerpo.pregunta || "").trim().slice(0, 400);
    if (!pregunta) return json({ error: "sin pregunta" }, 400);

    // Notas candidatas: el telefono manda las que ya eligio por palabras.
    const pedido = (cuerpo.modelo && MODELOS.includes(String(cuerpo.modelo))) ? String(cuerpo.modelo) : MODELO;
    const notas = (Array.isArray(cuerpo.notas) ? cuerpo.notas : []).slice(0, 5).map((n) => ({
      titulo: String(n.titulo || "Sin titulo").slice(0, 120),
      texto: textoPlano(n.texto).slice(0, 3200),
    })).filter((n) => n.texto);

    if (!notas.length) return json({ respuesta: "No encontre nada de eso en tus notas.", nota: "", modelo: pedido });

    let bloque = "";
    for (const n of notas) bloque += `\n===== NOTA: ${n.titulo} =====\n${n.texto}\n`;

    let rec = { total: 0, lista: [] };
    try { rec = await recordatorios(env); } catch (e) { rec = { total: 0, lista: [] }; }
    const misRecordatorios = (rec && rec.lista) || [];
    const bloqueRec = misRecordatorios.length
      ? "MIS RECORDATORIOS (esto no son notas, es su app de recordatorios; en total son " + rec.total + ", aqui van los mas cercanos):\n" + misRecordatorios.map((r) => "- " + fecha(r.dueAt) + " · " + r.titulo).join("\n") + "\n\n"
      : "";

    const t0 = Date.now();
    // Preguntas de lista ("que recordatorios tengo", "cuantos recordatorios hay")
    // se contestan con la lista de verdad, no con lo que el modelo crea contar.
    if (/recordatorio/i.test(pregunta) && /(cu[aá]ntos|cu[aá]les|qu[eé]|lista)/i.test(pregunta)) {
      const t = !rec.total
        ? "No tienes recordatorios en los proximos 14 dias."
        : (rec.total === 1 ? "Tienes 1 recordatorio en los proximos 14 dias." : "Tienes " + rec.total + " recordatorios en los proximos 14 dias.") +
          (misRecordatorios.length ? " Los proximos: " + misRecordatorios.slice(0, 3).map((r) => r.titulo + " (" + fecha(r.dueAt) + ")").join(", ") + "." : "");
      return json({ respuesta: t, nota: "", modelo: pedido, ms: Date.now() - t0, candidatas: notas.map((n) => n.titulo), accion: null });
    }

    const mensajes = [
      { role: "system", content: SISTEMA },
      { role: "user", content: `PREGUNTA: ${pregunta}\n\n${bloqueRec}MIS NOTAS:${bloque}` },
    ];

    // Las preguntas de conteo ("cuantos alias tengo") se equivocaban contando con
    // el razonamiento apagado: para esas se deja pensar, que cuesta unos segundos
    // mas pero cuenta bien.
    const pideConteo = /\bcu[aá]nt[oa]s?\b/i.test(pregunta);
    if (pideConteo) {
      let c = null;
      try { c = await contar(env, pedido, pregunta, notas); } catch (e) { c = null; }
      if (c && c.texto) return json({ respuesta: c.texto, nota: c.nota, modelo: pedido, ms: Date.now() - t0, candidatas: notas.map((n) => n.titulo), accion: null, conteo: c.n });
    }
    let r;
    try {
      r = await correr(env, pedido, mensajes, pideConteo ? 2000 : 1600, pideConteo ? 0 : 0.2, pideConteo);
    } catch (e) {
      const msg = String((e && e.message) || e);
      const cuota = /quota|neuron|exceed|limit|429|capacity|rate/i.test(msg);
      return json({ error: msg, cuota }, cuota ? 429 : 502);
    }
    const ms = Date.now() - t0;
    let texto = leer(r);

    // Si el modelo se quedo callado (le paso con prompts largos), un reintento
    // con mas espacio. Y si aun asi no dice nada, se contesta con lo que las
    // notas dicen, recortado a las lineas que tienen que ver. Nunca se deja al
    // usuario con "no supe que contestar".
    if (!texto) {
      try {
        r = await correr(env, pedido, mensajes, 2000, 0.1, pideConteo);
        texto = leer(r);
      } catch (e) { /* sigue con el respaldo */ }
    }
    let respaldo = null;
    if (!texto) respaldo = extractiva(pregunta, notas);

    // Si la pregunta es una orden ("recuerdame..."), se saca la orden en limpio
    // para ofrecer crearla. No se crea nada aqui: la app muestra el boton Crear.
    let accion = null;
    const pideRec = PIDE_RECORDATORIO.test(pregunta) && env.REC_TOKEN;
    // Una cita se ofrece como recordatorio: crear eventos necesita la llave del
    // calendario cifrado, que vive en su telefono y no esta aqui.
    const pideEve = PIDE_EVENTO.test(pregunta) && env.REC_TOKEN;
    if (pideRec || pideEve) {
      try { accion = await sacarOrden(env, pedido, pregunta); } catch (e) { accion = null; }
      if (accion && accion.tipo === "evento") accion.tipo = "recordatorio";
    }

    if (!texto && respaldo) { texto = respaldo.respuesta; }
    // La nota de la que salio: la que el modelo nombro, o la del respaldo.
    let nota = "";
    const m = texto.match(/De esta nota:\s*[«"“']?([^"”'»\n]+)/i);
    if (m) nota = m[1].trim();
    else if (respaldo && respaldo.nota) nota = respaldo.nota;
    else if (notas.length === 1) nota = notas[0].titulo;
    if (!nota) nota = notas[0] ? notas[0].titulo : "";
    // Si la respuesta salio de sus recordatorios y no de una nota, no se cita nota.
    if (!m && misRecordatorios.length && /recordatorio/i.test(texto)) nota = "";

    if (!texto) {
      texto = "Busqué en tus notas (" + notas.map((n) => n.titulo).join(", ") + ") y no encontré eso.";
    }
    if (accion) {
      texto = "Te lo dejo como recordatorio para " + accion.cuandoTexto + ".";
      nota = "";
    }
    return json({ respuesta: texto, nota, modelo: pedido, ms, candidatas: notas.map((n) => n.titulo), accion });
  },
};
