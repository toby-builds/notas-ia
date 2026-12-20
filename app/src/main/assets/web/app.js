'use strict';
/* Notas: cifrado local AES-256-GCM (clave PBKDF2), offline-first, cola de subida, audio, imagenes reducidas. */
const CFG = window.NOTAS_CONFIG || {server: ''};
const ITER = CFG.iter || 250000;
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const te = new TextEncoder(), td = new TextDecoder();
const b64 = u8 => { let s = ''; const c = 0x8000; for (let i = 0; i < u8.length; i += c) s += String.fromCharCode.apply(null, u8.subarray(i, i + c)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = u8 => [...u8].map(x => x.toString(16).padStart(2, '0')).join('');
const uid = () => hex(crypto.getRandomValues(new Uint8Array(10)));
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));

/* ---------- IndexedDB ---------- */
const DB = (() => {
  let db;
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('notas', 2);
    /* v2: 'vers' guarda las copias anteriores de cada nota. Va aparte a proposito:
       no entra en lo que se sube al servidor, asi que el historial no gasta datos. */
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', {keyPath: 'k'}); if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', {keyPath: 'id'}); if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', {keyPath: 'id'}); if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', {keyPath: 'seq', autoIncrement: true}); if (!d.objectStoreNames.contains('vers')) d.createObjectStore('vers', {keyPath: 'id'}); };
    r.onsuccess = () => { db = r.result; res(); }; r.onerror = () => rej(r.error);
  });
  const run = (st, mode, fn) => new Promise((res, rej) => { const t = db.transaction(st, mode); const rq = fn(t.objectStore(st)); t.oncomplete = () => res(rq ? rq.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return {
    open,
    get: (st, k) => run(st, 'readonly', s => s.get(k)),
    put: (st, v) => run(st, 'readwrite', s => s.put(v)),
    del: (st, k) => run(st, 'readwrite', s => s.delete(k)),
    all: st => run(st, 'readonly', s => s.getAll()),
  };
})();

/* ---------- Crypto ---------- */
let KEY = null, AUTH = null;
async function derive(pw, salt) {
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256'}, base, 512));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', true, ['encrypt', 'decrypt']);
  const auth = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bits.slice(32))));
  return {key, auth};
}
async function encBytes(u8) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, KEY, u8)); const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return o; }
async function decBytes(o, key) { return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: o.slice(0, 12)}, key || KEY, o.slice(12))); }
const encJSON = obj => encBytes(te.encode(JSON.stringify(obj)));
const decJSON = async o => JSON.parse(td.decode(await decBytes(o)));

/* ---------- Estado ---------- */
const S = {docs: new Map(), cur: null, folder: null, view: 'lock', syncing: false, lastErr: '', lastSync: 0, theme: localStorage.getItem('notas.theme') || 'auto', pending: 0};
const net = {
  async fetch(path, opt = {}) {
    if (!CFG.server) throw new Error('sin-servidor');
    /* Copia de prueba: con soloLectura encendido la app baja las notas pero no
       escribe nada en el servidor. Ni subir, ni borrar, ni tocar el meta. */
    if (CFG.soloLectura && String(opt.method || 'GET').toUpperCase() !== 'GET') {
      if (!window.__soloAvisado) { window.__soloAvisado = 1; try { toast('Copia de solo lectura: esto no se sube'); } catch (e) {} }
      return new Response(JSON.stringify({error: 'solo_lectura'}), {status: 403, headers: {'content-type': 'application/json'}});
    }
    opt.headers = Object.assign({}, opt.headers); if (AUTH) opt.headers.Authorization = 'Bearer ' + AUTH;
    return fetch(CFG.server + path, opt);
  }
};

/* ---------- Carpetas con clave propia ---------- */
const FK = new Map();
async function encWith(key, u8) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, u8)); const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return o; }
async function decWith(key, o) { return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: o.slice(0, 12)}, key, o.slice(12))); }
const stripRt = d => { const o = Object.assign({}, d); delete o._lk; delete o._dec; delete o.vers; return o; };
const blobIdsOf = html => [...new Set([...(html || '').matchAll(/data-blob="([^"]+)"/g)].map(m => m[1]))];
async function wrapBlob(id, key) { const r = await DB.get('blobs', id); if (!r || r.fk) return; const bytes = await decBytes(r.enc); r.enc = await encBytes(await encWith(key, bytes)); r.fk = 1; r.ts = Date.now(); await DB.put('blobs', r); await enqueue('blob', id); }
async function unwrapBlob(id, key) { const r = await DB.get('blobs', id); if (!r || !r.fk) return; const inner = await decBytes(r.enc); r.enc = await encBytes(await decWith(key, inner)); delete r.fk; r.ts = Date.now(); await DB.put('blobs', r); await enqueue('blob', id); }
async function adopt(obj) {
  if (obj && obj.type === 'note' && obj.enc2) {
    const key = FK.get(obj.folder);
    if (key) { try { const sec = JSON.parse(td.decode(await decWith(key, unb64(obj.enc2)))); Object.assign(obj, sec); delete obj.enc2; obj._dec = true; return obj; } catch (e) {} }
    obj._lk = true;
  }
  return obj;
}
async function toStore(d, plain) {
  if (d.type !== 'note' || plain) return stripRt(d);
  const f = S.docs.get(d.folder);
  if (!f || !f.lk) return stripRt(d);
  if (d._lk) return stripRt(d);
  const key = FK.get(f.id); if (!key) throw new Error('Carpeta bloqueada');
  const o = stripRt(d); o.enc2 = b64(await encWith(key, te.encode(JSON.stringify({title: d.title || '', html: d.html || '', icon: d.icon || ''}))));
  o.title = 'Nota bloqueada'; o.html = ''; o.icon = ''; return o;
}
/* ---------- Almacen ---------- */
async function saveDoc(d, opts = {}) {
  if (d.deleted) { if (!d.delAt) d.delAt = Date.now(); } else if (d.delAt) delete d.delAt;
  guardarVersion(d);
  d.updated = d._lk ? d.updated : Date.now();
  const st = await toStore(d, opts.plain);
  const enc = await encJSON(st);
  await DB.put('docs', {id: d.id, enc, ts: d.updated});
  S.docs.set(d.id, d);
  const f = d.type === 'note' && !opts.plain ? S.docs.get(d.folder) : null;
  if (f && f.lk && !d._lk && FK.get(f.id)) { for (const id of blobIdsOf(d.html)) { try { await wrapBlob(id, FK.get(f.id)); } catch (e) {} } }
  if (isLocalDoc(d)) { await unqueueItem('doc', d.id); for (const b of (d.type === 'note' ? blobIdsOf(d.html) : [])) await unqueueItem('blob', b); }
  else await enqueue('doc', d.id);
}
async function purgeDocs(ids) {
  const keepB = new Set(); 
  for (const id of ids) {
    const d = S.docs.get(id); if (!d || d._lk) continue;
    const blobs = d.type === 'note' ? blobIdsOf(d.html) : [];
    const others = new Set(); for (const o of S.docs.values()) if (o.id !== id && o.type === 'note') for (const b of blobIdsOf(o.html)) others.add(b);
    const mine = blobs.filter(b => !others.has(b));
    for (const it of await DB.all('queue')) if ((it.kind === 'doc' && it.id === id) || (it.kind === 'blob' && mine.includes(it.id))) await DB.del('queue', it.seq);
    await DB.del('docs', id); S.docs.delete(id);
    await DB.put('queue', {kind: 'del', what: 'doc', id, t: Date.now(), tries: 0});
    for (const b of mine) { await DB.del('blobs', b); await DB.put('queue', {kind: 'del', what: 'blob', id: b, t: Date.now(), tries: 0}); }
  }
  await countPending(); kick();
}
const TRASH_DAYS = 30;
let lastPurge = 0;
async function autoPurge() {
  if (!KEY || !S.docs.size) return; lastPurge = Date.now();
  const lim = Date.now() - TRASH_DAYS * 86400000, kill = [];
  for (const d of [...S.docs.values()]) {
    if (!d.deleted || d._lk) continue;
    if (!d.delAt) { d.delAt = Date.now(); await saveDoc(d); continue; }
    if (d.delAt > lim) continue;
    if (d.type === 'note') kill.push(d.id);
    else if (d.type === 'folder' && ![...S.docs.values()].some(n => (n.type === 'note' && n.folder === d.id) || (n.type === 'folder' && n.parent === d.id && !n.deleted))) kill.push(d.id);
  }
  if (kill.length) { await purgeDocs(kill); if (S.view === 'list') renderList(); if (S.view === 'folders') renderFolders(); }
}
setInterval(() => { if (Date.now() - lastPurge > 3600000 || !lastPurge) autoPurge().catch(() => {}); }, 20000);
async function purgeNote(id) {
  const n = S.docs.get(id); if (!n || !n.deleted) return;
  if (n._lk) { toast('Desbloquea la carpeta para borrarla definitivamente'); return; }
  if (!confirm('¿Borrar definitivamente "' + (n.title || 'Sin título') + '"? No se puede recuperar, y también se borra del servidor.')) return;
  await purgeDocs([id]); refreshLists(); toast('Nota borrada definitivamente');
}
async function emptyTrash() {
  const all = notesIn('trash'), ok = all.filter(d => !d._lk), lk = all.length - ok.length;
  if (!ok.length) { toast(lk ? 'Desbloquea la carpeta para borrar esas notas' : 'La papelera está vacía'); return; }
  if (!confirm('¿Vaciar Eliminadas? Se borrarán definitivamente ' + ok.length + (ok.length > 1 ? ' notas' : ' nota') + ', también del servidor. No se pueden recuperar.' + (lk ? ' (' + lk + ' en carpetas bloqueadas no se tocan.)' : ''))) return;
  await purgeDocs(ok.map(d => d.id)); refreshLists(); toast('Papelera vaciada');
}
/* ---------- Instinct: acceso a las notas (todo menos carpetas con clave propia) ---------- */
const waitMs = ms => new Promise(r => setTimeout(r, ms));
const sha256hex = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s))));
async function spkiFp(spkiB64) { const h = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', unb64(spkiB64)))).slice(0, 16).toUpperCase(); return h.match(/.{4}/g).join('-'); }
const instSet = v => { try { localStorage.setItem('notas.inst', v); } catch (e) {} };
async function instApi(path, body) { const r = await net.fetch(path, body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}); if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); }
function newPairCode() { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; const r = crypto.getRandomValues(new Uint8Array(8)); const s = [...r].map(x => A[x % A.length]).join(''); return s.slice(0, 4) + '-' + s.slice(4); }
async function instMenu() {
  if (!CFG.server || !isOnline()) { toast('Necesitas internet para esto'); return; }
  let st; try { st = await instApi('/inst/status'); } catch (e) { toast('No se pudo consultar el servidor'); return; }
  instSet(st.active ? 'on' : 'off');
  if (st.pair === 'pending') return instApproveFlow();
  if (st.active) {
    const since = new Date(st.since).toLocaleString('es', {day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'});
    sheet('Instinct tiene acceso', ['Puede leer, agregar, editar y borrar tus notas, menos las carpetas con clave propia.', 'Huella de su llave: ' + st.fp, 'Desde: ' + since, 'Lo que cambia queda marcado con ✦ Instinct y se puede deshacer.'], [['Cerrar'], ['Reconectar (código nuevo)', instPair], ['Quitar acceso', instRevoke]]);
  } else sheet('Instinct sin acceso', ['Si le das acceso, Instinct podrá leer, agregar, editar y borrar tus notas, menos las carpetas con clave propia.', 'Lo puedes quitar cuando quieras: se renueva la clave y Instinct pierde el acceso.'], [['Dar acceso a Instinct', instPair], ['Cerrar']]);
}
async function instPair() {
  const code = newPairCode(); const ch = await sha256hex(code.replace('-', ''));
  try { await instApi('/inst/pair', {ch, exp: Date.now() + 15 * 60000}); } catch (e) { toast('No se pudo crear el código'); return; }
  let alive = true;
  const w = sheet('Código para Instinct', [code, 'Dile este código a Instinct. Vale 15 minutos y una sola vez. Aquí esperas su solicitud.'], [['Cancelar', async () => { alive = false; try { await instApi('/inst/pair', {ch: 'x', exp: 1}); } catch (e) {} }]]);
  w.querySelector('.l2').style.cssText = 'font-size:34px;font-weight:800;letter-spacing:3px;text-align:center;opacity:1';
  while (alive && document.body.contains(w)) { await waitMs(2500); try { const p = await instApi('/inst/pending'); if (p.state === 'pending') { alive = false; w.remove(); instApproveFlow(p); return; } } catch (e) {} }
}
async function instApproveFlow(p) {
  try { if (!p) p = await instApi('/inst/pending'); } catch (e) { toast('No se pudo consultar'); return; }
  if (!p || p.state !== 'pending') { toast('No hay solicitud de Instinct'); return; }
  const fp = await spkiFp(p.pub);
  sheet('Instinct pide acceso', ['Huella de su llave: ' + fp, 'Compárala con la que Instinct te diga. Si coincide, aprueba.', 'Podrá leer, agregar, editar y borrar tus notas, menos las carpetas con clave propia.'], [['Aprobar', () => instApprove(p.pub, fp)], ['Rechazar', async () => { try { await instApi('/inst/pair', {ch: 'x', exp: 1}); } catch (e) {} toast('Solicitud rechazada'); }]]);
}
async function instApprove(pubB64, fp) {
  try {
    const pub = await crypto.subtle.importKey('spki', unb64(pubB64), {name: 'RSA-OAEP', hash: 'SHA-256'}, false, ['encrypt']);
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', KEY));
    const tok = hex(crypto.getRandomValues(new Uint8Array(32)));
    const R = crypto.getRandomValues(new Uint8Array(32)); const rk = await crypto.subtle.importKey('raw', R, 'AES-GCM', false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const c = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, rk, te.encode(JSON.stringify({v: 1, k: b64(raw), tok}))));
    const w = new Uint8Array(await crypto.subtle.encrypt({name: 'RSA-OAEP'}, pub, R));
    await instApi('/inst/approve', {th: await sha256hex(tok), fp, grant: {w: b64(w), iv: b64(iv), c: b64(c)}});
    instSet('on'); toast('Instinct ya tiene acceso');
  } catch (e) { toast('No se pudo dar el acceso: ' + String(e.message || e).slice(0, 60)); }
}
async function instRevoke() {
  if (!confirm('¿Quitar el acceso de Instinct? Se renueva la clave de tus notas (puede tardar) y Instinct tendrá que pedir acceso de nuevo.')) return;
  const meta = await DB.get('meta', 'main'); let cur;
  if (meta.rec) { const rk = await dialog('Escribe tu llave de recuperación', '', true); if (!rk) return; cur = await openRec(rk, meta.rec); if (cur === null) { toast('La llave no es correcta'); return; } }
  else { cur = await dialog('Contraseña actual', '', true); if (!cur) return; }
  try { const {key} = await derive(cur, unb64(meta.salt)); const t = td.decode(await decBytes(unb64(meta.check), key)); if (t !== 'notas-ok') throw 0; } catch (e) { toast('No corresponde a tu contraseña actual'); return; }
  toast('Quitando acceso y renovando la clave...');
  try { await instApi('/inst/revoke', {}); instSet('off'); } catch (e) { toast('No se pudo quitar el acceso en el servidor'); return; }
  try { await rekeyAll(cur, null, {keepRec: true}); toast('Instinct sin acceso. Clave renovada'); } catch (e) { toast('Acceso quitado, pero la clave no se renovó (' + String(e.message || e).slice(0, 50) + '). Repite Quitar acceso'); }
}
setInterval(() => { if (!document.hidden && KEY && localStorage.getItem('notas.inst') === 'on' && isOnline()) { pullNeeded = true; kick(); } }, 60000);
const IOPS = {add: 'agregó esta nota', edit: 'editó esta nota', move: 'movió esta nota', delete: 'eliminó esta nota', restore: 'restauró esta nota'};
function instBar(n) { const b = $('#instbar'); if (b) b.classList.add('hidden'); }
async function instUndo(n) {
  const last = (n.log || []).slice(-1)[0]; if (!last) return;
  if (!confirm('¿Deshacer el cambio de Instinct en esta nota?' + (last.op === 'add' ? ' La nota irá a Eliminadas.' : ''))) return;
  await flushSave();
  if (last.op === 'add') { n.deleted = true; }
  else if (last.op === 'move') { const f = S.docs.get(n.prevFolder); if (f && !f.deleted) n.folder = n.prevFolder; delete n.prevFolder; }
  else if (n.prev) { n.title = n.prev.title; n.html = n.prev.html; delete n.prev; }
  n.seen = true; n.log = (n.log || []).concat([{t: Date.now(), op: 'undo', by: 'toby'}]).slice(-30);
  await saveDoc(n); if (n.deleted) { S.cur = null; show('list'); refreshLists(); toast('Nota enviada a Eliminadas'); } else { openNote(n.id); toast('Cambio deshecho'); }
}
/* Cada guardado deja una copia de como estaba la nota, para poder volver atras.
   Dos cambios seguidos dentro de dos minutos son el mismo tramo: no hacen una
   version nueva. Se guardan las 20 ultimas. */
function guardarVersion(d) {
  try {
    if (!d || d.type !== 'note' || d._lk) return;
    const v = d.vers || (d.vers = []);
    const last = v[v.length - 1];
    if (last && last.html === d.html && last.title === d.title) return;
    const ahora = Date.now();
    if (last && ahora - last.t < 120000) return;
    v.push({t: ahora, title: d.title || '', html: d.html || ''});
    while (v.length > 20) v.shift();
    DB.put('vers', {id: d.id, list: v}).catch(() => {});
  } catch (e) {}
}
function fechaCorta(t) { return new Date(t).toLocaleString('es', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}); }
/* Vuelve la nota a como estaba en esa copia. Lo que hay ahora ya esta en la
   lista como otra version, asi que no se pierde. */
async function restaurarVersion(n, v) {
  if (!confirm('¿Volver a la versión del ' + fechaCorta(v.t) + '? Lo que hay ahora se queda en la lista.')) return;
  n.title = v.title || ''; n.html = v.html || '';
  await saveDoc(n);
  openNote(n.id); refreshLists(); toast('Versión restaurada');
}
async function restaurarSheet(n) {
  if (!(n.vers || []).length) { try { const r = await DB.get('vers', n.id); n.vers = (r && r.list) || []; } catch (e) { n.vers = n.vers || []; } }
  const vers = (n.vers || []).slice().reverse();
  const items = vers.map(v => ({t: v.t, label: fechaCorta(v.t), run: () => restaurarVersion(n, v)}));
  if (n.prev && n.prev.html !== undefined) items.push({t: Date.now(), label: 'Antes del último cambio de Instinct', run: () => restaurarVersion(n, {t: Date.now(), title: n.prev.title, html: n.prev.html})});
  if (!items.length) { toast('Todavía no hay versiones guardadas'); return; }
  const w = sheet('Volver a una versión', [], [['Cancelar']]);
  const bx = w.querySelector('.box2');
  const ul = document.createElement('div'); ul.className = 'pickl';
  items.forEach(it => {
    const b = document.createElement('button'); b.className = 'pickb';
    b.textContent = it.label;
    b.onclick = () => { w.remove(); it.run(); };
    ul.appendChild(b);
  });
  bx.insertBefore(ul, bx.querySelector('.row2b'));
}
async function instHistory(n) {
  // Las copias viven en la base, no en la nota: si no se leen aqui, la primera
  // vez que se abre el historial no hay versiones en memoria y el boton de
  // volver atras no sale aunque las haya.
  if (!(n.vers || []).length) {
    try { const r = await DB.get('vers', n.id); n.vers = (r && r.list) || []; } catch (e) { n.vers = n.vers || []; }
  }
  const nm = {add: 'agregó', edit: 'editó', move: 'movió', delete: 'eliminó', restore: 'restauró', undo: 'deshizo'};
  const lineas = (n.log || []).slice().reverse().map(l => fechaCorta(l.t) + ' · ' + (l.by === 'instinct' ? 'Instinct' : 'Tú') + ' ' + (nm[l.op] || l.op) + (l.que ? ' (' + l.que + ')' : ''));
  const botones = [['Cerrar']];
  if ((n.vers || []).length || n.prev) botones.push(['Volver a una versión anterior', () => restaurarSheet(n)]);
  sheet('Historial de cambios', lineas.length ? lineas : ['Todavía no hay cambios guardados'], botones);
}
async function enqueue(kind, id) {
  const q = await DB.all('queue');
  for (const it of q) if (it.kind === kind && it.id === id) await DB.del('queue', it.seq);
  await DB.put('queue', {kind, id, t: Date.now(), tries: 0});
  await countPending(); kick();
}
async function remotePurge(ids) {
  for (const id of ids) {
    const d = S.docs.get(id); if (!d || d._lk) continue;
    const blobs = d.type === 'note' ? blobIdsOf(d.html) : [];
    const others = new Set(); for (const o of S.docs.values()) if (o.id !== id && o.type === 'note') for (const b of blobIdsOf(o.html)) others.add(b);
    for (const it of await DB.all('queue')) if ((it.kind === 'doc' && it.id === id) || (it.kind === 'blob' && blobs.includes(it.id) && !others.has(it.id))) await DB.del('queue', it.seq);
    await DB.put('queue', {kind: 'del', what: 'doc', id, t: Date.now(), tries: 0});
    for (const b of blobs) if (!others.has(b)) await DB.put('queue', {kind: 'del', what: 'blob', id: b, t: Date.now(), tries: 0});
  }
  await countPending(); kick();
}
async function unqueueItem(kind, id) {
  const q = await DB.all('queue'); let hit = false;
  for (const it of q) if (it.kind === kind && it.id === id) { await DB.del('queue', it.seq); hit = true; }
  if (hit) await countPending();
}
async function saveBlob(id, u8, mime, name) {
  const enc = await encBytes(u8);
  await DB.put('blobs', {id, enc, mime, name, ts: Date.now()});
  if (isLocalDoc(S.cur)) { await unqueueItem('blob', id); return; }
  await enqueue('blob', id);
}
async function loadBlob(id) {
  let r = await DB.get('blobs', id);
  if (!r && CFG.server && isOnline()) {
    try { const res = await net.fetch('/blob/' + id); if (res.ok) { const j = await res.json(); r = {id, enc: unb64(j.data), mime: j.mime, name: j.name, ts: j.ts}; if (j.fk) r.fk = 1; await DB.put('blobs', r); } } catch (e) {}
  }
  if (!r) return null;
  let bytes = await decBytes(r.enc);
  if (r.fk) { let ok = false; for (const k of FK.values()) { try { bytes = await decWith(k, bytes); ok = true; break; } catch (e) {} } if (!ok) return null; }
  return {bytes, mime: r.mime, name: r.name};
}
async function loadAllDocs() {
  S.docs.clear();
  for (const r of await DB.all('docs')) { try { S.docs.set(r.id, await adopt(await decJSON(r.enc))); } catch (e) { console.warn('doc ilegible', r.id); } }
}

const isOnline = () => navigator.onLine && !S.noNet;
/* ---------- Sincronizacion ---------- */
let kicking = false, retryT = null, pullNeeded = true;
function chip() {
  let t, c = 'var(--ok)';
  if (!CFG.server) { t = 'Solo en este teléfono (sin nube)'; c = 'var(--sub)'; }
  else if (!isOnline()) { t = 'Sin internet' + (S.pending ? ' · ' + S.pending + ' pendientes por subir' : ''); c = 'var(--red)'; }
  else if (S.syncing || S.pending) { t = 'Sincronizando' + (S.pending ? ' · ' + S.pending + ' por subir' : ''); c = 'var(--warn)'; }
  else if (S.srvDown || S.lastErr) { t = 'Servidor caído o sin respuesta' + (S.pending ? ' · ' + S.pending + ' pendientes por subir' : ''); c = 'var(--warn)'; }
  else { t = 'Conectado al servidor'; }
  $$('[data-chip]').forEach(e => { e.textContent = t; e.title = t; e.setAttribute('aria-label', t); e.style.setProperty('--c', c); });
}
let pinging = false, lastPing = 0, softT = 0;
async function ping() {
  if (!CFG.server || !KEY || document.hidden || pinging) return;
  pinging = true; lastPing = Date.now(); let got = false, ok = false;
  const f1 = async (mode, ms) => { const ac = new AbortController(); const to = setTimeout(() => ac.abort(), ms); try { return await fetch(CFG.server + '/meta', {signal: ac.signal, cache: 'no-store', mode}); } finally { clearTimeout(to); } };
  let why = '';
  const once = async (ms) => { try { const r = await f1('cors', ms); got = true; ok = r.status < 500; return; } catch (e) { if (e && e.name === 'AbortError') { why = 'sin respuesta en ' + (ms / 1000) + ' s'; return; } why = 'error de red'; try { await f1('no-cors', 3000); got = true; ok = false; } catch (e2) {} } };
  await once(4000);
  if (!got && navigator.onLine) { await new Promise(r => setTimeout(r, 2000)); await once(6000); }
  pinging = false; const wasNo = S.noNet, was = S.srvDown; S.noNet = !got; S.srvDown = got && !ok; if (!got) { try { localStorage.setItem('redWhy', new Date().toLocaleString('es') + ' · ' + (why || 'sin conexión') + ' (2 intentos)'); } catch (e) {} } chip();
  if (got && ok && (wasNo || was || S.pending)) { pullNeeded = true; kick(); }
}
function soft() { if (Date.now() - softT < 8000) return; softT = Date.now(); ping(); }
document.addEventListener('pointerdown', () => { if (!document.hidden) soft(); }, true);
setInterval(() => { if (!document.hidden && Date.now() - lastPing > 25000) { softT = Date.now(); ping(); } }, 10000);
try { if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener('change', () => { softT = 0; soft(); }); } catch (e) {}
window.addEventListener('offline', () => { S.noNet = true; chip(); if (window.netChanged) window.netChanged(); });
window.addEventListener('online', () => { S.noNet = false; chip(); if (window.netChanged) window.netChanged(); setTimeout(ping, 100); });
document.addEventListener('click', e => { const c = e.target.closest && e.target.closest('[data-chip]'); if (c) toast(c.title + ' · verde: conectado, amarillo: servidor caído, rojo: sin internet'); });
async function countPending() { S.pending = (await DB.all('queue')).length; chip(); }
async function kick() {
  if (kicking || !CFG.server || !KEY) return;
  kicking = true; clearTimeout(retryT); const skipQ = new Set(); let delErr = false;
  try {
    while (isOnline()) {
      const q0 = (await DB.all('queue')).sort((a, b) => a.seq - b.seq);
      S.pending = q0.length;
      const q = q0.filter(x => !skipQ.has(x.seq));
      if (!q.length) break;
      S.syncing = true; chip();
      const it = q[0];
      try { await pushItem(it); await DB.del('queue', it.seq); S.lastErr = ''; S.srvDown = false; }
      catch (e) {
        if (it.kind === 'del') { skipQ.add(it.seq); it.tries++; await DB.put('queue', it); S.lastErr = String(e.message || e); delErr = true; continue; } S.lastErr = String(e.message || e); it.tries++; await DB.put('queue', it); setTimeout(ping, 0); throw e; }
    }
    S.syncing = false; await countPending();
    if (delErr) retryT = setTimeout(kick, 60000);
    if (isOnline() && pullNeeded && !S.pending) { pullNeeded = false; await pull(); }
    S.lastSync = Date.now();
  } catch (e) {
    S.syncing = false; await countPending();
    const q = await DB.all('queue'); const tr = q.length ? Math.max(...q.map(x => x.tries)) : 1;
    retryT = setTimeout(kick, Math.min(60000, 1500 * Math.pow(2, Math.min(tr, 5))));
  }
  kicking = false; chip();
}
async function pushItem(it) {
  if (it.kind === 'doc') {
    const r = await DB.get('docs', it.id); if (!r) return;
    const res = await net.fetch('/doc/' + it.id, {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({ts: r.ts, data: b64(r.enc)})});
    if (!res.ok) throw new Error('doc ' + res.status);
  } else if (it.kind === 'del') {
    const res = await net.fetch('/' + it.what + '/' + it.id, {method: 'DELETE'});
    if (!res.ok && res.status !== 404) throw new Error('borrar ' + res.status);
  } else if (it.kind === 'blob') {
    const r = await DB.get('blobs', it.id); if (!r) return;
    const res = await net.fetch('/blob/' + it.id, {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({ts: r.ts, mime: r.mime, name: r.name, fk: r.fk ? 1 : 0, data: b64(r.enc)})});
    if (!res.ok) throw new Error('blob ' + res.status);
  }
}
async function pull() {
  const since = Number((await DB.get('meta', 'lastPull') || {}).v || 0);
  const res = await net.fetch('/changes?since=' + since); if (!res.ok) throw new Error('changes ' + res.status);
  const j = await res.json(); let changed = 0;
  for (const it of j.items) {
    if (it.kind !== 'doc') continue;
    { const mine = S.docs.get(it.id); if (mine && isLocalDoc(mine)) continue; }
    const local = await DB.get('docs', it.id);
    if (local && local.ts >= it.ts) continue;
    const r = await net.fetch('/doc/' + it.id); if (!r.ok) continue;
    const d = await r.json(); const enc = unb64(d.data);
    try { const obj = await adopt(await decJSON(enc)); await DB.put('docs', {id: it.id, enc, ts: d.ts}); S.docs.set(it.id, obj); changed++; if (S.cur && S.cur.id === it.id && obj && !obj._lk) { const dirty = S.view === 'editor' && (serialize() !== S.cur.html || $('#title').value !== (S.cur.title || '')); if (!dirty) { S.cur = obj; if (S.view === 'editor') openNote(it.id); } } } catch (e) { console.warn('remoto ilegible', it.id); }
  }
  await DB.put('meta', {k: 'lastPull', v: j.now});
  if (changed) { if (S.view === 'folders') renderFolders(); if (S.view === 'list') renderList(); }
  return changed;
}
window.addEventListener('online', () => { pullNeeded = true; kick(); setTimeout(ping, 800); });
window.addEventListener('offline', chip);
let lastNet = null;
window.netChanged = () => { const o = isOnline(); chip(); if (o && lastNet === false) { pullNeeded = true; kick(); setTimeout(ping, 300); setTimeout(txKick, 600); } lastNet = o; };
setInterval(() => { if (window.netChanged) window.netChanged(); }, 2000);

/* ---------- Desbloqueo ---------- */
async function checkPw(pw, meta) {
  const {key, auth} = await derive(pw, unb64(meta.salt));
  try { const t = td.decode(await decBytes(unb64(meta.check), key)); if (t !== 'notas-ok') throw 0; } catch (e) { throw new Error('Contraseña incorrecta'); }
  KEY = key; AUTH = auth;
}
async function ensureServerAccount(pw, meta) {
  // Cuenta local que aún no existe en el servidor (p. ej. creada en una versión sin nube): se crea con la MISMA contraseña y se sube todo.
  if (CFG.soloLectura) return null; // copia de prueba: no se crea ni se toca nada en el servidor
  let res; try { res = await fetch(CFG.server + '/meta', {cache: 'no-store'}); } catch (e) { return null; }
  if (res.status === 404) {
    const had = !!meta.rec; const rk = had ? null : newRecKey(); const rec = had ? meta.rec : await makeRec(rk, pw);
    let r; try { r = await fetch(CFG.server + '/meta', {method: 'PUT', headers: Object.assign({'content-type': 'application/json'}, CFG.setup ? {'x-setup-token': CFG.setup} : {}), body: JSON.stringify({salt: meta.salt, check: meta.check, auth: AUTH, rec})}); } catch (e) { return null; }
    if (!r.ok) { S.lastErr = 'alta ' + r.status; return null; }
    await DB.put('meta', Object.assign({}, meta, {rec}));
    for (const d of await DB.all('docs')) await DB.put('queue', {kind: 'doc', id: d.id, t: Date.now(), tries: 0});
    for (const b of await DB.all('blobs')) await DB.put('queue', {kind: 'blob', id: b.id, t: Date.now(), tries: 0});
    await countPending(); return rk;
  }
  if (res.ok) { const j = await res.json(); if (j.salt !== meta.salt) { S.lastErr = 'El servidor tiene otra cuenta'; toast('El servidor tiene otra cuenta distinta. No subí nada'); } }
  return null;
}
async function unlock(pwo) {
  const viaBio = typeof pwo === 'string'; const pw = viaBio ? pwo : $('#pw').value, err = $('#lockerr'); err.textContent = '';
  if (!pw) return;
  const btn = $('#unlock'); btn.disabled = true; btn.textContent = 'Descifrando...';
  let newRK = null;
  try {
    let meta = await DB.get('meta', 'main');
    if (meta) await checkPw(pw, meta);
    else {
      if (CFG.server) {
        let res;
        try { res = await fetch(CFG.server + '/meta'); } catch (e) { throw new Error('Sin internet. La primera vez necesito conexión para traer tus notas.'); }
        if (res.ok) { const j = await res.json(); meta = {k: 'main', salt: j.salt, check: j.check}; if (j.rec) meta.rec = j.rec; }
        else if (res.status !== 404) throw new Error('Servidor no disponible (' + res.status + ')');
      }
      if (meta) { await checkPw(pw, meta); await DB.put('meta', meta); }
      else {
        if ($('#pw2').classList.contains('hidden')) { $('#pw2').classList.remove('hidden'); $('#lockmsg').textContent = 'Primera vez: escribe tu contraseña de siempre (una sola) y repítela. Si la pierdes, las notas no se pueden recuperar.'; throw new Error('Repite la contraseña para crearla'); }
        if ($('#pw2').value !== pw) throw new Error('Las contraseñas no coinciden');
        if (pw.length < 8) throw new Error('Usa al menos 8 caracteres');
        const salt = crypto.getRandomValues(new Uint8Array(16)); const {key, auth} = await derive(pw, salt);
        KEY = key; AUTH = auth;
        const check = b64(await encBytes(te.encode('notas-ok')));
        meta = {k: 'main', salt: b64(salt), check}; if (CFG.server) { newRK = newRecKey(); meta.rec = await makeRec(newRK, pw); }
        if (CFG.server && !CFG.soloLectura) {
          let res; try { res = await fetch(CFG.server + '/meta', {method: 'PUT', headers: Object.assign({'content-type': 'application/json'}, CFG.setup ? {'x-setup-token': CFG.setup} : {}), body: JSON.stringify({salt: meta.salt, check, auth, rec: meta.rec})}); } catch (e) { KEY = null; throw new Error('Sin internet para crear la cuenta en el servidor'); }
          if (!res.ok) { KEY = null; throw new Error('Servidor rechazó la creación (' + res.status + ')'); }
        }
        await DB.put('meta', meta);
      }
    }
    $('#pw').value = ''; $('#pw2').value = '';
    await loadAllDocs();
    if (!localStorage.getItem('iconsV3')) { for (const d of [...S.docs.values()]) if (d.type === 'folder' && d.icon) { d.icon = ''; d.iconPicked = false; await saveDoc(d); } localStorage.setItem('iconsV3', '1'); }
    pullNeeded = true; await countPending(); show('folders');
    if (CFG.server && isOnline()) { try { const q = await DB.all('queue'); if (!q.length) await pull(); } catch (e) {} }
    if (![...S.docs.values()].some(d => d.type === 'folder' && !d.deleted)) await saveDoc({id: uid(), type: 'folder', name: 'Notas', icon: '', created: Date.now()});
    if (![...S.docs.values()].some(d => d.type === 'note' && !d.deleted)) { try { await sembrarDemo(); } catch (e) { console.warn('demo', e); } }
    if (CFG.server && isOnline() && meta && !newRK) { try { newRK = await ensureServerAccount(pw, meta); } catch (e) {} }
    localStorage.removeItem('manualLock'); if (remOk() && !remOn() && !localStorage.getItem('remNo')) { try { AndroidBridge.remSave(pw); } catch (e) {} }
    renderFolders(); kick(); processInbox(); setTimeout(txKick, 1200); setTimeout(txImportarPrueba, 2200);
    if (newRK) { try { localStorage.setItem('recPend', b64(await encBytes(te.encode(newRK)))); } catch (e) {} await showRecKey(newRK); }
    else { const rp = localStorage.getItem('recPend'); if (rp) { try { await showRecKey(td.decode(await decBytes(unb64(rp)))); } catch (e) {} } else { const m1 = await DB.get('meta', 'main'); if (CFG.server && m1 && !m1.rec) { try { await createRecovery(pw, true); } catch (e) {} } } }
    if (!viaBio) offerBio(pw);
  } catch (e) { err.textContent = e.message; }
  finally { btn.disabled = false; btn.textContent = 'Desbloquear'; }
}

/* ---------- Exportar todas las notas en un solo archivo ---------- */
/* Un .md con todas las notas: titulo, carpeta y fecha, y el texto de cada una.
   Las carpetas con clave propia no entran: sin su clave no se pueden leer. */
function markdownDeTodo() {
  const nombres = new Map();
  [...S.docs.values()].filter(d => d.type === 'folder').forEach(f => nombres.set(f.id, f.name || 'Carpeta'));
  const notas = [...S.docs.values()]
    .filter(d => d.type === 'note' && !d.deleted && !d._lk)
    .sort((a, b) => String(nombres.get(a.folder) || 'zz').localeCompare(String(nombres.get(b.folder) || 'zz')) || (b.updated - a.updated));
  const out = ['# Notas', '', 'Exportado el ' + new Date().toLocaleString('es') + ' · ' + notas.length + (notas.length === 1 ? ' nota' : ' notas')];
  for (const n of notas) {
    out.push('', '---', '', '## ' + (n.title || 'Sin título'), '', '*' + (nombres.get(n.folder) || 'Sin carpeta') + ' · ' + fechaCorta(n.updated || n.created || Date.now()) + '*');
    const t = noteBodyText(n);
    if (t) out.push('', t);
  }
  return out.join('\n') + '\n';
}
function exportarTodas() {
  const notas = [...S.docs.values()].filter(d => d.type === 'note' && !d.deleted && !d._lk);
  if (!notas.length) { toast('No hay notas que exportar'); return; }
  const nombre = 'notas-' + new Date().toISOString().slice(0, 10) + '.md';
  let ok = false;
  try {
    if (window.AndroidBridge && AndroidBridge.saveFile) ok = AndroidBridge.saveFile(nombre, 'text/markdown', b64(te.encode(markdownDeTodo())));
  } catch (e) { ok = false; }
  toast(ok ? 'Guardado en Descargas: ' + nombre : 'No se pudo guardar el archivo');
}
/* ---------- Compartir desde Notas hacia otras apps ---------- */
function noteBodyText(n) {
  const body = new DOMParser().parseFromString('<body>' + (n.html || '') + '</body>', 'text/html').body;
  body.querySelectorAll('.imgb,.audio,.filec,[data-blob]').forEach(e => e.remove());
  body.querySelectorAll('a[href]').forEach(x => { const h = x.getAttribute('href'); if (!x.textContent.includes(h)) x.append(' (' + h + ')'); });
  body.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
  body.querySelectorAll('div,p,li,h1,h2,h3,tr,blockquote').forEach(e => e.append('\n'));
  return body.textContent.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const EXTM = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'application/pdf': 'pdf', 'text/plain': 'txt'};
function toastLong(t, ms) { toast(t); clearTimeout(toast.t); toast.t = setTimeout(() => $('#toast').classList.add('hidden'), ms); }
function sheet(title, lines, buttons) {
  document.querySelectorAll('.sheet2').forEach(e => e.remove());
  const w = document.createElement('div'); w.className = 'sheet2'; const bx = document.createElement('div'); bx.className = 'box2';
  bx.innerHTML = '<p class="t2">' + esc(title) + '</p>' + (lines || []).map(l => '<p class="l2">' + esc(l) + '</p>').join('');
  const row = document.createElement('div'); row.className = 'row2b';
  (buttons || [['Cerrar']]).forEach((bt, i) => { const b = document.createElement('button'); b.id = 'sheetb' + i; b.textContent = bt[0]; b.className = i === 0 ? 'pri' : 'link'; b.onclick = () => { w.remove(); if (bt[1]) bt[1](); }; row.appendChild(b); });
  bx.appendChild(row); w.appendChild(bx); document.body.appendChild(w); return w;
}
function shareReport(r, n) {
  r = String(r); try { localStorage.setItem('shareDiag', new Date().toLocaleString('es') + ' · ' + r); } catch (e) {}
  if (r === 'true' || r === '') return;
  if (r.startsWith('ERR|')) { sheet('No se pudo compartir', [r.slice(4), 'Toca Copiar diagnóstico y pégaselo a Instinct.'], [['Cerrar'], ['Copiar diagnóstico', () => { try { AndroidBridge.copyText(r); } catch (e) {} toast('Copiado'); }]]); return; }
}
window.shareErr = m => { try { localStorage.setItem('shareDiag', new Date().toLocaleString('es') + ' · Android no abrió Compartir: ' + m); } catch (e) {} sheet('Android no abrió Compartir', [m], [['Cerrar']]); };
/* ---------- Compartir la nota entera (PDF) ---------- */
/* @pdf-core-start */
function lumOf(c) {
  let r, g, b;
  const h = /^#?([0-9a-f]{6})$/i.exec(String(c || ''));
  const m = /(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(String(c || ''));
  if (h) { const v = h[1]; r = parseInt(v.slice(0, 2), 16); g = parseInt(v.slice(2, 4), 16); b = parseInt(v.slice(4, 6), 16); }
  else if (m) { r = +m[1]; g = +m[2]; b = +m[3]; }
  else return 0.5;
  const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrastOf(a, b) { const la = lumOf(a), lb = lumOf(b); const hi = Math.max(la, lb), lo = Math.min(la, lb); return (hi + 0.05) / (lo + 0.05); }
function inkOn(bg) { return contrastOf('#1c1c1e', bg) >= contrastOf('#f5f5f7', bg) ? '#1c1c1e' : '#f5f5f7'; }
const PDF_W = 780, PDF_M = 42, PDF_H = 1103, PDF_S = 2, PDF_FAM = 'Inter, system-ui, sans-serif';
const PDF_FS = { 1: 26, 2: 22, 3: 19, 4: 16.5 };
const pdfFont = (sz, b, i) => (i ? 'italic ' : '') + (b ? '700 ' : '400 ') + sz + 'px ' + PDF_FAM;
function pdfMediaOf(el) {
  if (!el || el.nodeType !== 1) return null;
  if (el.classList && (el.classList.contains('imgb') || el.classList.contains('audio') || el.classList.contains('filec'))) return el;
  return el.tagName === 'IMG' ? (el.closest('.imgb') || el) : null;
}
function pdfMediaOp(el) {
  if (el.classList.contains('imgb') || el.tagName === 'IMG') return { k: 'img', id: el.dataset.blob || '' };
  if (el.classList.contains('audio')) { const d = +el.dataset.dur || 0; return { k: 'note', text: 'Nota de voz' + (d ? ' (' + Math.floor(d / 60) + ':' + String(Math.round(d % 60)).padStart(2, '0') + ')' : '') + ' · no cabe en el PDF' }; }
  return { k: 'note', text: 'Archivo: ' + (el.dataset.name || 'adjunto') + ' · no cabe en el PDF' };
}
function pdfOpsOf(body) {
  const ops = [];
  const pushRuns = runs => { const r = runs.filter(x => x.br || (x.t && x.t.trim())); if (r.length) ops.push({ k: 'p', runs: r }); };
  function walkInline(parent, st, runs) {
    for (const n of parent.childNodes) {
      if (n.nodeType === 3) { const t = n.nodeValue.replace(/\s+/g, ' '); if (t) runs.push(Object.assign({ t }, st)); continue; }
      if (n.nodeType !== 1) continue;
      const med = pdfMediaOf(n);
      if (med) { pushRuns(runs.slice()); runs.length = 0; ops.push(pdfMediaOp(med)); continue; }
      const s = Object.assign({}, st), tg = n.tagName;
      if (tg === 'B' || tg === 'STRONG') s.b = 1;
      if (tg === 'I' || tg === 'EM') s.i = 1;
      if (tg === 'U') s.u = 1;
      if (tg === 'A' && n.getAttribute('href')) s.link = n.getAttribute('href');
      if (tg === 'BR') { runs.push({ br: 1 }); continue; }
      const sty = n.getAttribute('style') || '';
      const mc = sty.match(/(?:^|;)\s*color:\s*([^;]+)/); if (mc) s.c = mc[1].trim();
      const mb = sty.match(/(?:^|;)\s*background(?:-color)?:\s*([^;]+)/); if (mb && !/transparent|revert|initial|none/i.test(mb[1])) s.hl = mb[1].trim();
      if (tg === 'FONT') { const fc = n.getAttribute('color'); if (fc) s.c = fc; }
      walkInline(n, s, runs);
    }
  }
  for (const el of body.childNodes) {
    if (el.nodeType === 3) { const r0 = []; if (el.nodeValue && el.nodeValue.trim()) { r0.push({ t: el.nodeValue.replace(/\s+/g, ' ') }); pushRuns(r0); } continue; }
    if (el.nodeType !== 1) continue;
    const med = pdfMediaOf(el);
    if (med) { ops.push(pdfMediaOp(med)); continue; }
    const tg = el.tagName;
    if (/^H[1-3]$/.test(tg)) { const t = (el.textContent || '').trim(); if (t) ops.push({ k: 'h', lvl: +tg[1], text: t }); continue; }
    if (tg === 'UL' || tg === 'OL') {
      let i = 0;
      for (const li of el.children) { i++; const r = []; walkInline(li, {}, r); const rr = r.filter(x => x.br || (x.t && x.t.trim())); if (rr.length) ops.push({ k: 'li', bullet: tg === 'OL' ? i + '.' : '•', runs: rr }); }
      continue;
    }
    if (tg === 'HR') { ops.push({ k: 'hr' }); continue; }
    if (tg === 'BLOCKQUOTE') { const r = []; walkInline(el, {}, r); const rr = r.filter(x => x.br || (x.t && x.t.trim())); if (rr.length) ops.push({ k: 'p', runs: rr, ind: 18 }); continue; }
    const r = []; walkInline(el, {}, r); pushRuns(r);
  }
  return ops;
}
async function pdfPages(html, getImage, onProgress) {
  try { await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]); } catch (e) {}
  await new Promise(r => setTimeout(r, 30));
  const body = new DOMParser().parseFromString('<body>' + (html || '') + '</body>', 'text/html').body;
  const ops = pdfOpsOf(body);
  const imgs = {};
  for (const op of ops) if (op.k === 'img' && op.id && !(op.id in imgs)) { try { imgs[op.id] = await getImage(op.id); } catch (e) { imgs[op.id] = null; } }
  const jpegs = [];
  let cv = null, cx = null, y = 0, total = 0;
  const newPage = () => { cv = document.createElement('canvas'); cv.width = Math.round(PDF_W * PDF_S); cv.height = Math.round(PDF_H * PDF_S); cx = cv.getContext('2d'); cx.setTransform(PDF_S, 0, 0, PDF_S, 0, 0); cx.fillStyle = '#fff'; cx.fillRect(0, 0, PDF_W, PDF_H); cx.textBaseline = 'alphabetic'; y = PDF_M; };
  const endPage = async (trim) => {
    if (!cv) return;
    let c = cv;
    const used = Math.min(PDF_H, Math.round(y + PDF_M * 0.5));
    if (trim && used < PDF_H) { const c2 = document.createElement('canvas'); c2.width = cv.width; c2.height = Math.max(1, Math.round(used * PDF_S)); c2.getContext('2d').drawImage(cv, 0, 0); c = c2; }
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    total += bytes.length;
    jpegs.push({ jpeg: bytes, w: c.width, h: c.height });
    cv = null; cx = null;
    if (onProgress) onProgress(jpegs.length, total);
  };
  const need = async (h) => { if (y + h > PDF_H - PDF_M) { await endPage(false); newPage(); } };
  newPage();
  function flushLine(line, size, lh, ind, bullet) {
    let x = PDF_M + ind;
    if (bullet) { cx.font = pdfFont(size); cx.fillStyle = '#111'; cx.fillText(bullet, PDF_M + ind - 20, y + lh * 0.72); }
    for (const r of line) { cx.font = pdfFont(size, r.b, r.i); const w = cx.measureText(r.t).width; if (r.hl) { cx.fillStyle = r.hl; cx.fillRect(x, y + size * 0.14, w, size * 1.34); } x += w; }
    x = PDF_M + ind;
    for (const r of line) {
      cx.font = pdfFont(size, r.b, r.i);
      cx.fillStyle = r.link ? '#1a56db' : (r.hl ? ((r.c && contrastOf(r.c, r.hl) >= 4.5) ? r.c : inkOn(r.hl)) : (r.c || '#111'));
      cx.fillText(r.t, x, y + lh * 0.72);
      const w = cx.measureText(r.t).width;
      if (r.u || r.link) { cx.strokeStyle = cx.fillStyle; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(x, y + lh * 0.72 + 3); cx.lineTo(x + w, y + lh * 0.72 + 3); cx.stroke(); }
      x += w;
    }
  }
  async function drawPara(runs, opt) {
    const size = opt.size || PDF_FS[4], lh = size * 1.6, ind = opt.indent || 0, maxW = PDF_W - 2 * PDF_M - ind;
    let line = [], lw = 0, bullet = opt.bullet || '';
    const flush = async () => { await need(lh); flushLine(line, size, lh, ind, bullet); bullet = ''; y += lh; line = []; lw = 0; };
    for (const r of runs) {
      if (r.br) { await flush(); continue; }
      cx.font = pdfFont(size, r.b, r.i);
      for (const w of r.t.split(/(\s+)/).filter(x => x !== '')) {
        const ww = cx.measureText(w).width, space = /^\s+$/.test(w);
        if (lw + ww > maxW && lw > 0) { if (space) { await flush(); continue; } await flush(); }
        if (space && !line.length) continue;
        const last = line[line.length - 1];
        if (last && last.b === r.b && last.i === r.i && last.c === r.c && last.hl === r.hl && last.u === r.u && last.link === r.link) last.t += w;
        else line.push({ t: w, b: r.b, i: r.i, c: r.c, hl: r.hl, u: r.u, link: r.link });
        lw += ww;
      }
    }
    await flush();
  }
  for (const op of ops) {
    if (op.k === 'h') {
      const size = PDF_FS[op.lvl] || 22;
      y += size * 0.55;
      await need(size * 1.6);
      cx.font = pdfFont(size, 1); cx.fillStyle = '#111';
      cx.fillText(op.text, PDF_M, y + size * 0.85);
      y += size * 1.55;
    } else if (op.k === 'li') {
      y += 3;
      await drawPara(op.runs, { size: PDF_FS[4], indent: 24, bullet: op.bullet });
    } else if (op.k === 'p') {
      y += 4;
      await drawPara(op.runs, { size: PDF_FS[4], indent: op.ind || 0 });
      y += 10;
    } else if (op.k === 'hr') {
      await need(18); y += 8; cx.strokeStyle = '#d5d5d5'; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(PDF_M, y); cx.lineTo(PDF_W - PDF_M, y); cx.stroke(); y += 10;
    } else if (op.k === 'note') {
      await need(30); y += 4;
      cx.font = pdfFont(13.5); cx.fillStyle = '#666';
      cx.fillText('[' + op.text + ']', PDF_M, y + 14); y += 26;
    } else if (op.k === 'img') {
      const im = imgs[op.id];
      const maxW = PDF_W - 2 * PDF_M;
      if (!im || !im.width) { await need(26); y += 4; cx.font = pdfFont(13.5); cx.fillStyle = '#999'; cx.fillText('[Foto no descargada en este teléfono]', PDF_M, y + 14); y += 24; continue; }
      let w = Math.min(maxW, im.width), h = im.height * (w / im.width);
      const maxH = PDF_H * 0.62; if (h > maxH) { h = maxH; w = im.width * (h / im.height); }
      await need(h + 18); y += 8; cx.drawImage(im, PDF_M, y, w, h); y += h + 14;
    }
  }
  await endPage(true);
  return jpegs;
}
function pdfFromJpegs(imgs) {
  const enc = new TextEncoder(); const chunks = []; let len = 0;
  const push = x => { if (typeof x === 'string') x = enc.encode(x); chunks.push(x); len += x.length; };
  const offs = []; const obj = (i, parts) => { offs[i] = len; push(i + ' 0 obj\n'); for (const p of parts) push(p); push('\nendobj\n'); };
  const N = imgs.length, pw = 595.28, ph = 841.89;
  const imgIds = [], contentIds = [], pageIds = [];
  for (let i = 0; i < N; i++) { imgIds.push(3 + i * 3); contentIds.push(4 + i * 3); pageIds.push(5 + i * 3); }
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, ['<< /Type /Pages /Count ' + N + ' /Kids [' + pageIds.map(x => x + ' 0 R').join(' ') + '] >>']);
  for (let i = 0; i < N; i++) {
    const p = imgs[i];
    obj(imgIds[i], ['<< /Type /XObject /Subtype /Image /Width ' + p.w + ' /Height ' + p.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.jpeg.length + ' >>\nstream\n', p.jpeg, '\nendstream']);
    const dw = pw, dh = pw * (p.h / p.w), dx = 0, dy = ph - dh;
    const cs = 'q ' + dw.toFixed(2) + ' 0 0 ' + dh.toFixed(2) + ' ' + dx.toFixed(2) + ' ' + dy.toFixed(2) + ' cm /Im' + i + ' Do Q';
    obj(contentIds[i], ['<< /Length ' + cs.length + ' >>\nstream\n' + cs + '\nendstream']);
    obj(pageIds[i], ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw + ' ' + ph + '] /Resources << /XObject << /Im' + i + ' ' + imgIds[i] + ' 0 R >> >> /Contents ' + contentIds[i] + ' 0 R >>']);
  }
  const head = enc.encode('%PDF-1.4\n'); const xrefAt = head.length + len; const maxObj = 2 + 3 * N;
  let xref = 'xref\n0 ' + (maxObj + 1) + '\n0000000000 65535 f \n';
  for (let i = 1; i <= maxObj; i++) xref += String(head.length + offs[i]).padStart(10, '0') + ' 00000 n \n';
  xref += 'trailer\n<< /Size ' + (maxObj + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF';
  const tail = enc.encode(xref);
  const out = new Uint8Array(head.length + len + tail.length);
  out.set(head, 0); let o = head.length;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  out.set(tail, o);
  return out;
}
/* @pdf-core-end */
function pdfSafeName(t) {
  const s = String(t || 'Nota').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return (s || 'Nota') + '.pdf';
}
async function collectShareAttachments(n) {
  const files = [], seen = new Set();
  let missing = 0, total = 0, imgs = 0, audios = 0, others = 0, k = 0;
  const holder = new DOMParser().parseFromString('<body>' + (n.html || '') + '</body>', 'text/html').body;
  for (const el of holder.querySelectorAll('[data-blob]')) {
    const bid = el.dataset.blob; if (seen.has(bid)) continue; seen.add(bid);
    const b = await loadBlob(bid); if (!b) { missing++; continue; }
    total += b.bytes.length; k++;
    const mime = (b.mime || 'application/octet-stream').split(';')[0];
    let name = (el.dataset.name || b.name || '').replace(/[^\w.\- ]/g, '_').trim();
    if (!name || name === 'nota-de-voz') name = (mime.startsWith('audio') ? 'audio-' : mime.startsWith('image') ? 'foto-' : 'archivo-') + k + '.' + (EXTM[mime] || 'bin');
    if (files.some(f => f.n === name)) name = k + '-' + name;
    if (mime.startsWith('image/')) imgs++; else if (mime.startsWith('audio/')) audios++; else others++;
    files.push({ n: name, m: mime, d: b64(b.bytes), bytes: b.bytes, id: bid });
  }
  return { files, missing, total, imgs, audios, others };
}
async function shareNotePdf(n, t, att, withExtras) {
  if (att.total > 30 * 1024 * 1024) { toast('Los adjuntos pesan demasiado para preparar el PDF'); return; }
  toast('Preparando el PDF…');
  const urls = [];
  const getImage = async (id) => {
    const b = await loadBlob(id); if (!b) return null;
    const url = URL.createObjectURL(new Blob([b.bytes], { type: b.mime || 'image/jpeg' }));
    urls.push(url);
    const im = new Image(); im.src = url;
    await new Promise(r => { im.onload = r; im.onerror = r; setTimeout(r, 8000); });
    return im.width ? im : null;
  };
  let bytes = null;
  try {
    const pages = await pdfPages(n.html, getImage);
    bytes = pdfFromJpegs(pages);
  } catch (e) {
    urls.forEach(u => { try { URL.revokeObjectURL(u); } catch (x) {} });
    sheet('No se pudo preparar el PDF', [String(e && e.message || e), 'Puedes compartir el texto y las fotos por separado.'], [['Cerrar'], ['Texto y fotos por separado', () => shareNoteAttachments(t, noteShareText(n, t), att)]]);
    return;
  }
  urls.forEach(u => { try { URL.revokeObjectURL(u); } catch (x) {} });
  if (!bytes || bytes.length < 800) { toast('El PDF salió vacío'); return; }
  if (bytes.length > 24 * 1024 * 1024) { toast('El PDF es demasiado grande para compartirlo'); return; }
  const name = pdfSafeName(t);
  let r = '';
  try { r = AndroidBridge.shareOut(t, '', JSON.stringify([{ n: name, m: 'application/pdf', d: b64(bytes) }])); } catch (e) { r = 'ERR|' + e; }
  shareReport(r, 1);
  if (String(r).startsWith('ERR|')) return;
  if (withExtras && att.files.some(f => !f.m.startsWith('image/'))) {
    const extra = att.files.filter(f => !f.m.startsWith('image/')).map(f => ({ n: f.n, m: f.m, d: f.d }));
    sheet('El PDF ya salió', ['El audio o los archivos no caben dentro del PDF.', 'Toca aquí para mandarlos aparte.'], [['Mandar el resto aparte', () => { let rr = ''; try { rr = AndroidBridge.shareOut(t, '', JSON.stringify(extra)); } catch (e) { rr = 'ERR|' + e; } shareReport(rr, extra.length); }], ['Ya está']]);
  }
}
function noteShareText(n, t) {
  const body = noteBodyText(n);
  let text = body ? t + '\n\n' + body : t;
  const onlyUrl = (body || '').match(/^(https?:\/\/\S+)$/); if (onlyUrl) text = onlyUrl[1];
  return text;
}
function shareNoteAttachments(t, text, att) {
  const files = att.files.map(f => ({ n: f.n, m: f.m, d: f.d }));
  const go = () => { let r = ''; try { r = AndroidBridge.shareOut(t, text, JSON.stringify(files)); } catch (e) { r = 'ERR|' + e; } shareReport(r, files.length); };
  if (files.length) sheet('Se compartirán ' + files.length + (files.length > 1 ? ' archivos' : ' archivo'), files.map(f => f.n + ' · ' + f.m + ' · ' + dlSize(Math.floor(f.d.length * 0.75))), [['Abrir Compartir', go], ['Cancelar']]);
  else go();
}
async function shareNote(id) {
  const n = S.docs.get(id); if (!n) return;
  if (n._lk) { toast('Abre la carpeta con su clave para compartir'); return; }
  if (S.cur && S.cur.id === id) await flushSave();
  const t = (n.title || '').trim() || 'Nota';
  const text = noteShareText(n, t);
  const att = await collectShareAttachments(n);
  const warn = () => {
    if (localStorage.getItem('shareWarn')) return true;
    if (!confirm('Al compartir, el contenido sale SIN cifrar hacia la app que elijas. ¿Continuar?')) return false;
    localStorage.setItem('shareWarn', '1'); return true;
  };
  if (!att.files.length) {
    if (att.missing && !confirm(att.missing + (att.missing > 1 ? ' adjuntos no están descargados' : ' adjunto no está descargado') + ' en este teléfono (falta internet o aún no sube). Se compartirá solo el texto. ¿Compartir igual?')) return;
    if (!warn()) return; shareNoteAttachments(t, text, att); return;
  }
  if (!window.AndroidBridge || !AndroidBridge.shareOut) { if (!warn()) return; shareNoteAttachments(t, text, att); return; }
  const pdfOk = att.imgs > 0 || att.audios > 0;
  const lines = [];
  const parts = [];
  if (att.imgs) parts.push(att.imgs + (att.imgs > 1 ? ' fotos' : ' foto'));
  if (att.audios) parts.push(att.audios + (att.audios > 1 ? ' audios' : ' audio'));
  if (att.others) parts.push(att.others + (att.others > 1 ? ' archivos' : ' archivo'));
  if (parts.length) lines.push('Esta nota lleva ' + parts.join(', ') + '.');
  if (att.missing) lines.push(att.missing + (att.missing > 1 ? ' adjuntos no están descargados' : ' adjunto no está descargado') + ' en este teléfono: el PDF saldrá sin ' + (att.missing > 1 ? 'ellos' : 'él') + '.');
  if (pdfOk && (att.audios || att.others)) lines.push('El audio o los archivos no caben dentro del PDF: se mandan aparte.');
  const buttons = [];
  if (pdfOk) buttons.push(['Compartir la nota entera (PDF)', async () => {
    if (!warn()) return;
    if (att.audios || att.others) {
      sheet('El PDF va sin lo que no cabe', ['El PDF lleva el texto y las fotos.', 'El audio o los archivos no caben dentro: se mandan aparte.'], [['Mandar el PDF y luego el resto', () => shareNotePdf(n, t, att, true)], ['Solo el PDF', () => shareNotePdf(n, t, att, false)], ['Cancelar']]);
    } else await shareNotePdf(n, t, att, false);
  }]);
  buttons.push(['Texto y fotos por separado', () => { if (!warn()) return; shareNoteAttachments(t, text, att); }]);
  buttons.push(['Cancelar']);
  sheet('Compartir la nota', lines, buttons);
}

async function shareFolder(id) {
  const isAll = id === 'all';
  const f = isAll ? { name: 'Todas las notas' } : S.docs.get(id);
  if (!f || (!isAll && f.type !== 'folder')) return;
  const all = isAll ? notesIn('all') : subtreeNotes(id);
  const notes = all.filter(n => !n._lk);
  const locked = all.length - notes.length;
  if (!notes.length) { toast(locked ? 'Las notas de esta carpeta están bloqueadas' : 'Esta carpeta no tiene notas para compartir'); return; }
  const subs = [];
  if (!isAll) { const walk = x => { for (const k of childFolders(x)) { subs.push(k); walk(k.id); } }; walk(id); }
  const lines = [notes.length + (notes.length === 1 ? ' nota' : ' notas') + (subs.length ? ', con ' + subs.length + (subs.length === 1 ? ' subcarpeta' : ' subcarpetas') : '') + '.'];
  if (locked) lines.push(locked + (locked === 1 ? ' nota bloqueada se queda fuera' : ' notas bloqueadas se quedan fuera') + '.');
  if (notes.length > 40) lines.push('Son muchas: el PDF puede tardar un poco.');
  const warn = () => {
    if (localStorage.getItem('shareWarn')) return true;
    if (!confirm('Al compartir, el contenido sale SIN cifrar hacia la app que elijas. ¿Continuar?')) return false;
    localStorage.setItem('shareWarn', '1'); return true;
  };
  const title = f.name || 'Carpeta';
  const textOf = () => notes.map(n => ((n.title || '').trim() || 'Sin título') + '\n\n' + noteBodyText(n)).join('\n\n———\n\n');
  const shareText = () => { if (!warn()) return; let r = ''; try { r = AndroidBridge.shareOut(title, textOf(), '[]'); } catch (e) { r = 'ERR|' + e; } shareReport(r, 1); };
  const sharePdf = async () => {
    if (!warn()) return;
    toast('Preparando el PDF de la carpeta…');
    const urls = [];
    const getImage = async (bid) => {
      const b = await loadBlob(bid); if (!b) return null;
      const url = URL.createObjectURL(new Blob([b.bytes], { type: b.mime || 'image/jpeg' })); urls.push(url);
      const im = new Image(); im.src = url;
      await new Promise(r => { im.onload = r; im.onerror = r; setTimeout(r, 8000); });
      return im.width ? im : null;
    };
    let bytes = null;
    try {
      const html = notes.map(n => '<h1>' + esc((n.title || '').trim() || 'Sin título') + '</h1>' + (n.html || '') + '<hr>').join('');
      bytes = pdfFromJpegs(await pdfPages(html, getImage));
    } catch (e) {
      urls.forEach(u => { try { URL.revokeObjectURL(u); } catch (x) {} });
      sheet('No se pudo preparar el PDF', [String(e && e.message || e)], [['Cerrar'], ['Compartir solo el texto', shareText]]);
      return;
    }
    urls.forEach(u => { try { URL.revokeObjectURL(u); } catch (x) {} });
    if (!bytes || bytes.length < 800) { toast('El PDF salió vacío'); return; }
    if (bytes.length > 24 * 1024 * 1024) { toast('El PDF es demasiado grande para compartirlo'); return; }
    let r = '';
    try { r = AndroidBridge.shareOut(title, '', JSON.stringify([{ n: pdfSafeName(title), m: 'application/pdf', d: b64(bytes) }])); } catch (e) { r = 'ERR|' + e; }
    shareReport(r, 1);
  };
  sheet('Compartir la carpeta', lines, [['Compartir la carpeta (PDF)', sharePdf], ['Solo el texto', shareText], ['Cancelar']]);
}

/* ---------- v66: un enlace se ve como tarjeta ---------- */
/* El enlace de un video ya no sale como un renglon de texto azul: sale la miniatura,
   el nombre arriba y la direccion debajo. La tarjeta guarda el nombre que se le ponga. */
function ytId(u) { const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{6,})/i.exec(u || ''); return m ? m[1] : ''; }
function vimeoId(u) { const m = /vimeo\.com\/(?:video\/)?(\d{5,})/i.exec(u || ''); return m ? m[1] : ''; }
function linkThumb(u) {
  const y = ytId(u); if (y) return 'https://i.ytimg.com/vi/' + y + '/hqdefault.jpg';
  const v = vimeoId(u); if (v) return 'https://vumbnail.com/' + v + '.jpg';
  return '';
}
function unesc(t) { return String(t || '').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); }
function linkHost(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
function linkCardHtml(u, nombre) {
  const nm = String(nombre || '').trim() || linkHost(u) || u;
  const th = linkThumb(u);
  const host = linkHost(u);
  const ico = (!th && host) ? '<img class="ic" src="https://' + esc(host) + '/favicon.ico" alt="">' : '';
  return '<div class="lnkc" data-url="' + esc(u) + '" data-name="' + esc(nm) + '"><a href="' + esc(u) + '">' +
    (th ? '<img class="th" src="' + esc(th) + '" alt="">' : '') +
    '<span class="tx">' + ico + '<b>' + esc(nm) + '</b><span class="url">' + esc(u) + '</span></span></a></div>';
}

/* Lo que la pagina declara para compartir: lo lee el lado nativo, en el dominio del enlace
   y una sola vez. Si no contesta, no hay red o no declara nada, la tarjeta se queda con el
   dominio y su icono, y el enlace se guarda igual. */
function fillCard(el) {
  try {
    if (!el || !el.classList || !el.classList.contains('lnkc')) return false;
    if (el.dataset.got === '1') return false;
    const u = el.dataset.url; if (!u) return false;
    if (!(window.AndroidBridge && AndroidBridge.linkMeta)) return false;
    /* Sin la comprobacion de red del navegador: la hace el lado nativo, que ya
       tiene sus tiempos de espera. El WebView a veces dice que no hay red con
       datos y dejaba la tarjeta sin titulo. */
    let j = {}; try { j = JSON.parse(AndroidBridge.linkMeta(u) || '{}'); } catch (e) { return false; }
    const b = el.querySelector('.tx b');
    const nom = (el.dataset.name || '').trim();
    const generico = !nom || nom === u || nom === linkHost(u);
    let algo = false;
    if (j && j.title && String(j.title).trim() && generico) {
      el.dataset.name = unesc(String(j.title).trim()).slice(0, 120);
      if (b) b.textContent = el.dataset.name;
      algo = true;
    }
    /* Si la pagina no declara titulo, el nombre del sitio sirve mejor que el dominio. */
    if (!algo && j && j.site && String(j.site).trim() && generico) {
      el.dataset.name = unesc(String(j.site).trim()).slice(0, 120);
      if (b) b.textContent = el.dataset.name;
      algo = true;
    }
    const im = j && j.image ? String(j.image).trim() : '';
    if (im) {
      let abs = ''; try { abs = new URL(im, u).href; } catch (e) { abs = ''; }
      if (/^https?:\/\//i.test(abs)) {
        let img = el.querySelector('img.th');
        if (!img) {
          img = document.createElement('img'); img.className = 'th'; img.alt = '';
          const ic = el.querySelector('img.ic'); if (ic) ic.remove();
          const a = el.querySelector('a'); if (a) a.insertBefore(img, a.firstChild);
        }
        if (img.getAttribute('src') !== abs) img.src = abs;
        algo = true;
      }
    }
    if (algo) el.dataset.got = '1';
    return algo;
  } catch (e) { return false; }
}
/* La tarjeta armada fuera de la nota (lo que llega compartido) ya sale con lo que la pagina diga. */
function cardHtml(u, nombre) {
  const d = document.createElement('div'); d.innerHTML = linkCardHtml(u, nombre);
  fillCard(d.firstChild);
  return d.innerHTML;
}
/* ---------- Compartir a Notas (buzón cifrado, solo APK) ---------- */
let inboxBusy = false;
async function shareKeyPair() {
  let sk = await DB.get('meta', 'sharekey'), priv = null;
  if (sk) { try { priv = await crypto.subtle.importKey('pkcs8', await decBytes(sk.enc), {name: 'RSA-OAEP', hash: 'SHA-256'}, false, ['decrypt']); } catch (e) { sk = null; } }
  if (!sk) {
    const kp = await crypto.subtle.generateKey({name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['encrypt', 'decrypt']);
    const pub = b64(new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey)));
    sk = {k: 'sharekey', pub, enc: await encBytes(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey)))}; await DB.put('meta', sk); priv = kp.privateKey;
  }
  return {pub: sk.pub, priv};
}
/* Lo que llega compartido: el enlace, el nombre que traiga y el texto que sobre. */
function parseShared(p) {
  const text = String(p.x || '');
  const m = text.match(/https?:\/\/\S+/);
  const url = m ? m[0].replace(/[),.;]+$/, '') : '';
  let nombre = String(p.t || '').trim();
  let resto = text;
  if (url) {
    resto = text.replace(m[0], '').replace(/[ \t]+/g, ' ').trim();
    if (!nombre) nombre = resto.split('\n')[0].trim();
    if (resto === nombre) resto = '';
  }
  return { url, nombre, resto };
}
async function addQuick(p) {
  let f = [...S.docs.values()].find(d => d.type === 'folder' && !d.deleted && !d.lk && d.name === 'Rápidas');
  if (!f) { f = {id: uid(), type: 'folder', name: 'Rápidas', icon: '', created: Date.now()}; await saveDoc(f); }
  const { url, nombre, resto } = parseShared(p);
  const host = url ? linkHost(url) : '';
  const title = (nombre || resto.split('\n')[0].slice(0, 80) || host || 'Compartido').slice(0, 120);
  const card = url ? cardHtml(url, nombre) : '';
  const html = card + (resto && resto !== title ? resto.split('\n').map(l => '<div>' + (esc(l) || '<br>') + '</div>').join('') : '') + '<div><br></div>';
  const n = {id: uid(), type: 'note', folder: f.id, title: title.slice(0, 120), html, created: p.ts || Date.now(), updated: Date.now(), shared: 1};
  await saveDoc(n);
}
async function quickFolder() {
  let f = [...S.docs.values()].find(d => d.type === 'folder' && !d.deleted && !d.lk && d.name === 'Rápidas');
  if (!f) { f = {id: uid(), type: 'folder', name: 'Rápidas', icon: '', created: Date.now()}; await saveDoc(f); }
  return f;
}
async function filesHtml(files) {
  let h = '';
  for (const f of files) {
    const bytes = unb64(f.d); const id = uid(); const name = String(f.n || 'archivo'); const mime = f.m || 'application/octet-stream';
    if (/^image\//.test(mime)) {
      let u8 = bytes, size = bytes.length;
      try { const {blob} = await shrinkImage(new File([bytes], name, {type: mime})); u8 = new Uint8Array(await blob.arrayBuffer()); size = u8.length; } catch (e) {}
      await saveBlob(id, u8, u8 === bytes ? mime : 'image/jpeg', name);
      h += `<div class="imgb" data-blob="${id}" data-name="${esc(name)}" data-size="${size}"><div class="cap2">${esc(name)} · ${dlSize(size)}</div></div>`;
    } else if (/^audio\//.test(mime)) {
      await saveBlob(id, bytes, mime, name);
      h += `<div class="audio" data-blob="${id}" data-name="${esc(name)}" data-size="${bytes.length}" data-dur="0" data-tx="pend"></div>`;
    } else {
      await saveBlob(id, bytes, mime, name);
      h += `<div class="filec" data-blob="${id}" data-name="${esc(name)}" data-size="${bytes.length}" data-mime="${esc(mime)}"><i></i><b>${esc(name)}</b><small>${dlSize(bytes.length)}</small></div>`;
    }
  }
  return h;
}
async function addIncoming(p, target) {
  const { url, nombre, resto } = parseShared(p);
  const files = p.f || [];
  const th = resto ? resto.split('\n').map(l => '<div>' + (esc(l) || '<br>') + '</div>').join('') : '';
  const card = url ? cardHtml(url, nombre) : '';
  const fh = await filesHtml(files);
  if (target) { const n = S.docs.get(target); if (!n) throw new Error('nota'); n.html = (n.html || '') + card + th + fh + '<div><br></div>'; n.updated = Date.now(); await saveDoc(n); return n; }
  const f = await quickFolder(); const first = files[0] ? String(files[0].n).replace(/\.[^.]+$/, '') : '';
  const title = ((nombre || (p.t && p.t.trim()) || resto.split('\n')[0].slice(0, 80) || first || 'Compartido')).slice(0, 120);
  const n = {id: uid(), type: 'note', folder: f.id, title, html: card + th + fh + '<div><br></div>', created: p.ts || Date.now(), updated: Date.now(), shared: 1};
  await saveDoc(n); return n;
}
let incomingOpen = false;
function askIncoming(list) {
  if (incomingOpen) return; incomingOpen = true;
  const total = list.reduce((a, it) => a + it.p.f.length, 0);
  const lines = list.flatMap(it => it.p.f.map(f => f.n + ' · ' + dlSize(Math.floor(f.d.length * 0.75)))).slice(0, 8);
  const finish = async (target) => {
    try { for (const it of list) { await addIncoming(it.p, target); AndroidBridge.inboxDel(it.n); } renderFolders(); if (S.view === 'list') renderList(); toast(total + (total > 1 ? ' archivos guardados' : ' archivo guardado') + (target ? ' en la nota' : ' en una nota nueva (Rápidas)')); }
    catch (e) { sheet('No se pudo guardar lo recibido', [String(e && e.message || e)], [['Cerrar']]); }
    incomingOpen = false;
  };
  const w = sheet('Recibido: ' + total + (total > 1 ? ' archivos' : ' archivo'), lines, [['Nota nueva', () => finish(null)], ['Añadir a una nota…', () => pick()], ['Más tarde', () => { incomingOpen = false; }]]);
  function pick() {
    const notes = () => [...S.docs.values()].filter(d => d.type === 'note' && !d.deleted && !d._lk).sort((a, b) => b.updated - a.updated);
    const w2 = sheet('Elige la nota', [], [['Cancelar', () => { incomingOpen = false; }]]); const bx = w2.querySelector('.box2');
    const inp = document.createElement('input'); inp.id = 'pickq'; inp.placeholder = 'Buscar nota'; inp.autocomplete = 'off'; const ul = document.createElement('div'); ul.className = 'pickl'; bx.insertBefore(inp, bx.querySelector('.row2b')); bx.insertBefore(ul, bx.querySelector('.row2b'));
    const draw = () => { const q = inp.value.trim().toLowerCase(); ul.innerHTML = ''; notes().filter(n => !q || (n.title || '').toLowerCase().includes(q)).slice(0, 30).forEach(n => { const b = document.createElement('button'); b.className = 'pickb'; b.dataset.n = n.id; b.textContent = n.title || 'Sin título'; b.onclick = () => { w2.remove(); finish(n.id); }; ul.appendChild(b); }); };
    inp.oninput = draw; draw();
  }
}
async function processInbox() {
  if (!KEY || inboxBusy || !window.AndroidBridge || !AndroidBridge.inboxList) return; inboxBusy = true;
  try {
    const {pub, priv} = await shareKeyPair(); try { AndroidBridge.sharePub(pub); } catch (e) {}
    let names = []; try { names = AndroidBridge.inboxNames ? JSON.parse(AndroidBridge.inboxNames()) : JSON.parse(AndroidBridge.inboxList()).map(x => x.n); } catch (e) {}
    let n = 0; const withFiles = [];
    for (const nm of names) {
      try {
        const d = AndroidBridge.inboxGet ? AndroidBridge.inboxGet(nm) : ''; if (!d) continue;
        const o = JSON.parse(d); const raw = await crypto.subtle.decrypt({name: 'RSA-OAEP'}, priv, unb64(o.k));
        const ak = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
        const pt = await crypto.subtle.decrypt({name: 'AES-GCM', iv: unb64(o.iv)}, ak, unb64(o.ct));
        const p = JSON.parse(td.decode(pt));
        if (p.f && p.f.length) { withFiles.push({n: nm, p}); continue; }
        await addQuick(p); AndroidBridge.inboxDel(nm); n++;
      } catch (e) { console.warn('buzón: elemento ilegible', nm); }
    }
    if (n) { if (S.view === 'folders') renderFolders(); if (S.view === 'list') renderList(); toast(n + (n > 1 ? ' elementos guardados' : ' elemento guardado') + ' en Rápidas'); }
    if (withFiles.length && !incomingOpen) askIncoming(withFiles);
  } catch (e) { console.warn('buzón', e); }
  inboxBusy = false;
}
/* ---------- Abrir directo (solo APK) ---------- */
const remOk = () => { try { return !!(window.AndroidBridge && AndroidBridge.remAvail && AndroidBridge.remAvail()); } catch (e) { return false; } };
const remOn = () => { try { return remOk() && AndroidBridge.remOn(); } catch (e) { return false; } };
/* ---------- Huella (solo APK) ---------- */
const hasBio = () => { try { return !!(window.AndroidBridge && AndroidBridge.bioAvailable && AndroidBridge.bioAvailable()); } catch (e) { return false; } };
const bioOn = () => { try { return hasBio() && AndroidBridge.bioEnrolled(); } catch (e) { return false; } };
function bioCall(fn, arg) { return new Promise(res => { window.bioResult = (ok, p) => res({ok, p}); try { if (arg === undefined) AndroidBridge[fn](); else AndroidBridge[fn](arg); } catch (e) { res({ok: false, p: 'error'}); } }); }
function bioUi() { $('#biobtn').classList.toggle('hidden', !hasBio()); $('#biobtn').textContent = bioOn() ? 'Huella: sí' : 'Huella: no'; }
async function offerBio(pw) {
  if (!hasBio() || bioOn() || localStorage.getItem('bioNo')) return;
  if (!confirm('¿Quieres entrar con tu huella la próxima vez? La contraseña seguirá funcionando siempre.')) { localStorage.setItem('bioNo', '1'); bioUi(); return; }
  const r = await bioCall('bioEnroll', pw); toast(r.ok ? 'Huella activada' : 'No se activó la huella'); bioUi();
}
async function bioLogin() {
  const r = await bioCall('bioUnlock'); const err = $('#lockerr');
  if (r.ok) { await unlock(r.p); }
  else if (r.p === 'invalid') { try { AndroidBridge.bioClear(); } catch (e) {} bioUi(); err.textContent = 'Tus huellas cambiaron. Entra con la contraseña y vuelve a activar la huella.'; }
  else if (r.p && r.p !== 'cancel') err.textContent = 'No se pudo leer la huella (' + r.p + '). Usa tu contraseña.';
}
/* ---------- Llave de recuperación ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function newRecKey() { const b = crypto.getRandomValues(new Uint8Array(20)); let bits = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); let s = ''; for (let i = 0; i < 160; i += 5) s += B32[parseInt(bits.slice(i, i + 5), 2)]; return s.match(/.{4}/g).join('-'); }
const normRec = s => String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
async function recAesKey(rk) { const h = await crypto.subtle.digest('SHA-256', te.encode('notas-rec-v1:' + normRec(rk))); return crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['encrypt', 'decrypt']); }
async function makeRec(rk, pw) { const key = await recAesKey(rk); const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, te.encode(JSON.stringify({pw})))); const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return b64(o); }
async function openRec(rk, rec) { try { if (normRec(rk).length !== 32) return null; return JSON.parse(td.decode(await decBytes(unb64(rec), await recAesKey(rk)))).pw; } catch (e) { return null; } }
function showRecKey(rk) {
  return new Promise(res => {
    $('#rkval').textContent = rk; $('#reckey').classList.remove('hidden'); let did = false; const mark = () => { did = true; $('#rkok').disabled = false; };
    $('#rkok').disabled = true;
    $('#rkcopy').onclick = () => { try { if (window.AndroidBridge && AndroidBridge.copyText) AndroidBridge.copyText(rk); else navigator.clipboard && navigator.clipboard.writeText(rk); } catch (e) {} toast('Llave copiada. Pégala en Proton'); mark(); };
    $('#rkfile').onclick = () => { let ok = false; try { if (window.AndroidBridge && AndroidBridge.saveFile) ok = AndroidBridge.saveFile('notas-llave-de-recuperacion.txt', 'text/plain', btoa('Llave de recuperación de Notas\n\n' + rk + '\n\nGuárdala en Proton y borra este archivo de Descargas.\n')); } catch (e) {} toast(ok ? 'Guardada en Descargas. Súbela a Proton y bórrala de aquí' : 'No se pudo guardar el archivo'); if (ok) mark(); };
    $('#rkok').onclick = () => { if (!did) return; if (!confirm('¿Ya la guardaste en Proton? No se vuelve a mostrar.')) return; $('#reckey').classList.add('hidden'); localStorage.removeItem('recPend'); $('#rkval').textContent = ''; res(); };
  });
}
async function createRecovery(pwArg, auto) {
  const meta = await DB.get('meta', 'main'); const say = t => { if (!auto) toast(t); };
  if (!auto && meta.rec && !confirm('Ya tienes una llave. Si creas otra, la anterior deja de servir. ¿Crear una nueva?')) return;
  const pw = pwArg || await dialog('Escribe tu contraseña para crear la llave', '', true); if (!pw) return;
  if (!auto) { try { await checkPw(pw, meta); } catch (e) { toast('Contraseña incorrecta'); return; } }
  const rk = newRecKey(); const rec = await makeRec(rk, pw);
  if (CFG.server) {
    if (!isOnline()) { say('Necesitas internet para guardar la llave en el servidor'); return; }
    let r; try { r = await net.fetch('/meta/update', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({rec})}); } catch (e) { say('No se pudo contactar al servidor'); return; }
    if (!r.ok) { say('El servidor aún no admite la llave (' + r.status + ')'); return; }
  }
  await DB.put('meta', Object.assign({}, meta, {rec}));
  try { localStorage.setItem('recPend', b64(await encBytes(te.encode(rk)))); } catch (e) {}
  await showRecKey(rk);
}
async function syncAllLocal() {
  // Antes de cambiar la contraseña: todo lo del servidor debe estar en el teléfono (si no, quedaría cifrado con la llave vieja).
  if (!CFG.server) return;
  await flushSave(); await kick(); if ((await DB.all('queue')).length) throw new Error('Espera a que termine de subir lo pendiente');
  await pull();
  const r = await net.fetch('/changes?since=0'); if (!r.ok) throw new Error('changes ' + r.status); const j = await r.json();
  for (const it of j.items) {
    if (it.kind === 'blob') { if (await DB.get('blobs', it.id)) continue; const b = await net.fetch('/blob/' + it.id); if (!b.ok) throw new Error('blob ' + b.status); const d = await b.json(); await DB.put('blobs', Object.assign({id: it.id, enc: unb64(d.data), mime: d.mime, name: d.name, ts: d.ts}, d.fk ? {fk: 1} : {})); }
    else { if (!(await DB.get('docs', it.id))) throw new Error('doc sin bajar'); }
  }
}
async function rekeyAll(n1, rk, opts = {}) {
  await flushSave(); await syncAllLocal();
  const meta0 = await DB.get('meta', 'main'); const oldKey = KEY, oldAuth = AUTH;
  const salt = crypto.getRandomValues(new Uint8Array(16)); const nk = await derive(n1, salt);
  const reenc = async o => { const pt = await decBytes(o, oldKey); const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, nk.key, pt)); const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out; };
  const docs = await DB.all('docs'), blobs = await DB.all('blobs'); const nd = [], nb = [];
  for (const r of docs) nd.push(Object.assign({}, r, {enc: await reenc(r.enc)}));
  for (const r of blobs) nb.push(Object.assign({}, r, {enc: await reenc(r.enc)}));
  const sk0 = await DB.get('meta', 'sharekey'); const nsk = sk0 ? Object.assign({}, sk0, {enc: await reenc(sk0.enc)}) : null;
  const iv = crypto.getRandomValues(new Uint8Array(12)); const chk = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, nk.key, te.encode('notas-ok'))); const co = new Uint8Array(12 + chk.length); co.set(iv); co.set(chk, 12);
  const nmeta = {k: 'main', salt: b64(salt), check: b64(co)}; if (rk) nmeta.rec = await makeRec(rk, n1); else if (opts.keepRec && meta0.rec) nmeta.rec = meta0.rec;
  let serverDone = false;
  if (CFG.server) {
    const r = await net.fetch('/meta/update', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({salt: nmeta.salt, check: nmeta.check, auth: nk.auth, rec: nmeta.rec || ''})});
    if (!r.ok) throw new Error('servidor ' + r.status); serverDone = true;
  }
  try {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('notas'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => { const t = db.transaction(['docs', 'blobs', 'meta'], 'readwrite'); nd.forEach(r => t.objectStore('docs').put(r)); nb.forEach(r => t.objectStore('blobs').put(r)); t.objectStore('meta').put(nmeta); if (nsk) t.objectStore('meta').put(nsk); t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); db.close();
  } catch (e) {
    if (serverDone) { try { const saved = AUTH; AUTH = nk.auth; await net.fetch('/meta/update', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({salt: meta0.salt, check: meta0.check, auth: oldAuth, rec: meta0.rec})}); AUTH = saved; } catch (e2) {} }
    throw e;
  }
  KEY = nk.key; AUTH = nk.auth;
  if (CFG.server && !opts.keepRec) { const was = localStorage.getItem('notas.inst') === 'on'; try { await net.fetch('/inst/revoke', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}); } catch (e) {} instSet('off'); if (was) setTimeout(() => toast('Instinct perdió el acceso (cambió la clave). Reconéctalo en Ajustes'), 2500); }
  if (CFG.server) { for (const r of nd) await DB.put('queue', {kind: 'doc', id: r.id, t: Date.now(), tries: 0}); for (const r of nb) await DB.put('queue', {kind: 'blob', id: r.id, t: Date.now(), tries: 0}); await countPending(); kick(); }
  if (remOn()) { try { AndroidBridge.remSave(n1); } catch (e) {} }
  if (bioOn()) { try { AndroidBridge.bioClear(); } catch (e) {} const r = await bioCall('bioEnroll', n1); if (!opts.keepRec) toast(r.ok ? 'Contraseña cambiada. Huella actualizada' : 'Contraseña cambiada. Reactiva la huella en Ajustes'); }
  else if (!opts.keepRec) toast('Contraseña cambiada');
  bioUi();
}
async function askNewPassword(cur) {
  const n1 = await dialog('Contraseña nueva (mínimo 8 caracteres)', '', true); if (!n1) return null;
  if (n1.length < 8) { toast('Usa al menos 8 caracteres'); return null; }
  const n2 = await dialog('Repite la contraseña nueva', '', true); if (n2 === null) return null;
  if (n1 !== n2) { toast('No coinciden. No se cambió nada'); return null; }
  if (n1 === cur) { toast('Es igual a la actual'); return null; }
  return n1;
}
async function changePassword() {
  const meta = await DB.get('meta', 'main'); let rk = null, cur;
  if (meta.rec) {
    rk = await dialog('Escribe tu llave de recuperación', '', true); if (!rk) return;
    cur = await openRec(rk, meta.rec); if (cur === null) { toast('La llave no es correcta'); return; }
  } else if (CFG.server) { toast('Primero crea tu llave de recuperación (Ajustes)'); return; }
  else { cur = await dialog('Contraseña actual', '', true); if (!cur) return; }
  try { const {key} = await derive(cur, unb64(meta.salt)); const t = td.decode(await decBytes(unb64(meta.check), key)); if (t !== 'notas-ok') throw 0; } catch (e) { toast(rk ? 'Esta llave no corresponde a la contraseña actual' : 'La contraseña actual no es correcta'); return; }
  const n1 = await askNewPassword(cur); if (!n1) return;
  toast('Cambiando contraseña...');
  try { await rekeyAll(n1, rk); } catch (e) { toast('No se cambió nada: ' + String(e.message || e).slice(0, 80)); }
}
async function resetWithKey() {
  const rk = await dialog('Escribe tu llave de recuperación', '', true); if (!rk) return;
  let meta = await DB.get('meta', 'main');
  if ((!meta || !meta.rec) && CFG.server) { try { const r = await fetch(CFG.server + '/meta'); if (r.ok) { const j = await r.json(); if (j.rec) meta = Object.assign({}, meta || {k: 'main', salt: j.salt, check: j.check}, {rec: j.rec}); } } catch (e) {} }
  if (!meta || !meta.rec) { toast('No encuentro una llave guardada para esta cuenta'); return; }
  const pw = await openRec(rk, meta.rec); if (pw === null) { toast('La llave no es correcta'); return; }
  $('#pw').value = pw; await unlock(); $('#pw').value = '';
  if (!KEY) { toast('No se pudo abrir con esa llave'); return; }
  toast('Llave correcta. Elige tu contraseña nueva');
  const n1 = await askNewPassword(pw); if (!n1) { toast('Entraste. La contraseña no cambió'); return; }
  try { await rekeyAll(n1, rk); } catch (e) { toast('No se cambió nada: ' + String(e.message || e).slice(0, 80)); }
}
async function wipeAll() {
  if (!confirm('Esto BORRA todas las notas de este teléfono y la contraseña. No se puede deshacer. ¿Continuar?')) return;
  if (!confirm('Última confirmación: empezarás de cero con una contraseña nueva. ¿Borrar todo?')) return;
  try { await new Promise((res, rej) => { const r = indexedDB.open('notas'); r.onsuccess = () => { const d = r.result; const names = [...d.objectStoreNames]; const t = d.transaction(names, 'readwrite'); names.forEach(n => t.objectStore(n).clear()); t.oncomplete = () => { d.close(); res(); }; t.onerror = () => rej(t.error); }; r.onerror = () => rej(r.error); }); } catch (e) { toast('No se pudo borrar'); return; }
  try { AndroidBridge.bioClear(); } catch (e) {} try { AndroidBridge.remClear(); } catch (e) {} try { AndroidBridge.inboxClear(); } catch (e) {} localStorage.clear(); location.reload();
}
$('#forgot').onclick = e => { const rc = e.target.getBoundingClientRect(); const items = []; items.push(['Restablecer con mi llave de recuperación', resetWithKey]); if (bioOn()) items.push(['Ver mi contraseña (con huella)', async () => { const m0 = await DB.get('meta', 'main'); if (m0 && m0.rec) { toast('Con la llave de recuperación ya no se muestra la contraseña'); return; } const r = await bioCall('bioUnlock'); if (r.ok) { await dialog('Tu contraseña (guárdala en un lugar seguro)', r.p); } else if (r.p && r.p !== 'cancel') toast('No se pudo leer la huella'); }]); items.push(['Borrar todo y empezar de cero', wipeAll, 'red']); menu(items, rc.left, rc.top - 10 - 48 * items.length); };
$('#pwbtn').onclick = changePassword;
$('#setbtn').onclick = e => {
  const rc = e.target.getBoundingClientRect(); const items = [];
  items.push(['Tema: ' + {auto: 'automático (como el teléfono)', light: 'claro', dark: 'oscuro'}[S.theme], () => $('#themebtn').click()]);
  items.push(['Cambiar contraseña (pide la llave)', () => $('#pwbtn').click()]);
  if (CFG.server) items.push(['Llave de recuperación', () => createRecovery()]);
  items.push(['Bloquear la app', () => lockApp()]);
  items.push(['Exportar todas las notas', exportarTodas]);
  items.push(['Personalizar barra de formato', tbEdit]);
  items.push(['Instinct: ' + ({on: 'con acceso', off: 'sin acceso / reconectar'}[localStorage.getItem('notas.inst')] || 'dar acceso'), instMenu]);
  if (IACFG()) items.push(['Clave del asistente: ' + (iaClave() ? 'guardada' : 'falta'), async () => {
    const v = await dialog('Clave del asistente', '', true);
    if (v === null) return;
    if (!String(v).trim()) { try { localStorage.removeItem('notas.ia.clave'); } catch (e) {} toast('Clave borrada'); return; }
    try { localStorage.setItem('notas.ia.clave', String(v).trim()); } catch (e) {}
    toast('Clave guardada');
  }]);
  if (IACFG()) items.push(['Asistente de IA: ' + (iaEstilo() === 'panel' ? 'encima de la nota' : 'hoja desde abajo'), () => sheet('Asistente de IA', ['¿Cómo se abre el asistente cuando tocas la chispa?'], [
    ['Encima de la nota', () => { localStorage.setItem('notas.ia.estilo', 'panel'); toast('El asistente se abre encima de la nota'); }],
    ['Hoja desde abajo', () => { localStorage.setItem('notas.ia.estilo', 'hoja'); toast('El asistente sube como hoja desde abajo'); }],
    ['Cancelar']])]);
  items.push(['Último punto rojo (internet)', () => sheet('Último punto rojo', [localStorage.getItem('redWhy') || 'Aún no hubo punto rojo'], [['Cerrar']])]);
  items.push(['Último diagnóstico de compartir', () => sheet('Último diagnóstico de compartir', [localStorage.getItem('shareDiag') || 'Aún no has compartido nada'], [['Cerrar']])]);
  if (hasBio()) items.push(['Huella: ' + (bioOn() ? 'sí' : 'no'), () => $('#biobtn').click()]);
  if (remOk()) items.push(['Abrir directo en este teléfono: ' + (remOn() ? 'sí' : 'no'), async () => {
    if (remOn()) { try { AndroidBridge.remClear(); } catch (e) {} localStorage.setItem('remNo', '1'); toast('Ahora al abrir la app pedirá ' + (bioOn() ? 'tu huella' : 'tu contraseña')); return; }
    const pw = await dialog('Escribe tu contraseña para abrir directo', '', true); if (!pw) return;
    try { await checkPw(pw, await DB.get('meta', 'main')); } catch (e) { toast('Contraseña incorrecta'); return; }
    localStorage.removeItem('remNo'); let ok = false; try { ok = AndroidBridge.remSave(pw); } catch (e) {} toast(ok ? 'Listo: la app abrirá directo' : 'No se pudo activar');
  }]);
  menu(items, rc.left, rc.bottom + 6);
};
$('#biobtn').onclick = async () => {
  if (bioOn()) { try { AndroidBridge.bioClear(); } catch (e) {} localStorage.setItem('bioNo', '1'); toast('Huella desactivada'); bioUi(); return; }
  const pw = await dialog('Escribe tu contraseña para activar la huella', '', true); if (!pw) return;
  try { await checkPw(pw, await DB.get('meta', 'main')); } catch (e) { toast('Contraseña incorrecta'); return; }
  localStorage.removeItem('bioNo'); const r = await bioCall('bioEnroll', pw);
  toast(r.ok ? 'Huella activada' : 'No se activó la huella (' + (r.p || '?') + ')'); bioUi();
};

/* ---------- Navegacion ---------- */
function setView(v) { S.view = v; for (const id of ['lock', 'folders', 'list', 'editor']) $('#' + id).classList.toggle('hidden', id !== v); syncBars(); }
function show(v) {
  document.querySelectorAll('#fmtcard').forEach(e => e.remove());
  setView(v);
  if (v === 'folders') renderFolders(); if (v === 'list') renderList();
  closeMenus();
  if (location.hash !== '#' + v) history.pushState({v}, '', '#' + v);
  chip();
}
window.addEventListener('popstate', () => { if (!KEY) return; const h = location.hash.slice(1) || 'lock'; if (h !== S.view && ['folders', 'list', 'editor'].includes(h)) { if (S.view === 'editor') flushSave(); setView(h); if (h === 'list') renderList(); if (h === 'folders') renderFolders(); } });
window.notasBack = () => { if (document.querySelector('#fmtcard')) { document.querySelectorAll('#fmtcard').forEach(e => e.remove()); return true; } if (!$('#dialog').classList.contains('hidden')) { $('#dlgcancel').click(); return true; } if (!$('#menu').classList.contains('hidden') || !$('#panel').classList.contains('hidden')) { closeMenus(); return true; } if (S.view === 'editor' && salirDelBloque()) return true; if (S.view === 'editor') { flushSave(); show('list'); return true; } if (S.view === 'list') { show('folders'); return true; } return false; };
const LOCKMSG = 'Usa tu contraseña de siempre. Es una sola y con ella abres tus notas en cualquier teléfono.';
function lockApp() { try { AndroidBridge.shareClean(); } catch (e) {} flushSave(); KEY = null; AUTH = null; FK.clear(); S.docs.clear(); S.cur = null; $('#pw2').classList.add('hidden'); $('#pw2').value = ''; $('#pw').value = ''; $('#lockmsg').textContent = LOCKMSG; try { localStorage.setItem('manualLock', '1'); } catch (e) {} $('#lockerr').textContent = ''; show('lock'); bioUi(); }
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.add('hidden'), 2500); }
function dialog(title, val = '', secret = false) { return new Promise(res => { $('#dlgtitle').textContent = title; const i = $('#dlginput'); i.type = secret ? 'password' : 'text'; i.value = val; $('#dialog').classList.remove('hidden'); setTimeout(() => i.focus(), 50); const done = v => { $('#dialog').classList.add('hidden'); i.type = 'text'; i.value = ''; $('#dlgok').onclick = $('#dlgcancel').onclick = null; res(v); }; $('#dlgok').onclick = () => done(i.value); $('#dlgcancel').onclick = () => done(null); }); }

/* ---------- Carpetas y lista ---------- */
const plain = h => { const d = document.createElement('div'); d.innerHTML = h || ''; d.querySelectorAll('.bm').forEach(x => x.remove()); return d.textContent.replace(/\s+/g, ' ').trim(); };
const parentOf = f => { const p = f && f.parent; const pf = p && S.docs.get(p); return (pf && pf.type === 'folder' && !pf.deleted) ? p : null; };
const PINSVG = '<span class="pin" aria-label="Fijada" title="Fijada"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 3.5h5"/><path d="M12 3.5v7"/><path d="M8 10.5h8l-1.5 4.6a1 1 0 0 1-.95.7h-3.1a1 1 0 0 1-.95-.7z"/><path d="M12 15.8v4.7"/></svg></span>';
const childFolders = id => [...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted && parentOf(d) === id).sort((a, b) => ((b.pinned | 0) - (a.pinned | 0)) || (a.created - b.created));
const folderPath = id => { const out = []; let cur = S.docs.get(id), g = 0; while (cur && cur.type === 'folder' && g++ < 30) { out.unshift(cur); cur = S.docs.get(parentOf(cur) || ''); } return out; };
function folderInside(id, maybeAncestor) { let cur = id, g = 0; while (cur && g++ < 30) { if (cur === maybeAncestor) return true; const f = S.docs.get(cur); cur = f ? parentOf(f) : null; } return false; }
const subtreeNotes = id => { const out = notesIn(id); for (const k of childFolders(id)) out.push(...subtreeNotes(k)); return out; };
const FEXP = new Set();
let NORDER = 'fecha'; try { const o = localStorage.getItem('norder'); if (o === 'nombre' || o === 'fecha') NORDER = o; } catch (e) {}
const foldersAll = (all) => { const out = []; const walk = (pid, lvl) => { [...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted && (parentOf(d) || null) === pid).sort((a, b) => ((b.pinned | 0) - (a.pinned | 0)) || (a.created - b.created)).forEach(f => { out.push({ id: f.id, name: f.name, lvl }); if (all || FEXP.has(f.id)) walk(f.id, lvl + 1); }); }; walk(null, 0); return out; };
function folderPicker(title) {
  return new Promise(res => {
    document.querySelectorAll('.sheet2').forEach(e => e.remove());
    const w = document.createElement('div'); w.className = 'sheet2'; const bx = document.createElement('div'); bx.className = 'box2';
    bx.innerHTML = '<p class="t2">' + esc(title) + '</p>';
    const ul = document.createElement('div'); ul.className = 'pickl';
    ul.innerHTML = foldersAll(true).map(x => `<button class="pickb" data-f="${x.id}" style="padding-left:${4 + x.lvl * 16}px">${esc(x.name)}</button>`).join('');
    const row = document.createElement('div'); row.className = 'row2b';
    const b = document.createElement('button'); b.className = 'link'; b.textContent = 'Cancelar'; b.onclick = () => { w.remove(); res(null); };
    row.appendChild(b); bx.appendChild(ul); bx.appendChild(row); w.appendChild(bx); document.body.appendChild(w);
    ul.querySelectorAll('.pickb').forEach(bt => bt.onclick = () => { w.remove(); res(bt.dataset.f); });
  });
}
function notesIn(f) { const all = [...S.docs.values()].filter(d => d.type === 'note'); if (f === 'all') return all.filter(d => !d.deleted); if (f === 'trash') return all.filter(d => d.deleted); return all.filter(d => !d.deleted && d.folder === f); }
const fic = ic => (ic && ic.length <= 8 && /\p{Extended_Pictographic}/u.test(ic)) ? ic : '';
const LSVG = '<svg class="lk" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9.5" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const ASVG = '<svg viewBox="0 0 26 22" width="26" height="22"><path d="M5.5 3.5h15M3.5 6.5h19" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/><rect x="2.5" y="9" width="21" height="11.5" rx="2.5" fill="currentColor"/></svg>';
const TSVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/></svg>';
const FSVG = '<svg class="fsv" viewBox="0 0 26 22" width="26" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.6 3h6.3l2.2 2.4h10.3a1.9 1.9 0 0 1 1.9 1.9v10.4a1.9 1.9 0 0 1-1.9 1.9H3.6a1.9 1.9 0 0 1-1.9-1.9V4.9A1.9 1.9 0 0 1 3.6 3z"/><path d="M1.9 8.3h22.2"/></svg>';
const FICONS = ['📁','📂','🗂️','📒','📓','📔','📚','📖','📝','✏️','📌','📎','🔖','⭐','❤️','💛','✨','🔥','💡','🎯','✅','📅','🗓️','⏰','💼','🏠','🏢','💰','💳','🛒','🎁','✈️','🚗','🏋️','🍎','🍳','☕','🎵','🎬','📷','💻','📱','🔒','🔑','🙏','✝️','🕊️','🌿','🌱','🌅','☁️','🌹','👑','🕯️','🧠','❓','👥','🎓','⚽','🎨','🟥','🟨','📣','🔔','⚖️','🏅']; 
function pickFrom(list, title, cur) { return new Promise(res => { $('#pktitle').textContent = title; $('#pkgrid').innerHTML = list.map(e => `<span data-e="${e}" class="${e === cur ? 'sel' : ''}">${e}</span>`).join(''); $('#picker').classList.remove('hidden'); const done = v => { $('#picker').classList.add('hidden'); res(v); }; $('#pkgrid').onclick = e => { const t = e.target.closest('[data-e]'); if (t) done(t.dataset.e); }; $('#pkdef').onclick = () => done(''); $('#pkcancel').onclick = () => done(null); }); }
function pickIcon(title, cur) { return pickFrom(FICONS, title, cur); }
const NEMO = ['🙏','✝️','🕊️','📖','💌','💛','❤️','✨','🌿','🔥','💡','⭐','✅','📌','🌅','🕯️','👑','🌹','🌱','☁️','🎯','📣','🔔','⚖️','🟨','🟥','🧠','💳','🌐','📋','🚫','🏆','⚽','🧢','📅','💼','🛒','🔑','🔒','🎓','👥','❓','☕','🎵','📷','💻','📱','📚'];
function pickEmoji(title, cur) { return pickFrom(NEMO, title, cur); }
function renderFolders() {
  const rows = [{ id: 'all', name: 'Todas las notas', ic: '@all', lvl: 0 }];
  for (const x of foldersAll()) { const f = S.docs.get(x.id); if (f) rows.push({ id: x.id, name: f.name, ic: fic(f.icon), lvl: x.lvl, f }); }
  $('#folderlist').innerHTML = rows.map(r => {
    const kids = r.f ? childFolders(r.id).length : 0, open = FEXP.has(r.id);
    const ic = r.ic === '@all' ? `<span class="fi">${FSVG}</span>` : r.ic === '@trash' ? `<span class="fi gray">${TSVG}</span>` : r.ic ? `<span class="emo">${esc(r.ic)}</span>` : `<span class="fi">${FSVG}</span>`;
    const tail = kids ? `<button class="fexp" data-x="${r.id}" aria-label="${open ? 'Ocultar las subcarpetas' : 'Mostrar las subcarpetas'}" aria-expanded="${open ? 'true' : 'false'}">${open ? '▾' : '▸'}</button>` : '<span class="ch">›</span>';
    return `<div class="row2" data-f="${r.id}"${r.lvl ? ` style="padding-left:${16 + r.lvl * 26}px"` : ''}>${ic}<span class="nm">${(r.f && r.f.pinned) ? PINSVG : ''}${esc(r.name)}${(r.f && r.f.lk) ? ' ' + LSVG : ''}${(r.f && isLocalDoc(r.f)) ? ' ' + PHS : ''}</span><span class="ct">${subtreeNotes(r.id).length}</span>${(r.id !== 'all' && r.id !== 'trash') ? '<button class="fdots" aria-label="Opciones de la carpeta">⋯</button>' : ''}${tail}</div>`;
  }).join('');
  const tr = $('#trashrow');
  const tn = notesIn('trash').length;
  if (tr) { tr.innerHTML = '<div class="row2" data-f="trash"><span class="fi gray">' + TSVG + '</span><span class="nm">Eliminadas</span><span class="ct">' + tn + '</span><span class="ch">›</span></div>';
    const row = tr.querySelector('.row2'); if (row) row.onclick = () => { S.folder = 'trash'; $('#lsearch').value = ''; show('list'); }; }
  $$('#folderlist .fexp').forEach(b => b.onclick = e => { e.stopPropagation(); const id = b.dataset.x; if (FEXP.has(id)) FEXP.delete(id); else FEXP.add(id); renderFolders(); });
  $$('#folderlist .row2').forEach(r => {
    r.onclick = async () => { if (r._lp) { r._lp = false; return; } const ff = S.docs.get(r.dataset.f); if (ff && ff.lk && !FK.has(ff.id)) { if (!(await promptUnlock(ff.id))) return; } S.folder = r.dataset.f; $('#lsearch').value = ''; show('list'); };
    let t; const id = r.dataset.f; if (id === 'trash') return;
    if (id === 'all') { const am = () => { const rc = r.getBoundingClientRect(); menu([['Eliminar todas las notas', deleteAllNotes, 'red']], rc.left + 40, rc.bottom - 10); }; r.addEventListener('pointerdown', () => { r._lp = false; t = setTimeout(() => { r._lp = true; am(); }, 550); }); ['pointerup', 'pointerleave', 'pointermove', 'pointercancel'].forEach(ev => r.addEventListener(ev, () => clearTimeout(t))); r.addEventListener('contextmenu', e => { e.preventDefault(); am(); }); return; }
    const db = r.querySelector('.fdots'); if (db) db.onclick = e => { e.stopPropagation(); folderMenu(id, r); };
    r.addEventListener('pointerdown', e => { if (e.target.closest('.fdots')) return; r._lp = false; t = setTimeout(() => { r._lp = true; folderMenu(id, r); }, 550); }); ['pointerup', 'pointerleave', 'pointermove'].forEach(ev => r.addEventListener(ev, () => clearTimeout(t)));
    r.addEventListener('contextmenu', e => { e.preventDefault(); folderMenu(id, r); });
  });
}
function folderMenu(id, el) {
  const f = S.docs.get(id); const rc = el.getBoundingClientRect();
  menu([[`Solo en este teléfono${isLocalDoc(f) ? '<b class="mk">✓</b>' : ''}`, () => toggleFolderLocal(f)], ['Nueva subcarpeta', async () => { const v = await dialog('Nombre de la subcarpeta'); if (v && v.trim()) { await saveDoc({id: uid(), type: 'folder', name: v.trim(), icon: '', created: Date.now(), parent: id}); FEXP.add(id); renderFolders(); toast('Subcarpeta creada'); } }], ['Cambiar icono', async () => { const v = await pickIcon('Elige un icono', f.icon || ''); if (v !== null) { f.icon = v; f.iconPicked = !!v; await saveDoc(f); renderFolders(); } }], ['Renombrar', async () => { const v = await dialog('Nombre', f.name); if (v && v.trim()) { f.name = v.trim(); await saveDoc(f); renderFolders(); if (S.view === 'list') renderList(); } }],

    ['Compartir la carpeta', () => shareFolder(id)],
    [f.pinned ? 'Desfijar carpeta' : 'Fijar carpeta', async () => { f.pinned = !f.pinned; await saveDoc(f); renderFolders(); if (S.view === 'list') renderList(); toast(f.pinned ? 'Carpeta fijada' : 'Carpeta desfijada'); }],
    ['Mover a otra carpeta…', () => moveFolder(id, el)],
    ...(f.lk ? (FK.has(id) ? [['Bloquear ahora', () => relockFolder(id)], ['Quitar la clave de la carpeta', () => removeFolderKey(id)]] : [['Abrir con la clave', () => promptUnlock(id).then(ok => ok && renderFolders())]]) : [['Poner clave a la carpeta', () => setFolderKey(id)]]),
    ['Eliminar carpeta', async () => {
      if ([...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted).length <= 1) { toast('Debe quedar al menos una carpeta'); return; }
      const ns = notesIn(id), kids = childFolders(id), up = parentOf(f);
      if (ns.length || kids.length) {
        const parts = [];
        if (ns.length) parts.push(ns.length + (ns.length > 1 ? ' notas' : ' nota') + ' (irán a Eliminadas, las puedes restaurar)');
        if (kids.length) parts.push(kids.length + (kids.length > 1 ? ' subcarpetas' : ' subcarpeta') + ' (subirán un nivel, no se borran)');
        if (!confirm('La carpeta "' + f.name + '" tiene ' + parts.join(' y ') + '. ¿Continuar?')) return;
        for (const n of ns) { n.deleted = true; await saveDoc(n); }
        for (const k of kids) { if (up) k.parent = up; else delete k.parent; await saveDoc(k); }
      } else if (!confirm('¿Eliminar la carpeta "' + f.name + '"?')) return;
      f.deleted = true; await saveDoc(f);
      await remotePurge([id, ...ns.map(n => n.id)]);
      if (S.view === 'list' && S.folder === id) { S.folder = up || ([...S.docs.values()].find(d => d.type === 'folder' && !d.deleted) || {}).id; renderList(); } else renderFolders();
      toast('Carpeta eliminada');
    }, 'red']], rc.left + 40, rc.bottom - 10);
}
$('#emptytrash').onclick = emptyTrash;
$('#newsub').onclick = async () => { const f = S.docs.get(S.folder); if (!f || f.type !== 'folder' || S.folder === 'all' || S.folder === 'trash') return; const v = await dialog('Nombre de la subcarpeta'); if (v && v.trim()) { await saveDoc({ id: uid(), type: 'folder', name: v.trim(), icon: '', created: Date.now(), parent: f.id }); FEXP.add(f.id); renderList(); renderFolders(); toast('Subcarpeta creada'); } };
$('#newsubf').onclick = async () => {
  if (!foldersAll().length) { toast('Primero crea una carpeta'); return; }
  const pid = await folderPicker('¿Dentro de cuál carpeta?');
  if (!pid) return;
  const v = await dialog('Nombre de la subcarpeta');
  if (!v || !v.trim()) return;
  await saveDoc({ id: uid(), type: 'folder', name: v.trim(), icon: '', created: Date.now(), parent: pid });
  FEXP.add(pid); renderFolders(); toast('Subcarpeta creada');
};
$('#sharefolder').onclick = () => shareFolder(S.folder);
$('#instundo').onclick = () => { if (S.cur) instUndo(S.cur); };
$('#instok').onclick = async () => { const n = S.cur; if (!n) return; n.seen = true; delete n.prev; delete n.prevFolder; await saveDoc(n); instBar(n); };
function menu(items, x, y) {
  const m = $('#menu');
  // Fila de iconos arriba (como Apple: Escanear / Fijar / Bloquear)
  let cab = '', resto = items;
  if (items[0] && items[0].fila) {
    cab = '<div class="mhead">' + items[0].fila.map((f, i) => `<button data-f="${i}"><span class="mi">${f.ic}</span><span class="ml">${f.t}</span></button>`).join('') + '</div><div class="msep"></div>';
    resto = items.slice(1);
  }
  m.innerHTML = cab + resto.map((it, i) => `<div data-i="${i}" class="${it[2] || ''}">${it[0]}</div>`).join(''); m.classList.remove('hidden');
  /* Se coloca dentro de la parte visible: con el teclado abierto la ultima opcion
     (Eliminar) quedaba por debajo y no habia forma de llegar a ella. */
  const vv = window.visualViewport;
  const vw = vv ? vv.width : innerWidth, vh = vv ? vv.height : innerHeight;
  const vx = vv ? vv.offsetLeft : 0, vy = vv ? vv.offsetTop : 0;
  m.style.maxHeight = Math.max(120, vh - 24) + 'px';
  const mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(vx + 8, Math.min(vx + vw - mw - 8, x)) + 'px';
  m.style.top = Math.max(vy + 8, Math.min(vy + vh - mh - 10, y)) + 'px';
  m.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { closeMenus(); items[0].fila[+b.dataset.f].fn(); });
  m.querySelectorAll('[data-i]').forEach(d => d.onclick = () => { closeMenus(); resto[d.dataset.i][1](); });
}
const fold = s => String(s || '').split('').map(ch => ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')[0] || ch).join('').toLowerCase();
function ocrText(h) { return [...(h || '').matchAll(/data-ocr="([^"]*)"/g)].map(m => m[1]).join(' '); }
/* v65: los nombres de los adjuntos guardados en la nota cuentan como texto buscable. */
function attNames(h) { const d = document.createElement('div'); d.innerHTML = h || ''; return [...d.querySelectorAll('[data-name]')].map(e => e.getAttribute('data-name') || '').join(' '); }
function searchDocs(q) { q = fold(q).trim(); if (!q) return []; return [...S.docs.values()].filter(d => d.type === 'note' && !d.deleted && !d._lk && (fold(d.title).includes(q) || fold(ocrText(d.html)).includes(q) || fold(plain(d.html)).includes(q) || fold(attNames(d.html)).includes(q))).sort((a, b) => b.updated - a.updated); }
function fdate(t) { const d = new Date(t), n = new Date(); if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString('es', {hour: '2-digit', minute: '2-digit'}); return d.toLocaleDateString('es', {day: 'numeric', month: 'short'}); }
function cutText(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); if (!s) return ''; if (s.length <= n) return s; const t = s.slice(0, n); const i = t.lastIndexOf(' '); return (i > n * 0.55 ? t.slice(0, i) : t).replace(/[\s.,;:\-\u2013\u2014\u00b7]+$/, '') + '\u2026'; }
const FOLD_SVG='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.7l2 2.6h6.1A2.6 2.6 0 0 1 20 10.2v6.2A2.6 2.6 0 0 1 17.4 19H5.6A2.6 2.6 0 0 1 3 16.4z"/></svg>';
function noteFolderName(n) { const f = S.docs.get(n.folder || n.parent); return f && f.type === 'folder' ? f.name : ''; }
function noteThumbBlob(n) { const h = n.html || ''; if (!/class="imgb/.test(h)) return ''; const m = /class="imgb[^"]*" data-blob="([^"]+)"/.exec(h); return m ? m[1] : ''; }
function textoPlano(html) {
  const t = String(html || '').replace(/<(br|\/div|\/p|\/li|\/h[1-6]|\/tr)[^>]*>/gi, ' ').replace(/<[^>]+>/g, ' ');
  const d = document.createElement('div'); d.innerHTML = t;
  return (d.textContent || '').replace(/\s+/g, ' ').trim();
}
let HLQ = '';
function hlEsc(text, q) {
  const t = String(text == null ? '' : text);
  const e = esc(t);
  const k = String(q || '').trim();
  if (!k) return e;
  const rx = new RegExp('(' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
  return e.replace(rx, '<mark class="hl">$1</mark>');
}
function noteRowHtml(n) {
  if (n._lk) return `<div class="nrow" data-n="${n.id}"><button class="ndots" aria-label="Opciones de la nota">⋯</button><div class="ncol"><b>${LSVG} Nota bloqueada</b><div class="nmeta">${fdate(n.updated)}</div></div></div>`;
  const blob = noteThumbBlob(n);
  const fol = noteFolderName(n);
  const snip = cutText(textoPlano(n.html), 44);
  return `<div class="nrow" data-n="${n.id}"><button class="ndots" aria-label="Opciones de la nota">⋯</button><div class="ncol"><b>${n.pinned ? PINSVG : ''}${n.icon ? esc(n.icon) + ' ' : ''}${hlEsc(n.title || 'Sin título', HLQ)}</b><div class="nmeta">${fdate(n.updated)}${snip ? '&nbsp;·&nbsp;' + hlEsc(snip, HLQ) : ''}</div><div class="nfold">${FOLD_SVG}${esc(fol || 'Notas')}${isLocalDoc(n) ? '<span class="nloc">' + PH_SVG + '</span>' : ''}</div></div>${blob ? `<div class="nthumb" data-blob="${blob}"></div>` : ''}</div>`;
}
function noteRows(list) { return list.length ? list.map(noteRowHtml).join('') : '<div class="empty">Sin notas</div>'; }
function gruposDeNotas(list) {
  const fij = [], hoy = [], sem = [], mes = [], vie = [];
  const now = new Date(), d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (const n of list) {
    if (n.pinned) { fij.push(n); continue; }
    const t = n.updated || 0;
    if (t >= d0) hoy.push(n); else if (t >= d0 - 6 * 864e5) sem.push(n); else if (t >= d0 - 29 * 864e5) mes.push(n); else vie.push(n);
  }
  const g = [];
  if (fij.length) g.push({ label: 'Fijadas', items: fij });
  if (hoy.length) g.push({ label: 'Hoy', items: hoy });
  if (sem.length) g.push({ label: 'Últimos 7 días', items: sem });
  if (mes.length) g.push({ label: 'Últimos 30 días', items: mes });
  if (vie.length) g.push({ label: 'Anteriores', items: vie });
  return g;
}
async function pintarMiniaturas() {
  for (const el of $$('#notelist .nthumb[data-blob]')) {
    if (el.querySelector('img')) continue;
    try { const b = await loadBlob(el.dataset.blob); if (!b) continue; const im = document.createElement('img'); im.src = URL.createObjectURL(new Blob([b.bytes], { type: b.mime })); el.appendChild(im); } catch (e) {}
  }
}
async function promptUnlock(fid) {
  const f = S.docs.get(fid); if (!f || !f.lk) return true; if (FK.has(fid)) return true;
  for (let i = 0; i < 5; i++) {
    const pw = await dialog('Clave de la carpeta "' + f.name + '"' + (i ? ' (incorrecta, otra vez)' : ''), '', true); if (pw === null) return false;
    if (await unlockFolder(fid, pw)) return true;
  }
  toast('Clave incorrecta'); return false;
}
async function unlockFolder(fid, pw) {
  const f = S.docs.get(fid); if (!f || !f.lk) return true;
  try { const key = (await derive(pw, unb64(f.lk.s))).key; const t = td.decode(await decWith(key, unb64(f.lk.c))); if (t !== 'notas-folder-ok') return false; FK.set(fid, key); }
  catch (e) { return false; }
  for (const n of [...S.docs.values()].filter(d => d.type === 'note' && d.folder === fid && d._lk)) { delete n._lk; await adopt(n); if (!n._dec) n._lk = true; }
  if (S.view === 'list') renderList(); return true;
}
async function relockFolder(fid) {
  await flushSave(); if (S.cur && S.cur.folder === fid) { S.cur = null; if (S.view === 'editor') show('list'); }
  FK.delete(fid);
  for (const n of [...S.docs.values()].filter(d => d.type === 'note' && d.folder === fid)) { const r = await DB.get('docs', n.id); if (r) S.docs.set(n.id, await adopt(await decJSON(r.enc))); }
  if (S.view === 'list' && S.folder === fid) show('folders'); refreshLists(); toast('Carpeta bloqueada');
}
async function setFolderKey(fid) {
  const f = S.docs.get(fid); if (!f || f.lk) return;
  const a = await dialog('Clave nueva para la carpeta "' + f.name + '" (mínimo 6 caracteres)', '', true); if (a === null) return;
  if (a.length < 6) { toast('Muy corta: mínimo 6 caracteres'); return; }
  const b = await dialog('Repite la clave', '', true); if (b === null) return; if (a !== b) { toast('No coinciden. No se puso clave'); return; }
  if (!confirm('Si olvidas esta clave NO hay forma de recuperar lo que guardes en esta carpeta (ni con la contraseña de la app ni con la llave de recuperación). ¿Poner la clave?')) return;
  await flushSave();
  const salt = crypto.getRandomValues(new Uint8Array(16)); const key = (await derive(a, salt)).key;
  const chk = await encWith(key, te.encode('notas-folder-ok'));
  const notes = [...S.docs.values()].filter(d => d.type === 'note' && d.folder === fid);
  FK.set(fid, key); f.lk = {s: b64(salt), c: b64(chk)};
  try { await saveDoc(f); for (const n of notes) { for (const id of blobIdsOf(n.html)) await wrapBlob(id, key); await saveDoc(n); n.updated = n.updated; } }
  catch (e) { toast('No se pudo poner la clave: ' + (e && e.message || e)); return; }
  refreshLists(); renderFolders(); toast('Carpeta con clave. Queda abierta hasta que cierres la app');
}
async function removeFolderKey(fid) {
  const f = S.docs.get(fid); const key = FK.get(fid); if (!f || !f.lk || !key) return;
  if (!confirm('¿Quitar la clave de la carpeta "' + f.name + '"? Sus notas quedarán sin clave extra.')) return;
  await flushSave();
  const notes = [...S.docs.values()].filter(d => d.type === 'note' && d.folder === fid);
  if (notes.some(n => n._lk)) { toast('Hay notas que no se pudieron abrir'); return; }
  try { for (const n of notes) { for (const id of blobIdsOf(n.html)) await unwrapBlob(id, key); await saveDoc(n, {plain: true}); } f.lk = null; delete f.lk; await saveDoc(f); FK.delete(fid); }
  catch (e) { toast('No se pudo quitar la clave: ' + (e && e.message || e)); return; }
  refreshLists(); renderFolders(); toast('Clave quitada');
}
async function moveNote(id, el) {
  let n = S.docs.get(id); if (!n) return;
  if (n._lk) { if (!(await promptUnlock(n.folder))) return; n = S.docs.get(id); if (!n || n._lk) return; }
  const fs = [...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted && d.id !== n.folder); if (!fs.length) { toast('No hay otra carpeta'); return; }
  const rc = (el || document.body).getBoundingClientRect();
  fs.sort((a, b) => folderPath(a.id).map(x => x.name).join(' / ').localeCompare(folderPath(b.id).map(x => x.name).join(' / '), 'es'));
  menu(fs.map(f => [('— '.repeat(Math.max(0, folderPath(f.id).length - 1))) + esc(f.name) + (f.lk ? ' ' + LSVG : ''), async () => {
    if (f.lk && !FK.has(f.id)) { if (!(await promptUnlock(f.id))) return; }
    const src = S.docs.get(n.folder); if (src && src.lk && FK.get(src.id)) { for (const b of blobIdsOf(n.html)) { try { await unwrapBlob(b, FK.get(src.id)); } catch (e) {} } }
    n.folder = f.id; try { await saveDoc(n); } catch (e) { toast('No se pudo mover'); return; }
    refreshLists(); toast('Movida a ' + f.name);
  }]), rc.right - 200, rc.bottom - 10);
}
async function moveFolder(id, el) {
  const f = S.docs.get(id); if (!f) return;
  const fs = [...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted && d.id !== id && !folderInside(d.id, id));
  const rc = (el || document.body).getBoundingClientRect();
  const cur = parentOf(f);
  const items = [['Primer nivel', async () => { if (cur) { delete f.parent; await saveDoc(f); renderFolders(); if (S.view === 'list') renderList(); toast('Carpeta movida'); } }]];
  fs.sort((a, b) => folderPath(a.id).map(x => x.name).join(' / ').localeCompare(folderPath(b.id).map(x => x.name).join(' / '), 'es'));
  fs.forEach(t => items.push([('— '.repeat(Math.max(0, folderPath(t.id).length - 1))) + esc(t.name), async () => { if (t.id === id || folderInside(t.id, id)) { toast('No se puede meter dentro de sí misma'); return; } f.parent = t.id; await saveDoc(f); renderFolders(); if (S.view === 'list') renderList(); toast('Carpeta movida a ' + t.name); }]));
  if (!items.length) { toast('No hay otra carpeta'); return; }
  menu(items, rc.left + 40, rc.bottom - 10);
}
function emojiSpan(s){ s=String(s||''); const a=Array.from(s);
  const isE=cp=>cp===0x200D||cp===0xFE0F||cp===0x20E3||(cp>=0x1F000&&cp<=0x1FAFF)||(cp>=0x2190&&cp<=0x21FF)||(cp>=0x2300&&cp<=0x23FF)||(cp>=0x2460&&cp<=0x24FF)||(cp>=0x25A0&&cp<=0x27BF)||(cp>=0x2B00&&cp<=0x2BFF)||(cp>=0x3030&&cp<=0x303F)||(cp>=0x3297&&cp<=0x3299);
  let st=-1,en=-1,off=0;
  for(const ch of a){ const cp=ch.codePointAt(0); if(isE(cp)){ if(st<0) st=off; en=off+ch.length; } else if(st>=0) break; off+=ch.length; }
  return st<0?null:{start:st,end:en,text:s.slice(st,en)}; }
function setNoteIcon(n,v){ const t=String(n.title||''); const sp=emojiSpan(t);
  if(sp) n.title=t.slice(sp.end).replace(/^\s+/,'');
  if(v) n.icon=v; else delete n.icon; }
/* v64: renombrar la nota, como se renombra una carpeta. Se puede desde el menu de
   los tres puntos de la lista y desde el menu de la nota abierta. */
async function renameNote(n) {
  if (!n) return;
  const v = await dialog('Renombrar nota', n.title || '');
  if (v === null) return;
  const t = v.trim();
  n.title = t;
  await saveDoc(n);
  if (S.cur && S.cur.id === n.id) { const ti = $('#title'); if (ti) { ti.value = t; titleFit(); } }
  refreshLists();
  toast(t ? 'Nota renombrada' : 'Nota sin título');
}
function noteMenu(id, el) {
  const n = S.docs.get(id); if (!n) return; const rc = el.getBoundingClientRect();
  const filaN = {fila: [
    {t: 'Escanear', ic: ICO_SCAN, fn: () => { if (window.scanOpen) { openNote(id); setTimeout(() => window.scanOpen(), 400); } }},
    {t: n.pinned ? 'Desfijar' : 'Fijar', ic: ICO_PIN, fn: async () => { n.pinned = !n.pinned; await saveDoc(n); refreshLists(); toast(n.pinned ? 'Nota fijada' : 'Nota desfijada'); }},
    {t: 'Compartir', ic: ICO_SHARE, fn: () => shareNote(id)}
  ]};
  const items = n.deleted ? [['Restaurar nota', async () => { n.deleted = false; { const fo = S.docs.get(n.folder); if (!fo || fo.deleted) { const lf = [...S.docs.values()].find(d => d.type === 'folder' && !d.deleted); if (lf) n.folder = lf.id; } } await saveDoc(n); refreshLists(); toast('Nota restaurada'); }], ['Borrar definitivamente', () => purgeNote(id), 'red']] : [[`Solo en este teléfono${isLocalDoc(n) ? '<b class="mk">✓</b>' : ''}`, () => toggleNoteLocal(n)], ['Compartir', () => shareNote(id)], ['Renombrar', () => renameNote(n)], ['Cambiar icono', async () => { const cur=n.icon||(emojiSpan(n.title||'')||{text:''}).text; const v=await pickIcon('Elige un icono', cur); if(v===null) return; setNoteIcon(n,v); await saveDoc(n); refreshLists(); toast(v?'Icono cambiado':'Icono quitado'); }], ['Mover a carpeta…', () => moveNote(id, el)], [n.pinned ? 'Desfijar' : 'Fijar nota', async () => { n.pinned = !n.pinned; await saveDoc(n); refreshLists(); toast(n.pinned ? 'Nota fijada' : 'Nota desfijada'); }], ['Historial de cambios', () => instHistory(n)], ['Eliminar nota', async () => { if (!confirm('¿Eliminar la nota "' + (n.title || 'Sin título') + '"? Quedará en Eliminadas.')) return; n.deleted = true; await saveDoc(n); refreshLists(); toast('Nota eliminada'); }, 'red']];
  menu(n.deleted ? items : [filaN, ...items], rc.right - 200, rc.bottom - 10);
}
function refreshLists() { if (S.view === 'list') renderList(); if (S.view === 'folders') { renderFolders(); const g = $('#gsearch'); if (g.value) g.oninput({target: g}); } }
async function deleteCurrentNote() {
  const n = S.cur; if (!n) return; if (!confirm('¿Eliminar la nota "' + (($('#title').value || n.title) || 'Sin título') + '"? Quedará en Eliminadas.')) return;
  await flushSave(); n.deleted = true; await saveDoc(n); S.cur = null; show('list'); toast('Nota eliminada');
}
function renderList() {
  const f = S.folder, fd = S.docs.get(f); $('#listtitle').textContent = f === 'all' ? 'Todas las notas' : f === 'trash' ? 'Eliminadas' : (fd ? (fic(fd.icon) ? fic(fd.icon) + ' ' : '') + fd.name : 'Notas');
  const q = $('#lsearch').value.trim().toLowerCase(); HLQ = q;
  const ncmp = NORDER === 'nombre' ? (a, b) => fold(a.title || '').localeCompare(fold(b.title || ''), 'es') : (a, b) => (b.updated || 0) - (a.updated || 0);
  let list = notesIn(f).sort((a, b) => (b.pinned | 0) - (a.pinned | 0) || ncmp(a, b));
  if (q) list = list.filter(d => !d._lk && fold(d.title).includes(fold(q)) || fold(ocrText(d.html)).includes(fold(q)) || fold(plain(d.html)).includes(fold(q)) || fold(attNames(d.html)).includes(fold(q)));
  const shareb = $('#sharefolder'); if (shareb) shareb.classList.toggle('hidden', f === 'trash');
  const subs = (q || !fd || fd.type !== 'folder' || f === 'all' || f === 'trash') ? [] : childFolders(f);
  const sb = $('#sublist');
  if (sb) {
    sb.classList.toggle('hidden', !subs.length);
    sb.innerHTML = subs.map(x => `<div class="row2" data-f="${x.id}"><span class="fi">${FSVG}</span><span class="nm">${x.pinned ? PINSVG : ''}${esc(x.name)}${x.lk ? ' ' + LSVG : ''}${isLocalDoc(x) ? ' ' + PHS : ''}</span><span class="ct">${subtreeNotes(x.id).length}</span><button class="fdots" aria-label="Opciones de la carpeta">⋯</button><span class="ch">›</span></div>`).join('');
    $$('#sublist .row2').forEach(r => {
      const go = () => { S.folder = r.dataset.f; $('#lsearch').value = ''; renderList(); };
      r.onclick = async e => { if (e.target.closest('.fdots')) return; const ff = S.docs.get(r.dataset.f); if (ff && ff.lk && !FK.has(ff.id)) { if (!(await promptUnlock(ff.id))) return; } go(); };
      const db = r.querySelector('.fdots'); if (db) db.onclick = e => { e.stopPropagation(); folderMenu(r.dataset.f, r); };
    });
  }
  const up = (fd && fd.type === 'folder' && f !== 'all' && f !== 'trash') ? parentOf(fd) : null;
  const bf = $('#backfolders'); if (bf) { const et = up ? ((S.docs.get(up) || {}).name || 'Carpetas') : 'Carpetas'; bf.setAttribute('aria-label', 'Volver a ' + et); bf.title = 'Volver a ' + et; }
  if (!list.length) $('#notelist').innerHTML = '<div class="empty">Sin notas</div>';
  else if (q) $('#notelist').innerHTML = '<div class="group">' + noteRows(list) + '</div>';
  else $('#notelist').innerHTML = gruposDeNotas(list).map(g => `<h3 class="cap">${g.label}</h3><div class="group">${noteRows(g.items)}</div>`).join('');
  pintarMiniaturas(); $('#count').textContent = list.length + (list.length === 1 ? ' nota' : ' notas') + (f === 'trash' ? ' · se borran solas a los 30 días' : ''); $('#emptytrash').classList.toggle('hidden', f !== 'trash'); $('#newnote').classList.toggle('hidden', f === 'trash'); $('#newsub').classList.toggle('hidden', !(fd && fd.type === 'folder' && f !== 'all' && f !== 'trash'));
  $$('#notelist .nrow').forEach(r => { r.onclick = e => { if (r._lp) { r._lp = false; return; } if (e.target.closest('.ndots')) { noteMenu(r.dataset.n, r); return; } if (SELM) { selToggle(r.dataset.n); return; } S.hl = q; openNote(r.dataset.n); }; let lt; r.addEventListener('pointerdown', () => { r._lp = false; lt = setTimeout(() => { r._lp = true; selEnter(r.dataset.n); }, 550); }); ['pointerup', 'pointerleave', 'pointermove', 'pointercancel'].forEach(ev => r.addEventListener(ev, () => clearTimeout(lt))); r.addEventListener('contextmenu', e => { e.preventDefault(); if (!r._lp) { if (SELM) selToggle(r.dataset.n); else noteMenu(r.dataset.n, r); } }); });
  if (SELM) { const nl = $('#notelist'); nl.classList.add('selmode'); [...nl.querySelectorAll('.nrow')].forEach(r => { const c = document.createElement('span'); c.className = 'selc' + (SELM.has(r.dataset.n) ? ' on' : ''); r.prepend(c); }); selBarUi(); }
  else { const nl = $('#notelist'); if (nl) nl.classList.remove('selmode'); const sm = $('#selmode'); if (sm) sm.classList.add('hidden'); const bt = document.querySelector('#list .bottom'); if (bt) bt.classList.remove('hidden'); }
}


/* ---------- Notas de ejemplo (solo la copia de prueba) ----------
   Se siembran una vez, en carpetas marcadas como locales (no se suben al
   servidor), para que la app abra con contenido realista y no vacia. */
function demoFoto() {
  const c = document.createElement('canvas'); c.width = 600; c.height = 400;
  const x = c.getContext('2d');
  const cielo = x.createLinearGradient(0, 0, 0, 400);
  cielo.addColorStop(0, '#7fa8d8'); cielo.addColorStop(1, '#f2d9a8');
  x.fillStyle = cielo; x.fillRect(0, 0, 600, 400);
  x.fillStyle = '#ffe9b0'; x.beginPath(); x.arc(430, 120, 46, 0, 7); x.fill();
  x.fillStyle = '#5f7360'; x.beginPath(); x.moveTo(0, 400); x.lineTo(0, 260); x.lineTo(150, 170); x.lineTo(300, 265); x.lineTo(430, 190); x.lineTo(600, 250); x.lineTo(600, 400); x.closePath(); x.fill();
  x.fillStyle = '#3a4a3c'; x.beginPath(); x.moveTo(0, 400); x.lineTo(0, 320); x.lineTo(190, 285); x.lineTo(360, 335); x.lineTo(520, 300); x.lineTo(600, 320); x.lineTo(600, 400); x.closePath(); x.fill();
  const url = c.toDataURL('image/jpeg', 0.8);
  return Uint8Array.from(atob(url.split(',')[1]), ch => ch.charCodeAt(0));
}
function demoAudio() {
  const sr = 8000, n = sr * 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(2 * Math.PI * 220 * i / sr) * 4000, true);
  return new Uint8Array(buf);
}
async function sembrarDemo() {
  if (localStorage.getItem('notas.demo')) return false;
  const ahora = Date.now(), dia = 864e5, id = p => p + Math.random().toString(36).slice(2, 10);
  const fotoId = id('b'), audioId = id('b');
  try { await saveBlob(fotoId, demoFoto(), 'image/jpeg', 'atardecer.jpg'); } catch (e) {}
  try { await saveBlob(audioId, demoAudio(), 'audio/wav', 'devocional.wav'); } catch (e) {}
  const fVida = id('f'), fEst = id('f'), fArb = id('f'), fComp = id('f');
  await saveDoc({id: fVida, type: 'folder', name: 'Vida', created: ahora - 60 * dia});
  await saveDoc({id: fEst, type: 'folder', name: 'Estudios bíblicos', created: ahora - 55 * dia});
  await saveDoc({id: fArb, type: 'folder', name: 'Arbitraje', created: ahora - 40 * dia});
  await saveDoc({id: fComp, type: 'folder', name: 'Compras', created: ahora - 20 * dia});
  const notas = [
    {f: fVida, t: 'Mi caminar con Dios', hace: 2 * 3600e3, pin: true, h: '<div>«El Señor es mi pastor, nada me faltará. En lugares de delicados pastos me hará descansar; junto a aguas de reposo me pastoreará.»</div><div>Salmo 23:1-2</div><div><br></div><div>Hoy me levanté con el peso de la semana encima. Antes de abrir el teléfono me senté cinco minutos a leer esto y a respirar. No se fue el cansancio, pero cambió el ánimo.</div><div><br></div><div>Pendiente para mañana: leer Salmo 27 antes del desayuno y anotar una línea de lo que me diga.</div>'},
    {f: fArb, t: 'Arbitraje: Táchira vs Caracas', hace: 26 * 3600e3, h: '<h2>Partido del sábado</h2><div><b>Deportivo Táchira</b> contra <b>Caracas FC</b>, 4:00 pm, estadio Pueblo Nuevo.</div><div><br></div><div><b>Cuerpo arbitral</b></div><div>Central: José Argote</div><div>Asistentes: Luis Murillo y Franklin Torrealba</div><div>Cuarto: Alexis Herrera</div><div><br></div><div><b>Jugadores a seguir</b></div><div>· Anthony Uribe (Táchira), delantero, viene de dos goles seguidos.</div><div>· Ade Oguns (Caracas), rápido por la banda izquierda.</div><div><br></div><div>Ojo: revisar si el estadio tiene VAR para este partido antes de viajar.</div>'},
    {f: fComp, t: 'Compras del mercado', hace: 4 * 3600e3, h: '<div>Lo que falta en la casa:</div><ul class="chk"><li class="done">Arroz</li><li class="done">Café</li><li>Panela</li><li>Huevos</li><li>Aceite</li><li>Jabón de baño</li></ul><div><br></div><div>Si alcanza, pasar por la farmacia a recoger la fórmula.</div>'},
    {f: fEst, t: 'Estudio: Salmo 23', hace: 3 * dia, h: '<div>Anoche bajamos al río y el cielo estaba así.</div><div class="imgb" data-blob="' + fotoId + '" data-name="atardecer.jpg" data-size="12000"></div><div><br></div><div>«Aunque ande en valle de sombra de muerte, no temeré mal alguno, porque tú estarás conmigo.»</div><div>Salmo 23:4</div><div><br></div><div>La parte que más me llegó: no dice que no habrá valle, dice que él va conmigo.</div>'},
    {f: fVida, t: 'Idea para el devocional', hace: 9 * dia, h: '<div>Nota de voz con la idea que se me ocurrió en la camioneta.</div><div class="audio" data-blob="' + audioId + '" data-dur="2"></div><div><br></div><div>Tema: la paciencia de Dios con nosotros y la nuestra con la gente.</div>'},
    {f: fArb, t: 'Reglamento: mano y tarjeta roja', hace: 21 * dia, h: '<div>Repasar antes del curso de marzo.</div><div><br></div><div>Mano en posición antinatural que agranda el cuerpo: penal. Mano pegada al cuerpo o en apoyo: no es falta.</div><div>Roja por negar gol manifiesto: DOGSO, cuatro condiciones.</div>'},
    {f: fComp, t: 'Precio del gas', hace: 45 * dia, h: '<div>Bombona de 10 kg: preguntar en el distribuidor de la esquina antes del jueves.</div>'}
  ];
  for (const n of notas) {
    const d = {id: id('n'), type: 'note', title: n.t, folder: n.f, created: ahora - n.hace, html: n.h, pinned: !!n.pin};
    await saveDoc(d);
    d.updated = ahora - n.hace;
    await DB.put('docs', {id: d.id, enc: await encJSON(await toStore(d)), ts: d.updated});
    S.docs.set(d.id, d);
  }
  localStorage.setItem('notas.demo', '1');
  return true;
}


/* El menú "⋯" de la lista: lo que en Apple no flota en la cabecera. */
function listMenu(ancla) {
  const f = S.folder, fd = S.docs.get(f);
  const items = [];
  if (f !== 'trash') items.push(['Compartir la carpeta', () => $('#sharefolder').click()]);
  items.push(['Ordenar por ' + (NORDER === 'nombre' ? 'fecha' : 'nombre'), () => $('#lsort').click()]);
  if (fd && fd.type === 'folder' && f !== 'all' && f !== 'trash') items.push(['Nueva subcarpeta', () => $('#newsub').click()]);
  if (f === 'trash') items.push(['Vaciar la papelera', () => $('#emptytrash').click(), 'red']);
  const rc = ancla.getBoundingClientRect();
  menu(items, rc.right - 220, rc.bottom + 6);
}

/* ---------- Editor ---------- */
const ICONS = {
  H: '<svg viewBox="0 0 24 24"><path d="M4.5 5.5v13M4.5 12h8M12.5 5.5v13"/><path d="M16 9.5l2.3-1.5V17"/></svg>',
  bg: '<svg viewBox="0 0 24 24"><path d="M12 3.6a8.4 8.4 0 0 0 0 16.8c1.2 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.9-1.8h1.6a4.1 4.1 0 0 0 4.1-4.1c0-3.7-3.8-6.7-8.5-6.7z"/><circle cx="8" cy="9" r="1.1" fill="currentColor" stroke="none"/><circle cx="11.6" cy="7" r="1.1" fill="currentColor" stroke="none"/><circle cx="15.4" cy="8.3" r="1.1" fill="currentColor" stroke="none"/><circle cx="8.4" cy="13.1" r="1.1" fill="currentColor" stroke="none"/></svg>',
  brush: '<svg viewBox="0 0 24 24"><path d="M6.5 16.5L12 4.5l5.5 12M8.4 12.5h7.2"/><rect x="5" y="19" width="14" height="2" rx="1" fill="currentColor" stroke="none"/></svg>',
  mark: '<svg viewBox="0 0 24 24"><path d="M15.2 3.6l5.2 5.2-9.4 9.4H5.8v-5.2z"/><path d="M13.2 5.6l5.2 5.2"/><path d="M5.8 18.2h5.2"/><path d="M4 21.2h16" stroke-width="2.4"/></svg>',
  B: '<svg viewBox="0 0 24 24"><path d="M7 5h6.2a3.4 3.4 0 0 1 0 6.8H7zM7 11.8h7.2a3.6 3.6 0 0 1 0 7.2H7z" stroke-width="2.3"/></svg>',
  I: '<svg viewBox="0 0 24 24"><path d="M10 5h7M7 19h7M14 5l-4 14"/></svg>',
  check: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="6.5" height="6.5" rx="1.8"/><path d="M5.2 7.3l1.5 1.5 2.2-2.6"/><path d="M13.5 7.2H21"/><rect x="3.5" y="13.5" width="6.5" height="6.5" rx="1.8"/><path d="M13.5 16.7H21"/></svg>',
  bullet: '<svg viewBox="0 0 24 24"><circle cx="5" cy="6.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="5" cy="17.5" r="1.4" fill="currentColor" stroke="none"/><path d="M10 6.5h11M10 12h11M10 17.5h11"/></svg>',
  num: '<svg viewBox="0 0 24 24"><path d="M10 6.5h11M10 12h11M10 17.5h11"/><path d="M3.5 5.2l1.6-.9v4.4M3.3 14.4a1.6 1.4 0 1 1 2.7 1l-2.7 2.8h3" stroke-width="1.5"/></svg>',
  quote: '<svg viewBox="0 0 24 24"><path d="M4.5 5v14" stroke-width="3"/><path d="M10 8h10.5M10 12.5h10.5M10 17h6.5"/></svg>',
  emoji: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M8.3 14a4.2 4.2 0 0 0 7.4 0"/><circle cx="9.2" cy="9.9" r=".9" fill="currentColor" stroke="none"/><circle cx="14.8" cy="9.9" r=".9" fill="currentColor" stroke="none"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  img: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="9.8" r="1.7"/><path d="M20.5 16l-5-5-8.5 8.5"/></svg>',
  cam: '<svg viewBox="0 0 24 24"><path d="M3.5 8.5a2 2 0 0 1 2-2h2l1.4-2h6.2l1.4 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.6"/></svg>',
  scan: '<svg viewBox="0 0 24 24"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M8 9h8M8 12h8M8 15h5"/></svg>',
  att: '<svg viewBox="0 0 24 24"><path d="M12 5.5v13M5.5 12h13"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5.5v13M5.5 12h13"/></svg>',
  slash: '<svg viewBox="0 0 24 24"><path d="M15.5 4.5l-7 15"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14.5L4 9.5l5-5"/><path d="M4 9.5h9.5a6 6 0 0 1 0 12H9"/></svg>',
  redo: '<svg viewBox="0 0 24 24"><path d="M15 14.5l5-5-5-5"/><path d="M20 9.5h-9.5a6 6 0 0 0 0 12H15"/></svg>',
  hide: '<svg viewBox="0 0 24 24"><path d="M6 9.5l6 6 6-6"/></svg>',
  rec: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="10" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  tags: '<svg viewBox="0 0 24 24"><path d="M4 11.5V5.5a1.5 1.5 0 0 1 1.5-1.5h6l8.5 8.5a1.6 1.6 0 0 1 0 2.3l-4.7 4.7a1.6 1.6 0 0 1-2.3 0z"/><circle cx="8.4" cy="8.4" r="1.3"/></svg>',
  date: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3.2v3.4M16 3.2v3.4"/></svg>',
  U: '<svg viewBox="0 0 24 24"><path d="M7 4.5v6.8a5 5 0 0 0 10 0V4.5M5.5 19.5h13"/></svg>',
  S: '<svg viewBox="0 0 24 24"><path d="M17.5 7.2A4.6 4.6 0 0 0 13 4.5h-2a3.6 3.6 0 0 0 0 7.2h3a3.6 3.6 0 0 1 0 7.2H11a4.6 4.6 0 0 1-4.5-2.7"/></svg>',
  indent: '<svg viewBox="0 0 24 24"><path d="M4 6.5h16M10 12h10M10 17.5h10"/><path d="M4.5 9.5L7 12l-2.5 2.5"/></svg>',
  outdent: '<svg viewBox="0 0 24 24"><path d="M4 6.5h16M10 12h10M10 17.5h10"/><path d="M7 9.5L4.5 12 7 14.5"/></svg>',
  br: '<svg viewBox="0 0 24 24"><path d="M5 5v9a4 4 0 0 0 4 4h9"/><path d="M15 15l3.5 3-3.5 3"/></svg>',
  moveup: '<svg viewBox="0 0 24 24"><path d="M12 19.5V5M6.5 10.5L12 5l5.5 5.5"/></svg>',
  movedown: '<svg viewBox="0 0 24 24"><path d="M12 4.5V19M6.5 13.5L12 19l5.5-5.5"/></svg>',
  align: '<svg viewBox="0 0 24 24"><path d="M4 6.5h16M4 12h10M4 17.5h13"/></svg>',
  code: '<svg viewBox="0 0 24 24"><path d="M9 8.5L5 12l4 3.5M15 8.5L19 12l-4 3.5"/></svg>',
  codeblock: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M8.5 10L6.5 12l2 2M15.5 10l2 2-2 2"/></svg>',
  notelink: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="11" height="14" rx="2"/><path d="M7.5 8h4M7.5 11.5h4"/><path d="M14.5 12.5l4.5 4.5M19 12.5V17h-4.5"/></svg>',
  pagebreak: '<svg viewBox="0 0 24 24"><path d="M4 8.5h16M4 15.5h16" stroke-dasharray="3 3"/><path d="M7 4.5h10M7 19.5h10"/></svg>',
  tex: '<svg viewBox="0 0 24 24"><path d="M5 6.5h6M8 6.5V18M14 9.5l5 5M19 9.5l-5 5"/></svg>',
  sub: '<svg viewBox="0 0 24 24"><path d="M5 5.5v9M13 5.5v9M5 10h8"/><path d="M16 15.5h4l-4 4h4"/></svg>',
  sup: '<svg viewBox="0 0 24 24"><path d="M5 9.5v9M13 9.5v9M5 14h8"/><path d="M16 4.5h4l-4 4h4"/></svg>',
  clear: '<svg viewBox="0 0 24 24"><path d="M5 6.5h9M9.5 6.5L7 19.5"/><path d="M13.5 12.5l6 6M19.5 12.5l-6 6"/></svg>',
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="5.5" width="18" height="13" rx="3"/><path d="M10.5 9.6l4.6 2.4-4.6 2.4z" fill="currentColor" stroke="none"/></svg>',
  md: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M6.6 15V9l2.6 3 2.6-3v6"/><path d="M16.4 9v6M14.4 13l2 2 2-2"/></svg>',
  clip: '<svg viewBox="0 0 24 24"><path d="M19.5 11.5l-7.6 7.6a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.2-2.1l7.2-7.2"/></svg>',
  table: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M3.5 14.8h17M9.2 4.5v15M14.8 4.5v15"/></svg>',
  hr: '<svg viewBox="0 0 24 24"><path d="M4 12h16"/><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="20" cy="12" r="1.2" fill="currentColor" stroke="none"/></svg>',
  fold: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M8.5 10l3.5 3.5 3.5-3.5"/></svg>',
  fixed: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M7.5 9.5h9M7.5 14h6"/></svg>',
  cfg: '<svg viewBox="0 0 24 24"><path d="M3.5 6.5h5.5M13 6.5h7.5M3.5 12h9.5M17 12h3.5M3.5 17.5h5.5M13 17.5h7.5"/><circle cx="11" cy="6.5" r="2.2"/><circle cx="15" cy="12" r="2.2"/><circle cx="11" cy="17.5" r="2.2"/></svg>'
};
const TOOLS = [
  ['plus', 'Agregar'], ['slash', 'Menú'], ['undo', 'Deshacer'], ['check', 'Lista de comprobación'],
  ['img', 'Imagen'], ['H', 'Encabezado'], ['redo', 'Rehacer'], ['brush', 'Color del texto'],
  ['mark', 'Resaltar'], ['tags', 'Etiquetas'], ['date', 'Insertar la fecha'], ['B', 'Negrita'],
  ['I', 'Itálica'], ['U', 'Subrayado'], ['S', 'Tachado'], ['bullet', 'Viñetas'], ['num', 'Lista numérica'],
  ['indent', 'Sangría'], ['outdent', 'Sangría francesa'], ['br', 'Insertar salto de línea'],
  ['moveup', 'Mover la lista hacia arriba'], ['movedown', 'Mover la lista hacia abajo'],
  ['align', 'Alinear texto'], ['fold', 'Sección plegable'], ['quote', 'Cita'], ['code', 'Código'],
  ['codeblock', 'Bloque de código'], ['link', 'Link'], ['notelink', 'Enlace a una nota'],
  ['hr', 'Insertar divisor'], ['pagebreak', 'Salto de página'],
  ['sub', 'Subscript'], ['sup', 'Superscript'], ['clear', 'Quitar formato'],
  /* Nuestras herramientas que UpNote no tiene: van al final del orden. */
  ['att', 'Adjuntar'], ['cam', 'Cámara'], ['scan', 'Escanear documento'], ['clip', 'Archivo'],
  ['table', 'Tabla'], ['emoji', 'Emoji'], ['bg', 'Fondo del párrafo'], ['fixed', 'Bloque fijo'],
  ['rec', 'Grabar audio']
];
/* Paleta unica para color de texto y resaltador. Cada valor esta comprobado:
   el texto pasa 4.5:1 sobre el fondo de su tema y cada resaltado lleva una tinta con 4.5:1 o mas. */
const PAL = [
  { k: 'r', n: 'Rojo',     tx: ['#d6000b', '#ff7077'], bg: ['#fbd9d6', '#4a1d1b'] },
  { k: 'o', n: 'Naranja',  tx: ['#ff9500', '#ff9f0a'], bg: ['#ffeed6', '#291a02'] },
  { k: 'y', n: 'Amarillo', tx: ['#996b00', '#ffd470'], bg: ['#fff1b8', '#443a0c'] },
  { k: 'g', n: 'Verde',    tx: ['#00853e', '#70ffb3'], bg: ['#d5f1dc', '#173a24'] },
  { k: 'b', n: 'Azul',     tx: ['#007aff', '#0a84ff'], bg: ['#d6eaff', '#021529'] },
  { k: 'p', n: 'Rosa',     tx: ['#ff2d55', '#ff375f'], bg: ['#ffdde4', '#29090f'] },
  { k: 'v', n: 'Morado',   tx: ['#af52de', '#bf5af2'], bg: ['#f2e3fa', '#1f0e27'] },
  { k: 'k', n: 'Gris',     tx: ['#5a5a60', '#c7c7cc'], bg: ['#e6e6ea', '#2c2c30'] },
  { k: 't', n: 'Turquesa', tx: ['#00818f', '#70f1ff'], bg: ['#cdf1f5', '#0f3f47'] },
  { k: 'm', n: 'Menta',    tx: ['#00c7be', '#63e6e2'], bg: ['#d6f6f5', '#102524'] },
  { k: 'c', n: 'Cielo',    tx: ['#0068a8', '#7cc4ff'], bg: ['#dcecfb', '#12374f'] },
  { k: 'l', n: 'Lavanda',  tx: ['#5b3fbf', '#c3aaff'], bg: ['#e8e2fb', '#2b2350'] },
  { k: 'd', n: 'Salmón',  tx: ['#b35c1e', '#ffb98a'], bg: ['#fde8d6', '#4a2a12'] },
  { k: 's', n: 'Salvia',   tx: ['#4a6b3a', '#a8cf8e'], bg: ['#e3ecd9', '#26361f'] },
  { k: 'u', n: 'Arena',    tx: ['#8a6a2f', '#e0c48a'], bg: ['#f3ead9', '#3f3524'] },
  { k: 'f', n: 'Fucsia',   tx: ['#b0008f', '#ff8ae8'], bg: ['#f7d8f0', '#4a103f'] },
  { k: 'i', n: 'Índigo',   tx: ['#2f3fa8', '#9aa6ff'], bg: ['#dde1fb', '#1c2450'] }
];
/* Una sola paleta para toda la app: resaltador, color de letra y fondo de bloque.
   Las variables --cd-* y las reglas de bloque se generan de esta misma lista. */
(() => {
  const st = document.createElement('style');
  st.textContent = ':root{' + PAL.map(p => '--cd-' + p.k + ':' + p.bg[0]).join(';') + '}' +
    ':root[data-t=d]{' + PAL.map(p => '--cd-' + p.k + ':' + p.bg[1]).join(';') + '}' +
    PAL.map(p => '.fold[data-c=' + p.k + '],.fixedb[data-c=' + p.k + ']{background:var(--cd-' + p.k + ')}').join('');
  document.head.appendChild(st);
})();
const hlLast = () => { try { return localStorage.getItem('hl.last') || '#ffe680'; } catch (e) { return '#ffe680'; } };
const isDark = () => document.documentElement.getAttribute('data-t') === 'd';
const txPal = () => PAL.map(p => p.tx[isDark() ? 1 : 0]);
/* La paleta que se ve al seleccionar texto es la de Notas de Apple: cinco colores,
   en su orden (Morado, Rosa, Naranja, Menta, Azul), medidos sobre una captura suya.
   Los demas colores siguen definidos para las notas que ya los usaban. */
const APPLE = ['v', 'p', 'o', 'm', 'b'];
/* La paleta entera, no solo los cinco de Apple: Toby la queria completa. */
const txPick = () => PAL.map(p => p.tx[isDark() ? 1 : 0]);
const hlPal = () => PAL.map(p => p.bg[isDark() ? 1 : 0]);
const hlPick = () => PAL.map(p => p.bg[isDark() ? 1 : 0]);
function fgForHl(hex) { const p = PAL.find(x => x.bg[0] === hex || x.bg[1] === hex); return p ? (isDark() ? '#f5f5f7' : '#1c1c1e') : inkOn(hex); }
function fixHlContrast() {
  doc().querySelectorAll('[style*="background"]').forEach(el => {
    const cs = getComputedStyle(el); const bg = rgb2hex(cs.backgroundColor);
    if (!/^#[0-9a-f]{6}$/.test(bg)) return;
    if (contrastOf(rgb2hex(cs.color), bg) >= 4.5) return;
    el.style.color = inkOn(bg);
  });
}
const EMOJIS = ['🙏', '✝️', '📖', '🕊️', '❤️', '✨', '🌿', '🔥', '💡', '⭐', '✅', '📌', '🌅', '🕯️', '👑', '💛', '🌹', '🌱', '☁️', '🎯'];
/* Todas las herramientas estan siempre: no se ocultan, solo se reordenan.
   El orden guardado manda; lo que falte se agrega al final en el orden de UpNote. */
function tbLoad() {
  let sv = []; try { sv = JSON.parse(localStorage.getItem('notas.tb') || '[]'); } catch (e) {}
  if (!Array.isArray(sv)) sv = [];
  const okK = k => TOOLS.some(t => t[0] === k);
  const out = [], seen = new Set();
  sv.forEach(x => { const k = typeof x === 'string' ? x : (x && x.k); if (k && okK(k) && !seen.has(k)) { seen.add(k); out.push(k); } });
  TOOLS.forEach(t => { if (!seen.has(t[0])) out.push(t[0]); });
  return out;
}
/* La barra del editor, como la de Apple Notas: cinco iconos nada mas (Aa, lista de
   comprobacion, tabla, adjuntar y microfono). Todo lo demas sigue existiendo dentro de
   "Formato" (Aa) y de su hoja "Mas herramientas": nada se pierde, solo deja de estar a la vista. */
const BARKEYS = ['fmt', 'check', 'table', 'clip', 'rec'];
const AAICON = '<span class="aa">Aa</span>';
/* La barra: lo que Toby elige en "Personalizar". Aa no se puede quitar porque es
   la puerta a todos los formatos; si no queda nada, vuelven los cinco de siempre. */
function tbBar() {
  let sv = null; try { sv = JSON.parse(localStorage.getItem('notas.tbbar') || 'null'); } catch (e) {}
  const okK = k => TOOLS.some(t => t[0] === k) || k === 'fmt';
  let out = Array.isArray(sv) ? sv.filter(k => okK(k)) : BARKEYS.slice();
  out = [...new Set(out)];
  if (!out.includes('fmt')) out.unshift('fmt');
  if (!out.length) out = BARKEYS.slice();
  return out;
}
function tbRender() { const nm = Object.fromEntries(TOOLS); $('#tools').innerHTML = tbBar().map(k => `<button data-k="${k}" aria-label="${esc(nm[k] || k)}">${k === 'fmt' ? AAICON : ICONS[k]}</button>`).join(''); }
/* Hoja generica de opciones en cuadricula: la usan el "+", la foto y el menu de barra. */
function gridSheet(cls, titulo, opts) {
  document.querySelectorAll('.sheet2.' + cls).forEach(e => e.remove());
  closeMenus();
  const w = document.createElement('div'); w.className = 'sheet2 tools2 ' + cls;
  w.innerHTML = '<div class="box2"><p class="t2">' + esc(titulo) + '</p><div class="tg">' +
    opts.map(o => `<button data-k="${o[0]}" aria-label="${esc(o[1])}"><span class="ti">${ICONS[o[2] || o[0]] || ''}</span><span class="tn">${esc(o[1])}</span></button>`).join('') +
    '</div><div class="row2b"><button class="link" data-close="1">Cerrar</button></div></div>';
  document.body.appendChild(w);
  w.querySelector('[data-close]').onclick = () => w.remove();
  w.onclick = e => { if (e.target === w) w.remove(); };
  w.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => { const k = b.dataset.k; w.remove(); const f = (w._acc || {})[k]; if (f) f(); else runTool(k); });
  return w;
}
/* El "+" de UpNote: video, escaner, archivo, tabla y pegar markdown. */
function insertSheet() {
  const w = gridSheet('ins2', 'Insertar', [['video', 'Insertar video'], ['scan', 'Escanear documento'], ['clip', 'Insertar archivo'], ['table', 'Insertar tabla'], ['md', 'Pegar desde Markdown']]);
  w._acc = { video: embedVideo, md: pasteMarkdown };
  return w;
}
/* El boton de imagen no inserta: pregunta camara o fototeca, como UpNote. */
function photoSheet() {
  const w = gridSheet('pho2', 'Imagen', [['cam', 'Cámara'], ['fot', 'Fototeca']]);
  /* "Fototeca" tiene que abrir el selector de fotos, no volver a abrir esta hoja. */
  w._acc = { cam: () => $('#filecam').click(), fot: () => $('#fileimg').click() };
  return w;
}
async function embedVideo() {
  const u = await dialog('Dirección del video', 'https://');
  if (!u) return;
  const yt = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{6,})/i.exec(u);
  if (yt) { const d = document.createElement('div'); d.className = 'vidb'; d.innerHTML = '<iframe src="https://www.youtube.com/embed/' + esc(yt[1]) + '" allowfullscreen></iframe>'; insertBlock(d); onEdit(); toast('Video insertado'); return; }
  const vm = /vimeo\.com\/(\d+)/i.exec(u);
  if (vm) { const d = document.createElement('div'); d.className = 'vidb'; d.innerHTML = '<iframe src="https://player.vimeo.com/video/' + esc(vm[1]) + '" allowfullscreen></iframe>'; insertBlock(d); onEdit(); toast('Video insertado'); return; }
  doc().focus();
  document.execCommand('insertHTML', false, '<p><a href="' + esc(u) + '">' + esc(u) + '</a></p>');
  onEdit(); toast('Enlace insertado');
}
function mdToHtml(t) {
  const inline = x => esc(x)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  const out = []; let list = null, ord = null;
  const closeAll = () => { if (list) { out.push('</ul>'); list = null; } if (ord) { out.push('</ol>'); ord = null; } };
  for (const raw of String(t).replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/\s+$/, '');
    if (!l.trim()) { closeAll(); continue; }
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) { closeAll(); out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); continue; }
    if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(l))) { closeAll(); out.push('<p class="mdchk">' + (m[1].trim() ? '☑' : '☐') + ' ' + inline(m[2]) + '</p>'); continue; }
    if ((m = /^\s*[-*+]\s+(.*)$/.exec(l))) { if (ord) { out.push('</ol>'); ord = null; } if (!list) { out.push('<ul>'); list = 1; } out.push('<li>' + inline(m[1]) + '</li>'); continue; }
    if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) { if (list) { out.push('</ul>'); list = null; } if (!ord) { out.push('<ol>'); ord = 1; } out.push('<li>' + inline(m[1]) + '</li>'); continue; }
    if ((m = /^>\s?(.*)$/.exec(l))) { closeAll(); out.push('<blockquote>' + inline(m[1]) + '</blockquote>'); continue; }
    if (/^(---|\*\*\*)$/.test(l.trim())) { closeAll(); out.push('<hr>'); continue; }
    closeAll(); out.push('<p>' + inline(l) + '</p>');
  }
  closeAll(); return out.join('');
}
async function pasteMarkdown() {
  const t = await dialog('Pega el Markdown', '');
  if (!t || !t.trim()) return;
  doc().focus();
  document.execCommand('insertHTML', false, mdToHtml(t));
  onEdit(); toast('Markdown pegado');
}
/* Un solo boton "Adjuntar", como en UpNote: la misma hoja para foto, camara, escaner y archivo. */
function attachSheet() {
  document.querySelectorAll('.sheet2.att2').forEach(e => e.remove());
  closeMenus();
  const opts = [['img', 'Imagen'], ['cam', 'Cámara'], ['scan', 'Escanear documento'], ['clip', 'Archivo']];
  const w = document.createElement('div'); w.className = 'sheet2 tools2 att2';
  w.innerHTML = '<div class="box2"><p class="t2">Adjuntar</p><div class="tg">' +
    opts.map(([k, n]) => `<button data-k="${k}" aria-label="${n}"><span class="ti">${ICONS[k]}</span><span class="tn">${n}</span></button>`).join('') +
    '</div><div class="row2b"><button class="link" id="aclose">Cerrar</button></div></div>';
  document.body.appendChild(w);
  w.querySelector('#aclose').onclick = () => w.remove();
  w.onclick = e => { if (e.target === w) w.remove(); };
  w.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => { const k = b.dataset.k; w.remove(); runTool(k); });
  return w;
}
/* Panel de formato, calcado del de Apple Notas: se abre con Aa y trae los estilos de
   parrafo, negrita/cursiva/subrayado/tachado, color de letra, resaltador, listas,
   sangria, cita y enlace. "Mas herramientas" abre la hoja con todas las demas. */
function fmtPanel() {
  selSnapshot();
  document.querySelectorAll('#fmtcard').forEach(e => e.remove());
  closeMenus();
  const nm = Object.fromEntries(TOOLS);
  const w = document.createElement('div'); w.id = 'fmtcard';
  w.innerHTML =
    '<div class="fhead"><b>Formato</b><button class="fx" data-x="1" aria-label="Cerrar">✕</button></div>' +
    '<div class="frow">' + [['H1', 'Título'], ['H2', 'Encabezado'], ['H3', 'Subtítulo'], ['P', 'Cuerpo']]
      .map(x => `<button class="ftxt" data-h="${x[0]}">${x[1]}</button>`).join('') + '</div>' +
    '<div class="frow fm">' +
      '<div class="fseg">' + ['B', 'I', 'U', 'S'].map(k => `<button data-k="${k}" aria-label="${esc(nm[k] || k)}">${k}</button>`).join('') + '</div>' +
      '<button class="fdot" data-p="brush" aria-label="Color del texto"><i style="background:var(--a)"></i></button>' +
      '<button class="fdot" data-p="mark" aria-label="Resaltador"><i style="background:var(--hl)"></i></button>' +
    '</div>' +
    '<div class="frow fm">' +
      '<div class="fseg">' + ['bullet', 'num', 'check'].map(k => `<button data-k="${k}" aria-label="${esc(nm[k] || k)}">${ICONS[k]}</button>`).join('') + '</div>' +
      '<div class="fseg">' + ['outdent', 'indent'].map(k => `<button data-k="${k}" aria-label="${esc(nm[k] || k)}">${ICONS[k]}</button>`).join('') + '</div>' +
      '<div class="fseg">' + ['quote', 'link'].map(k => `<button data-k="${k}" aria-label="${esc(nm[k] || k)}">${ICONS[k]}</button>`).join('') + '</div>' +
    '</div>' +
    '<button class="fmore" data-more="1">Más herramientas</button>';
  document.body.appendChild(w);
  w.onpointerdown = e => { if (e.target.closest('button')) e.preventDefault(); };
  w.querySelector('[data-x]').onclick = () => w.remove();
  w.querySelectorAll('[data-h]').forEach(b => b.onclick = () => { exec('formatBlock', b.dataset.h); markFmt(); });
  w.querySelectorAll('[data-k]').forEach(b => b.onclick = async () => { await runTool(b.dataset.k); markFmt(); });
  w.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { w.remove(); runTool(b.dataset.p); });
  w.querySelector('[data-more]').onclick = () => { w.remove(); toolsSheet(); };
  markFmt();
}
/* Pinta en el panel lo que ya esta puesto donde esta el cursor. */
function markFmt() {
  const q = c => { try { return document.queryCommandState(c); } catch (e) { return false; } };
  /* Con la nota vacia el navegador contesta que si a todo (negrita incluida). Solo se
     marca cuando hay texto de verdad bajo el cursor o una seleccion. */
  const an = getSelection().anchorNode;
  const hayTexto = !!(an && ((an.nodeType === 3 && an.nodeValue.trim()) || (an.nodeType === 1 && an.textContent.trim())));
  const bl = ((document.queryCommandValue('formatBlock') || '').toLowerCase() || 'p');
  $$('#fmtcard [data-h]').forEach(b => b.classList.toggle('on', b.dataset.h.toLowerCase() === bl));
  $$('#fmtcard [data-k]').forEach(b => { const k = b.dataset.k; b.classList.toggle('on', hayTexto && ((k === 'B' && q('bold')) || (k === 'I' && q('italic')) || (k === 'U' && q('underline')) || (k === 'S' && q('strikeThrough')) || (k === 'num' && q('insertOrderedList')) || (k === 'bullet' && q('insertUnorderedList')) || (k === 'check' && q('insertUnorderedList')))); });
  /* El estilo puesto tiene que verse: la fila se corre hasta el. */
  const on = document.querySelector('#fmtcard [data-h].on');
  if (on && on.scrollIntoView) { try { on.scrollIntoView({block: 'nearest', inline: 'center'}); } catch (e) {} }
}
function toolsSheet() {
  document.querySelectorAll('.sheet2').forEach(e => e.remove());
  closeMenus();
  const nm = Object.fromEntries(TOOLS);
  const ks = tbLoad();
  /* Esta hoja se abre de dos maneras: desde el "+" del modo personalizar (para
     meter herramientas en la barra) o desde el panel de formato (para usar una
     herramienta ya). Si venimos del "+", EDITANDO_BARRA esta encendido. */
  const enBarra = () => !!(TB_EDIT || EDITANDO_BARRA);
  const w = document.createElement('div');
  w.className = 'sheet2 tools2' + (enBarra() ? ' editok' : '');
  const dentro = new Set(tbBar());
  w.innerHTML = '<div class="box2"><p class="t2">' + (enBarra() ? 'Agregar a la barra' : 'Todas las herramientas') + '</p><div class="tg">' +
    ks.map(k => `<button data-k="${k}"${enBarra() && dentro.has(k) ? ' class="on"' : ''} aria-label="${esc(nm[k] || k)}"><span class="ti">${ICONS[k]}</span><span class="tn">${esc(nm[k] || k)}</span></button>`).join('') +
    '</div><div class="row2b"><button class="link" id="tclose">' + (enBarra() ? 'Listo' : 'Cerrar') + '</button></div></div>';
  document.body.appendChild(w);
  w.querySelector('#tclose').onclick = () => { w.remove(); EDITANDO_BARRA = false; };
  w.onclick = e => { if (e.target === w) { w.remove(); EDITANDO_BARRA = false; } };
  w.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => {
    const k = b.dataset.k;
    if (k === 'cfg') { w.remove(); tbEdit(); return; }
    if (enBarra()) {
      /* Se queda la hoja abierta para poder meter varias seguidas. */
      const l = tbBar();
      const i = l.indexOf(k);
      if (i >= 0 && k !== 'fmt') l.splice(i, 1); else if (i < 0) l.push(k);
      try { localStorage.setItem('notas.tbbar', JSON.stringify(l)); } catch (e) {}
      if (TB_LIST) { TB_LIST.length = 0; l.forEach(x => TB_LIST.push(x)); }
      tbRender();
      if (TB_EDIT) { const nm2 = Object.fromEntries(TOOLS); document.getElementById('tools').innerHTML = l.map(x => `<button data-k="${x}" class="tbe" aria-label="${esc(nm2[x] || x)}">${ICONS[x]}</button>`).join(''); }
      b.classList.toggle('on', l.includes(k));
      return;
    }
    w.remove(); runTool(k);
  });
  return w;
}
/* El boton del final, como en UpNote: esconde el teclado y la barra. No abre nada. */
function hideBar() {
  document.querySelectorAll('.sheet2').forEach(e => e.remove());
  closeMenus();
  const tb = $('#toolbar'); tb.classList.add('tbhide');
  try { doc().blur(); } catch (e) {}
  const s2 = getSelection(); if (s2) s2.removeAllRanges();
  TB_HIDDEN = true;
}
let TB_HIDDEN = false;
function showBar() { if (!TB_HIDDEN) return; TB_HIDDEN = false; $('#toolbar').classList.remove('tbhide'); }
/* Al tocar un icono de la barra, la seleccion del texto se pierde. Se guarda antes
   para que negrita, subrayado, color y las demas actuen sobre lo que estaba marcado. */
$('#tools').addEventListener('pointerdown', () => { if (!TB_EDIT) selSnapshot(); }, true);
$('#tbmore').onclick = () => { if (TB_HIDDEN) showBar(); else hideBar(); };
$('#tbeditbtn').onclick = () => { showBar(); tbEdit(); };
['pointerdown', 'focusin'].forEach(ev => $('#edscroll').addEventListener(ev, () => showBar(), true));
tbRender();
let TB_TS = 0;
function tbEdit() {
  if (TB_EDIT) return;
  document.querySelectorAll('.sheet2').forEach(e => e.remove());
  document.body.classList.add('tbedit');
  closeMenus();
  setTimeout(() => { if (TB_EDIT) document.querySelectorAll('.sheet2').forEach(e => e.remove()); }, 500);
  TB_EDIT = true; TB_TS = Date.now();
  let L = tbBar(); TB_LIST = L;
  const tools = $('#tools'), bar = $('#toolbar'), docEl = $('#doc');
  const wasEditable = docEl.getAttribute('contenteditable');
  docEl.setAttribute('contenteditable', 'false');
  bar.classList.add('tbedit');
  $('#selbar').classList.add('hidden');
  const done = document.createElement('button'); done.id = 'tbdone2'; done.className = 'tbDone'; done.textContent = 'Listo';
  bar.appendChild(done);
  const nm = Object.fromEntries(TOOLS);
  const render = () => { TB_LIST = L; tools.innerHTML = L.map(k => `<button data-k="${k}" class="tbe" aria-label="${nm[k]}">${ICONS[k]}</button>`).join(''); };
  const save = () => { try { localStorage.setItem('notas.tbbar', JSON.stringify(L)); } catch (e) {} };
  const close = () => {
    TB_EDIT = false; save();
    document.body.classList.remove('tbedit');
    bar.classList.remove('tbedit'); done.remove(); const mb = document.getElementById('tbadd'); if (mb) mb.remove(); tools.removeEventListener('click', quitar); TB_LIST = null;
    if (wasEditable === null) docEl.removeAttribute('contenteditable'); else docEl.setAttribute('contenteditable', wasEditable);
    tbRender(); selUpdate(); TB_TS = Date.now(); toast('Barra guardada');
  };
  /* Un "+" al lado de Listo abre la hoja de siempre; ahi, tocando una, entra en la barra. */
  const mas = document.createElement('button'); mas.id = 'tbadd'; mas.className = 'tbDone'; mas.textContent = '+';
  mas.setAttribute('aria-label', 'Agregar un boton a la barra');
  bar.appendChild(mas);
  mas.onclick = () => { EDITANDO_BARRA = true; toolsSheet(); };
  /* Toque corto en un icono de la barra: lo saca (menos Aa, que es la puerta a todo). */
  const quitar = e => {
    const b = e.target.closest('button'); if (!b) return;
    const k = b.dataset.k; if (!k || k === 'fmt') return;
    L = L.filter(x => x !== k); save(); render();
  };
  tools.addEventListener('click', quitar);
  toast('Arrastra para ordenar. Toca uno para quitarlo; con el + agregas otro.');
  let hold = null, drag = null, x0 = 0;
  const btns = () => [...tools.children];
  const tm = e => { if (drag) e.preventDefault(); };
  const stop = () => {
    if (hold) { clearTimeout(hold); hold = null; }
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); window.removeEventListener('touchmove', tm);
    if (!drag) return;
    const el = drag; drag = null; el.classList.remove('drag');
    const ks = btns().map(b => b.dataset.k);
    if (ks.length === L.length) { L = ks; save(); }
  };
  const move = e => {
    if (hold && Math.abs(e.clientX - x0) > 12) { clearTimeout(hold); hold = null; }
    if (!drag) return;
    e.preventDefault();
    const x = e.clientX;
    for (const o of btns()) { if (o === drag) continue; const b = o.getBoundingClientRect(); if (x >= b.left && x <= b.right) { tools.insertBefore(drag, x > b.left + b.width / 2 ? o.nextSibling : o); break; } }
  };
  tools.addEventListener('pointerdown', e => {
    const b = e.target.closest('button'); if (!b) return;
    x0 = e.clientX;
    hold = setTimeout(() => {
      hold = null; drag = b; b.classList.add('drag');
      window.addEventListener('pointermove', move, {passive: false});
      window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop);
      window.addEventListener('touchmove', tm, {passive: false});
    }, 220);
  });
  tools.addEventListener('pointerup', e => { if (drag) stop(); else if (hold) { clearTimeout(hold); hold = null; } });
  done.onclick = close;
}

let SEL_PANEL = null, SEL_LAST = null, SEL_LAST_T = 0, TB_EDIT = false, TB_LIST = null, EDITANDO_BARRA = false;
function closeMenus() { SEL_PANEL = null; $('#panel').classList.add('hidden'); $('#menu').classList.add('hidden'); }
const doc = () => $('#doc');
function exec(c, v) {
  doc().focus();
  const s = getSelection();
  /* Si el toque en el icono se llevo la seleccion, se recupera la ultima marcada. */
  const guardada = (SEL_PANEL && doc().contains(SEL_PANEL.commonAncestorContainer)) ? SEL_PANEL
    : (SEL_LAST && !SEL_LAST.collapsed && Date.now() - SEL_LAST_T < 600000 && doc().contains(SEL_LAST.commonAncestorContainer) ? SEL_LAST : null);
  if ((!s || !s.rangeCount || s.isCollapsed || !doc().contains(s.getRangeAt(0).commonAncestorContainer)) && guardada) { s.removeAllRanges(); s.addRange(guardada.cloneRange()); }
  document.execCommand('styleWithCSS', false, true); document.execCommand(c, false, v); onEdit();
}
/* ---------- Rango recordado ----------
   El WebView de Android pierde o colapsa la seleccion cuando se toca el panel
   de colores. Guardamos el rango al abrir el panel y el color se aplica a ese
   rango en el DOM, sin depender de execCommand ni del bloque del cursor. */
function selSnapshot() { const s = getSelection(); if (!s || !s.rangeCount) return; const r = s.getRangeAt(0); if (!doc().contains(r.commonAncestorContainer)) return; SEL_PANEL = r.cloneRange(); }
function selTrack() {
  const s = getSelection(); if (!s || !s.rangeCount) return;
  const r = s.getRangeAt(0);
  if (!doc().contains(r.commonAncestorContainer)) return;
  if (r.collapsed) { SEL_LAST = null; return; }
  SEL_LAST = r.cloneRange(); SEL_LAST_T = Date.now();
}
function selLive() { const s = getSelection(); if (!s || !s.rangeCount) return null; const r = s.getRangeAt(0); return doc().contains(r.commonAncestorContainer) ? r : null; }
function blockOfNode(n) { let el = n && (n.nodeType === 1 ? n : n.parentElement); while (el && el.parentElement && el.parentElement !== doc()) el = el.parentElement; return el && el.parentElement === doc() ? el : null; }
/* v52: pintar un rango limpia primero lo que ya hubiera de esa propiedad, para que
   cambiar el color de un resaltado ya escrito reemplace el color en vez de apilar
   tramos dentro de tramos, y para que "quitar" quite de verdad. */
function clearProp(r, prop) {
  const cssProp = prop === 'backgroundColor' ? 'background-color' : prop;
  const els = [...doc().querySelectorAll('[style]')].filter(e => e.style && e.style.getPropertyValue(cssProp));
  for (const e of els) {
    if (!r.intersectsNode(e)) continue;
    const er = document.createRange(); er.selectNodeContents(e);
    const covers = r.compareBoundaryPoints(Range.START_TO_START, er) <= 0 && r.compareBoundaryPoints(Range.END_TO_END, er) >= 0;
    if (!covers) continue;
    e.style.removeProperty(cssProp);
    if (prop === 'backgroundColor') {
      const fgs = hlPal().map(x => rgb2hex(fgForHl(x))).concat(['#1c1c1e', '#f5f5f7']);
      const cur = rgb2hex(e.style.color || '');
      if (cur && fgs.includes(cur)) e.style.removeProperty('color');
    }
    if (!e.getAttribute('style')) { const p = e.parentNode; if (!p) continue; while (e.firstChild) p.insertBefore(e.firstChild, e); p.removeChild(e); }
  }
}
function mergeSpans() {
  const d = doc(); let changed = true, guard = 0;
  while (changed && guard++ < 8) {
    changed = false;
    for (const sp of [...d.querySelectorAll('span[style]')]) {
      const nx = sp.nextSibling;
      if (!nx || nx.nodeType !== 1 || nx.tagName !== 'SPAN' || !nx.getAttribute('style')) continue;
      if (nx.getAttribute('style') !== sp.getAttribute('style')) continue;
      while (nx.firstChild) sp.appendChild(nx.firstChild);
      nx.remove(); changed = true;
    }
  }
}
function paintRange(r, color, prop, fg) {
  prop = prop || 'color';
  clearProp(r, prop);
  if (!color) { mergeSpans(); return 0; }
  const nodes = []; const w = document.createTreeWalker(doc(), NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const t = w.currentNode; if (!t.nodeValue) continue; if (!r.intersectsNode(t)) continue; nodes.push(t); }
  const made = [];
  for (const t of nodes) {
    if (!t.parentNode) continue;
    const a = t === r.startContainer ? r.startOffset : 0;
    const b = t === r.endContainer ? r.endOffset : t.nodeValue.length;
    if (b <= a) continue;
    const mid = t.splitText(a);
    if (!t.nodeValue && t.parentNode) t.remove();
    if (mid.nodeValue.length > b - a) mid.splitText(b - a);
    const sp = document.createElement('span');
    sp.style[prop] = color;
    if (fg && prop === 'backgroundColor') sp.style.color = fg;
    mid.parentNode.insertBefore(sp, mid); sp.appendChild(mid); made.push(sp);
  }
  /* Al cambiar el color de algo ya pintado, el color viejo quedaba como span de afuera y el
     nuevo adentro: se veia bien pero se acumulaba. Si el hijo cubre todo el padre, se limpia el padre. */
  [...doc().querySelectorAll('span[style]')].forEach(sp => {
    const pa = sp.parentElement;
    if (pa && pa !== doc() && pa.style && pa.style.getPropertyValue(prop) && pa.childNodes.length === 1 && pa.firstChild === sp) pa.style.removeProperty(prop);
  });
  [...doc().querySelectorAll('span')].forEach(sp => { if (!sp.getAttribute('style')) { const pa = sp.parentNode; while (sp.firstChild) pa.insertBefore(sp.firstChild, sp); pa.removeChild(sp); } });
  mergeSpans();
  const after = [...doc().querySelectorAll('span[style]')].filter(sp => sp.style.getPropertyValue(prop) && r.intersectsNode(sp));
  if (after.length) { const nr = document.createRange(); nr.setStart(after[0], 0); const last = after[after.length - 1]; nr.setEnd(last, last.childNodes.length); const s = getSelection(); s.removeAllRanges(); s.addRange(nr); }
  return made.length;
}
function inkRange() {
  const live = selLive();
  let r = live && !live.collapsed ? live : null;
  if (!r && SEL_PANEL && !SEL_PANEL.collapsed && doc().contains(SEL_PANEL.commonAncestorContainer)) r = SEL_PANEL.cloneRange();
  if (!r && SEL_LAST && !SEL_LAST.collapsed && Date.now() - SEL_LAST_T < 600000 && doc().contains(SEL_LAST.commonAncestorContainer)) r = SEL_LAST.cloneRange();
  return r && !r.collapsed ? r : null;
}
function setTextColor(color) {
  const r = inkRange();
  if (r) { paintRange(r, color, 'color'); onEdit(); markColors(); markActive(); return; }
  const live = selLive();
  const blk = blockOfNode((live && live.startContainer) || (SEL_PANEL && SEL_PANEL.startContainer));
  if (!blk) { toast('Toca primero el texto'); return; }
  if (color) { blk.style.color = color; }
  else { blk.style.removeProperty('color'); blk.querySelectorAll('span[style],font[color]').forEach(e => { e.style.removeProperty('color'); if (e.tagName === 'FONT') e.removeAttribute('color'); if (e.tagName === 'SPAN' && !e.getAttribute('style')) e.replaceWith(...e.childNodes); else if (e.tagName === 'FONT') e.replaceWith(...e.childNodes); }); }
  onEdit(); markColors(); markActive();
}
function flattenBg() {
  /* Un resaltado nuevo encima de uno viejo quedaba anidado (color viejo afuera, nuevo adentro).
     Se veia bien pero se acumulaba al cambiar de color varias veces. */
  [...doc().querySelectorAll('span[style]')].forEach(sp => {
    const pa = sp.parentElement;
    if (pa && pa !== doc() && pa.style && pa.style.getPropertyValue('background-color') && pa.childNodes.length === 1 && pa.firstChild === sp) pa.style.removeProperty('background-color');
  });
  [...doc().querySelectorAll('span')].forEach(sp => { if (!sp.getAttribute('style')) { const pa = sp.parentNode; while (sp.firstChild) pa.insertBefore(sp.firstChild, sp); pa.removeChild(sp); } });
}
function setHighlight(color) {
  const r = inkRange(); const fg = color ? fgForHl(color) : null;
  if (r) { paintRange(r, color, 'backgroundColor', fg); flattenBg(); onEdit(); markColors(); markActive(); return; }
  S_HL.mode = color || null; S_HL.t = Date.now();
  if (color) { exec('hiliteColor', color); exec('foreColor', fg); }
  else { const s = getSelection(); if (s && !s.isCollapsed) exec('hiliteColor', 'transparent'); }
  flattenBg(); onEdit(); markColors(); markActive();
}
function titleFit() { const t = $('#title'); if (!t) return; t.style.height = 'auto'; const lh = parseFloat(getComputedStyle(t).lineHeight) || 36; t.style.height = Math.min(t.scrollHeight + 2, Math.round(lh * 4.4)) + 'px'; }
window.addEventListener('resize', () => { if (S.view === 'editor') titleFit(); });
async function openNote(id) {
  { const n0 = S.docs.get(id); if (n0 && n0._lk) { if (!(await promptUnlock(n0.folder))) return; } }
  const n = S.docs.get(id); if (!n || n._lk) return; S_HL.mode = null; S.cur = n; $('#title').value = n.title || ''; titleFit(); $('#noteicon').textContent = n.icon || '＋'; doc().innerHTML = n.html || '<p><br></p>'; decorate();
  renderTags();
  const f = S.docs.get(n.folder); $('#edfolder').textContent = f ? f.name : 'Notas'; $('#eddate').textContent = new Date(n.updated).toLocaleString('es', {day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit'});
  const __sc=document.getElementById('edscroll'); if(__sc) __sc.scrollTop=0;
  show('editor'); localUi(n); titleFit(); hydrateMedia(); altoDoc(); setTimeout(altoDoc, 120);
  /* Nota nueva: el cursor va al titulo de una vez, sin temporizador. Con el temporizador el
     toque ya se habia cerrado y Android no abria el teclado: la nota quedaba sin donde escribir. */
  if (!n.html) { const tt = $('#title'); try { tt.focus({preventScroll: true}); tt.setSelectionRange(0, 0); } catch (e) { tt.focus(); } }
  if(__sc){ __sc.scrollTop=0; requestAnimationFrame(()=>{ __sc.scrollTop=0; }); }
  instBar(n); const hl = S.hl; S.hl = ''; if (hl) setTimeout(() => highlightHits(hl), 60);
}
function highlightHits(q) {
  const root = doc(); q = fold(q); let first = null; const nodes = []; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const t = w.currentNode; if (t.parentElement.closest('.bm,.arrow')) continue; if (fold(t.nodeValue).includes(q)) nodes.push(t); }
  for (const t of nodes) {
    const txt = t.nodeValue, low = fold(txt); const frag = document.createDocumentFragment(); let i = 0, j;
    while ((j = low.indexOf(q, i)) >= 0) { frag.appendChild(document.createTextNode(txt.slice(i, j))); const m = document.createElement('mark'); m.className = 'hit'; m.textContent = txt.slice(j, j + q.length); frag.appendChild(m); if (!first) first = m; i = j + q.length; }
    frag.appendChild(document.createTextNode(txt.slice(i))); t.replaceWith(frag);
    const f = t.parentElement && t.parentElement.closest ? null : null;
  }
  root.querySelectorAll('mark.hit').forEach(m => { const f = m.closest('.fold'); if (f) f.dataset.open = '1'; });
  if (first) { first.scrollIntoView({block: 'center', behavior: 'smooth'}); window.__hits = root.querySelectorAll('mark.hit').length; }
}
function stripHits(c) { c.querySelectorAll('mark.hit').forEach(m => m.replaceWith(document.createTextNode(m.textContent))); c.normalize(); }
$('#noteicon').onclick = async () => { if (!S.cur) return; const v = await pickEmoji('Emoji de la nota', S.cur.icon || ''); if (v !== null) { S.cur.icon = v; $('#noteicon').textContent = S.cur.icon || '＋'; await saveDoc(S.cur); refreshLists(); } };
async function newNote() {
  /* El foco se pide aqui, dentro del toque: guardar la nota es asincrono y al volver del
     await Android ya no considera que haya gesto, asi que no abre el teclado. */
  try { const tt = $('#title'); tt.value = ''; tt.focus({preventScroll: true}); } catch (e) {}
  const fd = S.docs.get(S.folder); const fid = fd && fd.type === 'folder' ? S.folder : ([...S.docs.values()].find(d => d.type === 'folder' && !d.deleted && !d.lk) || [...S.docs.values()].find(d => d.type === 'folder' && !d.deleted)).id;
  { const ff = S.docs.get(fid); if (ff && ff.lk && !FK.has(fid)) { if (!(await promptUnlock(fid))) return; } }
  const n = {id: uid(), type: 'note', folder: fid, title: '', html: '', created: Date.now(), updated: Date.now()}; await saveDoc(n); openNote(n.id);
}
let saveT = null;
function onEdit() { clearTimeout(saveT); saveT = setTimeout(flushSave, 700); }
const OKTAGS = new Set(['P', 'DIV', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SPAN', 'FONT', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'HR', 'A', 'TABLE', 'TBODY', 'TR', 'TD', 'MARK', 'BLOCKQUOTE']);
function clean(node) {
  [...node.childNodes].forEach(ch => {
    if (ch.nodeType === 3) return; if (ch.nodeType !== 1) { ch.remove(); return; }
    if (ch.classList.contains('bm')) { ch.remove(); return; }
    clean(ch);
    if (!OKTAGS.has(ch.tagName)) { ch.replaceWith(...ch.childNodes); return; }
    const keep = {class: 1, 'data-c': 1, 'data-open': 1, 'data-blob': 1, 'data-dur': 1, 'data-name': 1, 'data-size': 1, 'data-mime': 1, 'data-bid': 1, 'data-ocr': 1, 'data-cam': 1, 'data-url': 1, 'data-got': 1, 'data-tx': 1, 'data-txfor': 1, 'data-txts': 1, 'data-txt': 1, 'data-prueba': 1, href: 1, style: 1, color: 1};
    const esMini = ch.tagName === 'IMG' && (ch.classList.contains('th') || ch.classList.contains('ic'));
    [...ch.attributes].forEach(a => { if (!keep[a.name] && !(a.name === 'src' && esMini)) ch.removeAttribute(a.name); });
    if (ch.tagName === 'A') { const h = ch.getAttribute('href') || ''; if (!/^(https?:|mailto:)/i.test(h)) ch.removeAttribute('href'); }
    if (ch.hasAttribute('style')) { const st = ch.style, keepS = []; if (st.color) keepS.push('color:' + st.color); if (st.backgroundColor && !/transparent|rgba\(0, 0, 0, 0\)/.test(st.backgroundColor)) keepS.push('background-color:' + st.backgroundColor); if (keepS.length) ch.setAttribute('style', keepS.join(';')); else ch.removeAttribute('style'); }
  });
}
function serialize() { const c = doc().cloneNode(true); stripHits(c); c.querySelectorAll('.bm,.imgb img,.audio *').forEach(x => x.remove()); c.querySelectorAll('[contenteditable]').forEach(e => e.removeAttribute('contenteditable')); c.querySelectorAll('.arrow').forEach(x => x.remove()); c.querySelectorAll('.tblwrap').forEach(w => { const t = w.querySelector('table'); w.replaceWith(t); }); clean(c); return c.innerHTML.replace(/\u200b/g, ''); }
async function flushSave() {
  clearTimeout(saveT); if (!S.cur || !KEY) return; const n = S.cur;
  const html = serialize(), title = $('#title').value;
  if (n.html === html && n.title === title) return;
  n.html = html; n.title = title; if (n.by === 'instinct' && !n.seen) { n.seen = true; delete n.prev; delete n.prevFolder; $('#instbar').classList.add('hidden'); } await saveDoc(n);
}
function decorate() {
  doc().querySelectorAll('.fold,.fixedb,table').forEach(b => {
    if (b.tagName === 'TABLE') { if (b.parentElement.classList.contains('tblwrap')) { if (!b.parentElement.querySelector('.bm')) addBm(b.parentElement); return; } const w = document.createElement('div'); w.className = 'tblwrap'; b.replaceWith(w); w.appendChild(b); addBm(w); return; }
    if (!b.querySelector(':scope > .bm')) addBm(b);
    if (b.classList.contains('fold')) { const fh = b.querySelector('.fh'); if (fh && !fh.querySelector('.arrow')) { const a = document.createElement('span'); a.className = 'arrow'; a.contentEditable = 'false'; fh.prepend(a); } }
  });
  doc().querySelectorAll('.audio,.imgb,.filec,.lnkc').forEach(b => b.contentEditable = 'false');
  fixHlContrast();
}
function addBm(el) { const s = document.createElement('span'); s.className = 'bm'; s.contentEditable = 'false'; s.textContent = '···'; el.appendChild(s); }
doc().addEventListener('click', e => {
  const t = e.target;
  if (t.classList.contains('arrow')) { const f = t.closest('.fold'); f.dataset.open = f.dataset.open === '0' ? '1' : '0'; onEdit(); return; }
  if (t.classList.contains('bm')) { blockMenu(t); return; }
  const li = t.closest('ul.chk li'); if (li && t === li && e.offsetX < 30) { li.classList.toggle('done'); onEdit(); return; }
  const au = t.closest('.audio'); if (au) { playAudio(au); return; }
  const fc = t.closest('.filec'); if (fc) { openFile(fc); return; }
  const a = t.closest('a'); if (a && a.href) { e.preventDefault(); if (window.AndroidBridge && AndroidBridge.openUrl) AndroidBridge.openUrl(a.href); else window.open(a.href, '_blank'); }
});
doc().addEventListener('input', onEdit);
$('#title').addEventListener('input', () => { titleFit(); onEdit(); });
$('#title').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setCaret(doc().firstElementChild || doc(), false); doc().focus(); } });
doc().addEventListener('paste', e => {
  const t = (e.clipboardData.getData('text/plain') || '').trim();
  e.preventDefault();
  if (/^https?:\/\/\S+$/i.test(t)) { const d = document.createElement('div'); d.innerHTML = cardHtml(t, ''); const card = insertBlock(d.firstChild); if (card) fillCard(card); }
  else document.execCommand('insertText', false, t);
  onEdit();
});
const COLS = PAL.map(p => [p.k, p.n, p.bg[0], p.bg[1]]).concat([['n', 'Sin fondo', 'transparent', 'transparent']]);
/* El mismo boton de color sirve para la letra y para el fondo del bloque. */
let CMODE = 'letra';
function blockMenu(h) {
  const el = h.parentElement, isT = el.classList.contains('tblwrap'), isF = el.classList.contains('fold'); const m = $('#menu'); const items = [];
  if (!isT) items.push(['sw']);
  if (!isT) items.push([isF ? 'Convertir en bloque fijo' : 'Convertir en bloque plegable', () => { convertBlock(el); onEdit(); }]);
  if (isT) { items.push(['Agregar fila', () => { const tb = el.querySelector('table'); const r = tb.rows[tb.rows.length - 1].cloneNode(true); r.querySelectorAll('td').forEach(c => c.innerHTML = '<br>'); tb.tBodies[0].appendChild(r); onEdit(); }]); items.push(['Agregar columna', () => { el.querySelectorAll('tr').forEach(r => { const c = document.createElement('td'); c.innerHTML = '<br>'; r.appendChild(c); }); onEdit(); }]); }
  items.push(['Expandir todo', () => { doc().querySelectorAll('.fold').forEach(f => f.dataset.open = '1'); onEdit(); }]);
  items.push(['Contraer todo', () => { doc().querySelectorAll('.fold').forEach(f => f.dataset.open = '0'); onEdit(); }]);
  items.push(['Copiar link', () => copyLink(el)]);
  items.push(['Eliminar', () => { el.remove(); onEdit(); }, 'red']);
  const cur = el.dataset.c || (isF ? 'b' : 'g');
  m.innerHTML = items.map((it, i) => it[0] === 'sw' ? `<div class="colhead">Color del bloque</div>` + COLS.map(c => `<div class="colrow" data-c="${c[0]}"><i class="cdot" style="background:${c[0] === 'n' ? 'transparent' : 'var(--cd-' + c[0] + ')'}"></i><span>${c[1]}</span><b>${cur === c[0] ? '✓' : ''}</b></div>`).join('') : `<div data-i="${i}" class="${it[2] || ''}">${it[0]}</div>`).join('');
  m.style.maxHeight = (((window.visualViewport && visualViewport.height) || innerHeight) - 20) + 'px'; m.classList.remove('hidden'); const r = h.getBoundingClientRect(); m.style.left = Math.max(8, Math.min(innerWidth - 240, r.right - 230)) + 'px'; m.style.top = Math.max(8, Math.min(innerHeight - m.offsetHeight - 10, r.bottom + 4)) + 'px'; m.scrollTop = 0;
  m.querySelectorAll('[data-i]').forEach(d => d.onclick = () => { closeMenus(); items[d.dataset.i][1](); });
  m.querySelectorAll('.colrow').forEach(d => d.onclick = () => { el.dataset.c = d.dataset.c; closeMenus(); onEdit(); });
}
function convertBlock(el) {
  if (el.classList.contains('fold')) { const body = el.querySelector('.fb'); const title = el.querySelector('.ft'); const nb = document.createElement('div'); nb.className = 'fixedb'; if (el.dataset.c) nb.dataset.c = el.dataset.c; nb.innerHTML = '<p><b>' + esc(title ? title.textContent : '') + '</b></p>' + (body ? body.innerHTML : ''); el.replaceWith(nb); decorate(); return nb; }
  const nb = makeFold(el.dataset.c); const first = [...el.children].find(c => !c.classList.contains('bm')); nb.querySelector('.ft').textContent = first ? first.textContent : ''; nb.querySelector('.fb').innerHTML = [...el.children].filter(c => c !== first && !c.classList.contains('bm')).map(c => c.outerHTML).join('') || '<p><br></p>'; el.replaceWith(nb); decorate(); return nb;
}
function makeFold(c) { const f = document.createElement('div'); f.className = 'fold'; f.dataset.open = '1'; if (c) f.dataset.c = c; f.innerHTML = '<div class="fh"><span class="ft"></span></div><div class="fb"><p><br></p></div>'; return f; }
function copyLink(el) {
  if (!el.dataset.bid) { el.dataset.bid = uid().slice(0, 6); onEdit(); }
  const t = `avisos-notas://nota/${S.cur.id}#${el.dataset.bid}`;
  if (window.AndroidBridge && AndroidBridge.copyText) AndroidBridge.copyText(t); else { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); }
  window.__lastLink = t; toast('Link copiado');
}
function insertBlock(node) {
  doc().focus(); const sel = getSelection(); let r; if (sel.rangeCount && doc().contains(sel.anchorNode)) r = sel.getRangeAt(0); else { r = document.createRange(); r.selectNodeContents(doc()); r.collapse(false); }
  let blk = r.startContainer; while (blk && blk.parentNode !== doc()) blk = blk.parentNode;
  if (blk) blk.after(node); else doc().appendChild(node);
  const p = document.createElement('p'); p.innerHTML = '<br>'; node.after(p); decorate(); onEdit(); return node;
}
function setCaret(el, end) { const r = document.createRange(); r.selectNodeContents(el); r.collapse(!end); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
$('#tools').addEventListener('pointerdown', e => e.preventDefault());
$('#tools').addEventListener('click', async e => { if (TB_EDIT) return; const b = e.target.closest('button'); if (!b) return; if (b.dataset.k === 'cfg') { toast('Mantén pulsado para editar la barra'); return; } await runTool(b.dataset.k); });
/* ---- Herramientas de la pantalla "Organizar" de UpNote ---- */
function moveBlock(dir) {
  const el = blockOfCaret(); if (!el) { toast('Toca primero el párrafo'); return; }
  const li = el.closest && el.closest('li');
  if (li) {
    const sib = dir < 0 ? li.previousElementSibling : li.nextElementSibling;
    if (!sib) { toast(dir < 0 ? 'Ya está arriba' : 'Ya está abajo'); return; }
    if (dir < 0) li.parentNode.insertBefore(li, sib); else li.parentNode.insertBefore(sib, li);
    setCaret(li, true); onEdit(); return;
  }
  const sib = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
  if (!sib) { toast(dir < 0 ? 'Ya está arriba' : 'Ya está abajo'); return; }
  if (dir < 0) el.parentNode.insertBefore(el, sib); else el.parentNode.insertBefore(sib, el);
  setCaret(el, true); onEdit();
}
function alignSheet() {
  const w = gridSheet('ali2', 'Alinear texto', [['al-l', 'Izquierda', 'align'], ['al-c', 'Centro', 'align'], ['al-r', 'Derecha', 'align'], ['al-j', 'Justificado', 'align']]);
  w._acc = {
    'al-l': () => exec('justifyLeft'), 'al-c': () => exec('justifyCenter'),
    'al-r': () => exec('justifyRight'), 'al-j': () => exec('justifyFull')
  };
  return w;
}
function wrapCode() {
  const sel = getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed) document.execCommand('insertHTML', false, '<code>' + esc(sel.toString()) + '</code>');
  else { doc().focus(); document.execCommand('insertHTML', false, '<code>&#8203;</code>'); }
  onEdit();
}
function insertCodeBlock() {
  const pre = document.createElement('pre'); pre.className = 'cb'; pre.innerHTML = '<code><br></code>';
  insertBlock(pre); setCaret(pre.querySelector('code')); onEdit();
}
function linkToNote() {
  pickNoteSheet('Enlace a una nota', (n) => {
    doc().focus();
    document.execCommand('insertHTML', false, '<a class="nlink" href="notas://nota/' + esc(n.id) + '" data-n="' + esc(n.id) + '">' + esc(n.title || 'Sin título') + '</a>&nbsp;');
    onEdit(); toast('Enlace a la nota');
  }, S.cur ? S.cur.id : '');
}
async function insertTex() {
  const t = await dialog('Fórmula TeX', '');
  if (!t || !t.trim()) return;
  const sp = document.createElement('span'); sp.className = 'tex'; sp.textContent = t.trim();
  insertBlock(sp); onEdit(); toast('Fórmula guardada como TeX');
}
function renderTags() {
  const row = $('#tagrow'); if (!row) return;
  const n = S.cur; const t = (n && n.tags) || [];
  row.innerHTML = t.length ? t.map(x => '<span class="tag">#' + esc(x) + '</span>').join('') : '';
  row.classList.toggle('hidden', !t.length);
}
async function editTags() {
  const n = S.cur; if (!n) { toast('Abre una nota primero'); return; }
  const v = await dialog('Etiquetas separadas por coma', ((n.tags || []).join(', ')));
  if (v === null) return;
  n.tags = v.split(',').map(x => x.trim().replace(/^#/, '')).filter(Boolean);
  try { await saveDoc(n); } catch (e) { toast('No se pudieron guardar las etiquetas'); return; }
  renderTags(); toast(n.tags.length ? 'Etiquetas guardadas' : 'Etiquetas quitadas');
}
async function runTool(k) {
  if (k === 'mark') {
    /* Primer toque: abre los colores. Segundo toque: apaga el resaltador (regla nueva,
       la de UpNote: el mismo boton que lo prende lo apaga). */
    const p0 = $('#panel');
    const abierto = !p0.classList.contains('hidden') && p0.dataset.t === 'mark';
    if (abierto || S_HL.mode || S_HL.sticky) {
      S_HL.mode = null; S_HL.sticky = false;
      closeMenus(); markActive(); markColors();
      toast('Resaltador apagado');
      return;
    }
    p0.dataset.t = ''; panel('mark'); markColors(); markActive();
    return;
  }
  if (k === 'fmt') { fmtPanel(); return; }
  if (k === 'att' || k === 'plus') { insertSheet(); return; }
  if (k === 'slash') { toolsSheet(); return; }
  if (k === 'rec') { $('#micbtn').click(); return; }
  if (k === 'tags') { await editTags(); return; }
  if (k === 'date') { doc().focus(); document.execCommand('insertText', false, new Date().toLocaleDateString('es', {day: 'numeric', month: 'long', year: 'numeric'})); onEdit(); return; }
  if (k === 'U') { exec('underline'); return; }
  if (k === 'S') { exec('strikeThrough'); return; }
  if (k === 'indent') { exec('indent'); return; }
  if (k === 'outdent') { exec('outdent'); return; }
  if (k === 'br') { doc().focus(); document.execCommand('insertHTML', false, '<br>'); onEdit(); return; }
  if (k === 'moveup' || k === 'movedown') { moveBlock(k === 'moveup' ? -1 : 1); return; }
  if (k === 'align') { alignSheet(); return; }
  if (k === 'code') { wrapCode(); return; }
  if (k === 'codeblock') { insertCodeBlock(); return; }
  if (k === 'notelink') { linkToNote(); return; }
  if (k === 'pagebreak') { const pb = document.createElement('div'); pb.className = 'pb'; insertBlock(pb); onEdit(); return; }
  if (k === 'sub') { exec('subscript'); return; }
  if (k === 'sup') { exec('superscript'); return; }
  if (k === 'clear') { exec('removeFormat'); return; }
  if (k === 'undo') { doc().focus(); document.execCommand('undo'); onEdit(); return; }
  if (k === 'redo') { doc().focus(); document.execCommand('redo'); onEdit(); return; }
  if (k === 'H' || k === 'brush' || k === 'emoji' || k === 'bg') { panel(k); return; }
  /* closeMenus() borra la seleccion guardada; se rescata para que el formato caiga sobre lo marcado. */
  const __sel = SEL_PANEL ? SEL_PANEL.cloneRange() : null;
  closeMenus();
  if (__sel) SEL_PANEL = __sel;
  if (k === 'mark') { const cur = rgb2hex(document.queryCommandValue('hiliteColor') || document.queryCommandValue('backColor')); exec('hiliteColor', cur === '#ffe680' ? 'transparent' : '#ffe680'); }
  else if (k === 'B') exec('bold'); else if (k === 'I') exec('italic');
  else if (k === 'check') { doc().focus(); const an = getSelection().anchorNode; const was = an && (an.nodeType === 1 ? an : an.parentElement).closest('ul.chk'); document.execCommand('insertUnorderedList'); if (!was) { const an2 = getSelection().anchorNode; const ul = an2 && (an2.nodeType === 1 ? an2 : an2.parentElement).closest('ul'); if (ul) ul.className = 'chk'; } onEdit(); }
  else if (k === 'bullet') { doc().focus(); const an = getSelection().anchorNode; const ul = an && (an.nodeType === 1 ? an : an.parentElement).closest('ul.chk'); if (ul) { ul.classList.remove('chk'); onEdit(); } else exec('insertUnorderedList'); }
  else if (k === 'num') exec('insertOrderedList');
  else if (k === 'quote') {
    /* La cita nueva es un parrafo normal con la raya al lado: nada de bloque
       propio, asi el toque y el Enter se comportan como en cualquier linea. */
    doc().focus();
    const an = getSelection().anchorNode;
    const el = an && (an.nodeType === 1 ? an : an.parentElement);
    const q = el && el.closest('p.q');
    if (q) q.classList.remove('q'); else citaPoner();
    onEdit(); markActive();
  }
  else if (k === 'link') { const sel = getSelection(); const saved = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null; const u = await dialog('Dirección del enlace', 'https://'); if (u && /^https?:\/\//i.test(u)) { doc().focus(); if (saved) { sel.removeAllRanges(); sel.addRange(saved); } if (sel.isCollapsed) { const d = document.createElement('div'); d.innerHTML = cardHtml(u, ''); insertBlock(d.firstChild); } else { document.execCommand('createLink', false, u); onEdit(); } } }
  else if (k === 'scan') { if (window.scanOpen) scanOpen(); } else if (k === 'cam') $('#filecam').click(); else if (k === 'img') photoSheet(); else if (k === 'clip') $('#fileany').click();
  else if (k === 'hr') exec('insertHorizontalRule');
  else if (k === 'table') { const t = document.createElement('table'); t.innerHTML = '<tbody><tr><td>Col 1</td><td>Col 2</td><td>Col 3</td></tr>' + '<tr><td><br></td><td><br></td><td><br></td></tr>'.repeat(2) + '</tbody>'; insertBlock(t); }
  else if (k === 'fold') { const f = insertBlock(makeFold()); setCaret(f.querySelector('.ft'), true); }
  else if (k === 'fixed') { const f = document.createElement('div'); f.className = 'fixedb'; f.innerHTML = '<p><br></p>'; insertBlock(f); setCaret(f.querySelector('p')); }
  else if (k === 'bg') { panel('bg'); return; }
  markActive();
}
function blockOfCaret() { const sel = getSelection(); if (!sel.rangeCount) return null; const a = sel.anchorNode; if (!a || !doc().contains(a)) return null; let el = a.nodeType === 1 ? a : a.parentElement; while (el && el.parentElement && el.parentElement !== doc()) el = el.parentElement; return el && el.parentElement === doc() ? el : null; }
function setBlockColor(c) {
  let el = blockOfCaret(); if (!el) { toast('Toca primero el párrafo'); return; }
  if (el.classList.contains('bgb')) {
    if (c === 'n') { const p = document.createElement('p'); p.innerHTML = '<br>'; el.replaceWith(...el.childNodes, p); onEdit(); return; }
    el.dataset.c = c; onEdit(); return;
  }
  if (c === 'n') return;
  const w = document.createElement('div'); w.className = 'bgb'; w.dataset.c = c;
  el.replaceWith(w); w.appendChild(el);
  const p = document.createElement('p'); p.innerHTML = '<br>'; w.after(p);
  setCaret(el, true); onEdit();
}
/* El icono de ajustar vive dentro de la barra: se toca para el aviso y se deja sostenido para editar. */
{ let mh = null, sx = 0, sy = 0; const tools = $('#tools');
  tools.addEventListener('contextmenu', e => { if (e.target.closest('button[data-k="cfg"]')) e.preventDefault(); });
  tools.addEventListener('pointerdown', e => {
    const b = e.target.closest('button[data-k="cfg"]'); if (!b || TB_EDIT) return;
    clearTimeout(mh); sx = e.clientX || 0; sy = e.clientY || 0;
    mh = setTimeout(() => { mh = null; tbEdit(); }, 550);
  });
  tools.addEventListener('pointermove', e => { if (mh && (Math.abs((e.clientX || 0) - sx) > 12 || Math.abs((e.clientY || 0) - sy) > 12)) { clearTimeout(mh); mh = null; } });
  ['pointerup','pointercancel'].forEach(ev => tools.addEventListener(ev, () => { if (mh) { clearTimeout(mh); mh = null; } }));
}
function panel(t) {
  selSnapshot();
  const p = $('#panel'); if (!p.classList.contains('hidden') && p.dataset.t === t) { closeMenus(); return; } p.dataset.t = t;
  if (t === 'H') p.innerHTML = '<div class="cap3">TÍTULO</div><div class="hs"><span data-h="H1">H1</span><span data-h="H2">H2</span><span data-h="H3">H3</span><span data-h="H4">H4</span><span data-h="H5">H5</span><span data-h="H6">H6</span><span data-h="P">Texto</span><button class="pill" id="hcopy">Copiar enlace aquí</button></div>';
  else if (t === 'emoji') p.innerHTML = '<div class="cap3">EMOJI</div><div class="emg">' + EMOJIS.map(x => `<span>${x}</span>`).join('') + '</div>';
  else if (t === 'bg') p.innerHTML = '<div class="cap3">FONDO DEL PÁRRAFO</div><div class="sw" id="swg">' + COLS.map(c => `<i data-c="${c[0]}" aria-label="${c[1]}" style="background:${c[0] === 'n' ? 'transparent' : 'var(--cd-' + c[0] + ')'};${c[0] === 'n' ? 'box-shadow:inset 0 0 0 1px var(--line)' : ''}"></i>`).join('') + '</div>';
  else if (t === 'brush') p.innerHTML = `<div class="phead"><span class="cap3" id="capc">COLOR</span><button class="pill" id="cml" data-m="letra" style="${CMODE === 'letra' ? 'border-color:var(--a);color:var(--a)' : ''}">LETRA</button><button class="pill" id="cmf" data-m="fondo" style="${CMODE === 'fondo' ? 'border-color:var(--a);color:var(--a)' : ''}">FONDO</button></div>` + (CMODE === 'fondo'
    ? '<div class="sw" id="swg">' + COLS.map(c => `<i data-c="${c[0]}" aria-label="${c[1]}" style="background:${c[0] === 'n' ? 'transparent' : 'var(--cd-' + c[0] + ')'};${c[0] === 'n' ? 'box-shadow:inset 0 0 0 1px var(--line)' : ''}"></i>`).join('') + '</div>'
    : `<div class="sw" id="swc">${txPick().map(c => `<i data-c="${c}" style="background:${c}"></i>`).join('')}<i class="xi" data-c="n" aria-label="Sin color"></i></div>`);
  else { const hs = hlPick(); p.innerHTML = `<div class="phead"><span class="cap3" id="caph">RESALTADOR</span><button class="pill" id="psh" data-p="hl">DESACTIVADO</button></div><div class="sw" id="swh">${hs.map(c => `<i data-c="${c}" style="background:${c};color:${fgForHl(c)};text-align:center"><span style="font-style:normal;font-weight:700;font-size:15px;line-height:32px">A</span></i>`).join('')}<i class="xi" data-c="n" aria-label="Sin color"></i></div>`; }
  p.classList.remove('hidden'); p.onpointerdown = e => e.preventDefault(); markColors();
  p.querySelectorAll('[data-h]').forEach(x => x.onclick = () => { exec('formatBlock', x.dataset.h); closeMenus(); });
  const hc = p.querySelector('#hcopy'); if (hc) hc.onclick = () => {
    const id = S.cur ? S.cur.id : '';
    if (!id) { toast('Abre una nota primero'); return; }
    const link = 'notas://nota/' + id;
    try { navigator.clipboard.writeText(link); toast('Enlace copiado'); } catch (e) { toast(link); }
    closeMenus();
  };
  p.querySelectorAll('.emg span').forEach(x => x.onclick = () => { exec('insertText', x.textContent); });
  p.querySelectorAll('#swc i').forEach(x => x.onclick = () => { if (x.dataset.c === 'n') { setTextColor(null); markColors(); markActive(); return; } setTextColor(x.dataset.c); });
  p.querySelectorAll('#cml,#cmf').forEach(b => b.onclick = () => { CMODE = b.dataset.m; const pn = $('#panel'); pn.dataset.t = ''; panel('brush'); });
  p.querySelectorAll('#swg i').forEach(x => x.onclick = () => { setBlockColor(x.dataset.c); markColors(); markActive(); });
  const pf = p.querySelector('#pst'); if (pf) pf.onclick = () => { setTextColor(null); };
  const ph = p.querySelector('#psh'); if (ph) ph.onclick = () => {
    const on = hlActive() || !!S_HL.mode;
    setHighlight(on ? null : hlLast());
    S_HL.sticky = !on;
    markActive(); markColors();
  };
  p.querySelectorAll('#swh i').forEach(x => x.onclick = () => {
    if (x.dataset.c === 'n') { S_HL.sticky = false; S_HL.mode = null; setHighlight(null); markActive(); markColors(); return; }
    try { localStorage.setItem('hl.last', x.dataset.c); } catch (e) {}
    /* Pinta lo seleccionado (aunque ya tenga otro color: paintRange limpia antes) y deja
       el color armado para seguir seleccionando y pintando con el mismo, hasta el segundo toque. */
    setHighlight(x.dataset.c);
    S_HL.mode = x.dataset.c; S_HL.sticky = true; S_HL.t = Date.now();
    markActive(); markColors();
  });
}
const rgb2hex = s => { const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(s || ''); return m ? '#' + [m[1], m[2], m[3]].map(x => (+x).toString(16).padStart(2, '0')).join('') : (s || '').toLowerCase(); };
const S_HL = {mode: null, t: 0, typ: 0, sticky: false};
function hlColor() {
  const sel = getSelection();
  const bgOf = node => { const e = inlineBgEl(node); if (!e) return null; const c = rgb2hex(getComputedStyle(e).backgroundColor); return hlPal().includes(c) ? c : null; };
  if (sel.rangeCount && sel.isCollapsed) { if (S_HL.mode) return S_HL.mode; return bgOf(sel.anchorNode); }
  const an = sel.rangeCount ? sel.getRangeAt(0).startContainer : (SEL_PANEL ? SEL_PANEL.startContainer : null);
  const fromDom = bgOf(an);
  if (fromDom) return fromDom;
  const c = rgb2hex(document.queryCommandValue('hiliteColor') || document.queryCommandValue('backColor'));
  return hlPal().includes(c) ? c : null;
}
function hlActive() { return !!hlColor(); }
function fcActive() { const ink = rgb2hex(getComputedStyle(doc()).color); const fc = rgb2hex(document.queryCommandValue('foreColor')); return !!fc && fc !== ink && txPal().includes(fc); }
function inlineBgEl(n) { let e = n && n.nodeType === 3 ? n.parentElement : n; while (e && e !== doc()) { const b = e.style && e.style.backgroundColor; if (b && !/transparent|rgba\(0, 0, 0, 0\)/.test(b)) return e; e = e.parentElement; } return null; }
function splitOffHighlight() {
  const sel = getSelection(); if (!sel.rangeCount || !sel.isCollapsed || S_HL.mode || !doc().contains(sel.anchorNode)) return;
  const sp = inlineBgEl(sel.anchorNode); if (!sp) return;
  const r = document.createRange(); r.setStart(sel.anchorNode, sel.anchorOffset); r.setEnd(sp, sp.childNodes.length); const tail = r.extractContents();
  const z = document.createTextNode('\u200b'); sp.after(z);
  if (tail.textContent) { const t2 = sp.cloneNode(false); t2.appendChild(tail); z.after(t2); }
  if (!sp.textContent) sp.remove();
  const nr = document.createRange(); nr.setStart(z, 1); nr.collapse(true); sel.removeAllRanges(); sel.addRange(nr);
}
doc().addEventListener('beforeinput', e => { S_HL.typ = Date.now(); if (/^insert(Text|CompositionText|FromPaste|ReplacementText)$/.test(e.inputType)) splitOffHighlight(); });
doc().addEventListener('input', () => { S_HL.typ = Date.now(); });
document.addEventListener('selectionchange', () => { const s = getSelection(); if (S_HL.mode && !S_HL.sticky && s.isCollapsed && Date.now() - S_HL.typ > 400 && Date.now() - S_HL.t > 500) { S_HL.mode = null; markActive(); if (!$("#panel").classList.contains("hidden")) markColors(); } });
function markColors() {
  const fc = rgb2hex(document.queryCommandValue('foreColor')); const act = fcActive(); const hc = hlColor(); const has = !!hc;
  const pf = $('#pst'), ph = $('#psh');
  if (pf) { pf.textContent = act ? 'ACTIVADO' : 'DESACTIVADO'; pf.classList.toggle('act', act); }
  if (ph) { const on = !!S_HL.mode; ph.textContent = on ? 'ACTIVADO' : 'DESACTIVADO'; ph.classList.toggle('act', on); }
  $$('#swc i').forEach(i => i.classList.toggle('sel', act && i.dataset.c === fc));
  $$('#swh i').forEach(i => i.classList.toggle('sel', has && i.dataset.c === hc));
}
function markActive() {
  const q = c => { try { return document.queryCommandState(c); } catch (e) { return false; } };
  const bl = (document.queryCommandValue('formatBlock') || '').toLowerCase(); const an = getSelection().anchorNode; const el = an && (an.nodeType === 1 ? an : an.parentElement);
  $$('#tools button').forEach(b => { const k = b.dataset.k; b.classList.toggle('on', (k === 'mark' && (!!S_HL.mode || (!!selText() && hlActive()))) || (k === 'brush' && fcActive()) || (k === 'B' && q('bold')) || (k === 'I' && q('italic')) || (k === 'num' && q('insertOrderedList')) || (k === 'H' && /^h[1-3]$/.test(bl)) || (k === 'check' && !!(el && el.closest('ul.chk'))) || (k === 'bullet' && !!(el && el.closest('ul:not(.chk)'))) || (k === 'quote' && bl === 'blockquote')); });
  if (!$('#panel').classList.contains('hidden')) markColors();
}
document.addEventListener('selectionchange', () => { if (S.view === 'editor') markActive(); });
/* medios */
function dlSize(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
async function shrinkImage(file, target = 300 * 1024) {
  const bmp = await createImageBitmap(file); const w = bmp.width, h = bmp.height; let maxd = 1600, best = null;
  for (let pass = 0; pass < 7; pass++) {
    const sc = Math.min(1, maxd / Math.max(w, h)); const cw = Math.max(1, Math.round(w * sc)), ch = Math.max(1, Math.round(h * sc));
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cw, ch); cx.drawImage(bmp, 0, 0, cw, ch);
    for (const q of [0.82, 0.72, 0.62, 0.5]) { const b = await new Promise(r => cv.toBlob(r, 'image/jpeg', q)); best = {blob: b, w: cw, h: ch}; if (b.size <= target) return best; }
    maxd = Math.round(maxd * 0.8);
  }
  return best;
}
window.__shrink = shrinkImage;
async function addPhoto(f, kind) {
  try {
    const {blob} = await shrinkImage(f); const id = uid(); await saveBlob(id, new Uint8Array(await blob.arrayBuffer()), 'image/jpeg', f.name);
    const d = document.createElement('div'); d.className = 'imgb' + (kind === 'cover' ? ' cover' : ''); d.dataset.blob = id; d.dataset.name = f.name || 'foto.jpg'; d.dataset.size = blob.size; if (kind !== 'cover') d.dataset.cam = '1';
    d.innerHTML = kind === 'cover' ? '' : `<div class="cap2">${esc(d.dataset.name)} · ${dlSize(blob.size)} (original ${dlSize(f.size)})</div>`;
    if (kind === 'cover') { doc().querySelectorAll('.imgb.cover').forEach(x => x.remove()); doc().prepend(d); onEdit(); } else insertBlock(d);
    hydrateMedia(); toast('Imagen reducida a ' + dlSize(blob.size)); window.__lastImg = {orig: f.size, now: blob.size, kind};
    if (kind !== 'cover') { OCR_SRC.set(id, f); runOcr(); }
  } catch (er) { toast('No pude leer la imagen'); }
}
// Enganche OCR: window.NotasOCR = async (blob) => texto. Cada foto de cámara guarda su texto (cifrado con la nota) en data-ocr.
const OCR_SRC = new Map();
let ocrBusy = false;
async function runOcr() {
  if (ocrBusy || typeof window.NotasOCR !== 'function') return; ocrBusy = true;
  try {
    for (const d of [...doc().querySelectorAll('.imgb[data-cam]:not([data-ocr])')]) {
      let src = OCR_SRC.get(d.dataset.blob); if (!src) { const b = await loadBlob(d.dataset.blob); if (b) src = new Blob([b.bytes], {type: b.mime}); }
      if (!src) continue; let t = ''; try { t = await window.NotasOCR(src); } catch (e) { continue; }
      d.dataset.ocr = (t || '').replace(/\s+/g, ' ').trim(); OCR_SRC.delete(d.dataset.blob); onEdit();
    }
  } finally { ocrBusy = false; }
}
window.__runOcr = runOcr;
$('#fileimg').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await addPhoto(f, 'img'); };
$('#filecam').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await addPhoto(f, 'cam'); };
$('#filecover').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await addPhoto(f, 'cover'); };

$('#fileany').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; const id = uid(); await saveBlob(id, new Uint8Array(await f.arrayBuffer()), f.type || 'application/octet-stream', f.name);
  const d = document.createElement('div'); d.className = 'filec'; d.dataset.blob = id; d.dataset.name = f.name; d.dataset.size = f.size; d.dataset.mime = f.type; d.innerHTML = `<i></i><b>${esc(f.name)}</b><small>${dlSize(f.size)}</small>`; insertBlock(d);
};
async function hydrateMedia() {
  for (const d of doc().querySelectorAll('.imgb[data-blob]')) { if (d.querySelector('img')) continue; const b = await loadBlob(d.dataset.blob); const im = document.createElement('img'); if (b) im.src = URL.createObjectURL(new Blob([b.bytes], {type: b.mime})); else im.alt = 'Imagen aún no descargada (sin internet)'; d.prepend(im); }
  for (const a of doc().querySelectorAll('.audio[data-blob]')) { if (!a.querySelector('.play')) a.innerHTML = `<span class="play"></span><span class="bars"></span><span class="dur">${fmtT(+a.dataset.dur || 0)}</span>`; a.contentEditable = 'false'; }
  for (const a of doc().querySelectorAll('.audio[data-blob]')) { if (+a.dataset.dur > 0) continue; const bb = await loadBlob(a.dataset.blob); if (!bb) continue; try { const au = new Audio(); au.preload = 'metadata'; au.src = URL.createObjectURL(new Blob([bb.bytes], {type: bb.mime})); await new Promise(r => { au.onloadedmetadata = r; au.onerror = r; setTimeout(r, 2500); }); if (au.duration && isFinite(au.duration) && au.duration > 0) { a.dataset.dur = au.duration.toFixed(1); const dd = a.querySelector('.dur'); if (dd) dd.textContent = fmtT(au.duration); onEdit(); } } catch (e) {} }
  for (const a of doc().querySelectorAll('.audio[data-blob]')) paintAttName(a);
  for (const el of doc().querySelectorAll('.imgb[data-name],.filec[data-name]')) paintAttName(el);
  for (const el of doc().querySelectorAll('.lnkc')) { if (el.dataset.got !== '1' && (!el.querySelector('img.th') || !(el.dataset.name || '').trim() || el.dataset.name === linkHost(el.dataset.url || ''))) { if (fillCard(el)) onEdit(); } }
  doc().querySelectorAll('.lnkc img.ic').forEach(i => i.addEventListener('error', () => i.remove()));
  for (const c of doc().querySelectorAll('.filec,.imgb,.lnkc')) c.contentEditable = 'false';
}
const fmtT = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
let curAudio = null;
async function playAudio(el) {
  if (curAudio) { curAudio.pause(); curAudio.el.classList.remove('on'); const same = curAudio.el === el; curAudio = null; if (same) return; }
  const b = await loadBlob(el.dataset.blob); if (!b) { toast('Audio aún no descargado (sin internet)'); return; }
  const a = new Audio(URL.createObjectURL(new Blob([b.bytes], {type: b.mime}))); a.el = el; el.classList.add('on'); curAudio = a; a.onended = () => { el.classList.remove('on'); curAudio = null; }; window.__audioPlayed = (window.__audioPlayed || 0) + 1; a.play().catch(() => toast('No se pudo reproducir'));
}
async function openFile(el) {
  const b = await loadBlob(el.dataset.blob); if (!b) { toast('Archivo aún no descargado (sin internet)'); return; }
  if (window.AndroidBridge && AndroidBridge.saveFile) { AndroidBridge.saveFile(el.dataset.name || 'archivo', b.mime || 'application/octet-stream', b64(b.bytes)); toast('Guardado en Descargas'); }
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([b.bytes], {type: b.mime})); a.download = el.dataset.name || 'archivo'; a.click(); }
}
/* grabacion */
let rec = null;
$('#micbtn').onclick = async () => {
  if (rec) return; closeMenus();
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({audio: true}); } catch (e) { toast('Sin permiso de micrófono'); return; }
  const mt = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(stream, mt ? {mimeType: mt, audioBitsPerSecond: 32000} : {}); const chunks = []; mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  const ac = new (window.AudioContext || window.webkitAudioContext)(); const an = ac.createAnalyser(); an.fftSize = 128; ac.createMediaStreamSource(stream).connect(an); const data = new Uint8Array(an.frequencyBinCount);
  const t0 = Date.now(); rec = {mr, stream, ac, chunks, t0, mt: mt || 'audio/webm'}; $('#micbtn').classList.add('on'); mr.start(500); $('#recsheet').classList.remove('hidden');
  const cv = $('#wave'), cx = cv.getContext('2d');
  rec.raf = setInterval(() => { an.getByteFrequencyData(data); cx.clearRect(0, 0, 440, 80); cx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--a'); for (let i = 0; i < 44; i++) { const v = data[i % data.length] / 255; const h = 4 + v * 70; cx.fillRect(i * 10, 40 - h / 2, 5, h); } $('#rectime').textContent = fmtT((Date.now() - t0) / 1000); }, 90);
};
$('#recstop').onclick = async () => {
  if (!rec) return; const r = rec; rec = null; clearInterval(r.raf); $('#micbtn').classList.remove('on');
  const done = new Promise(res => r.mr.onstop = res); r.mr.stop(); await done; r.stream.getTracks().forEach(t => t.stop()); r.ac.close(); $('#recsheet').classList.add('hidden');
  const blob = new Blob(r.chunks, {type: r.mt}); const dur = (Date.now() - r.t0) / 1000; const id = uid();
  await saveBlob(id, new Uint8Array(await blob.arrayBuffer()), r.mt.split(';')[0], 'nota-de-voz');
  const d = document.createElement('div'); d.className = 'audio'; d.dataset.blob = id; d.dataset.dur = dur.toFixed(1); insertBlock(d); hydrateMedia(); window.__lastAudio = {id, size: blob.size, dur};
  /* La nota ya esta guardada: el texto de la transcripcion llega despues, sin bloquear nada. */
  d.dataset.tx = isLocalDoc(S.cur) ? 'local' : 'pend';
  await flushSave(); toast(isLocalDoc(S.cur) ? 'Audio guardado y cifrado (carpeta local: no se transcribe)' : 'Audio guardado y cifrado'); txKick();
};
/* ---------- Tema ---------- */
const nativeDark = () => { try { if (window.AndroidBridge && AndroidBridge.isDark) return !!AndroidBridge.isDark(); } catch (e) {} return matchMedia('(prefers-color-scheme: dark)').matches; };
/* v52: la barra de estado y la de navegacion las pinta el lado nativo. La app le dice
   el color de la pantalla que esta mostrando para que el fondo llegue hasta arriba,
   como en Telegram, en claro y en oscuro. */
const toHex6 = v => {
  v = String(v || '').trim();
  if (/^#[0-9a-f]{3}$/i.test(v)) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v);
  if (m) return '#' + [1, 2, 3].map(i => (+m[i]).toString(16).padStart(2, '0')).join('');
  return '';
};
function syncBars() {
  try {
    if (!(window.AndroidBridge && AndroidBridge.bars)) return;
    const cs = getComputedStyle(document.documentElement);
    const v = S.view;
    const raw = (v === 'editor' || v === 'lock') ? cs.getPropertyValue('--bg') : cs.getPropertyValue('--gbg');
    const col = toHex6(raw) || (isDark() ? '#000000' : '#ffffff');
    AndroidBridge.bars(col, isDark() ? 'd' : 'l');
  } catch (e) {}
}
function applyTheme() { const t = S.theme === 'auto' ? (nativeDark() ? 'd' : 'l') : (S.theme === 'dark' ? 'd' : 'l'); document.documentElement.dataset.t = t; syncBars(); }
window.themeChanged = applyTheme;
if (!localStorage.getItem('themeV15')) { localStorage.setItem('themeV15', '1'); localStorage.removeItem('notas.theme'); S.theme = 'auto'; }
$('#themebtn').onclick = () => { S.theme = {auto: 'light', light: 'dark', dark: 'auto'}[S.theme]; localStorage.setItem('notas.theme', S.theme); applyTheme(); toast('Tema: ' + {auto: 'automático', light: 'claro', dark: 'oscuro'}[S.theme]); };
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
/* ---------- Cableado ---------- */
const tryUnlock = () => { if (!$('#pw').value && !$('#pw2').value && bioOn()) bioLogin(); else unlock(); };
$('#unlock').onclick = tryUnlock; $('#pw').addEventListener('keydown', e => { if (e.key === 'Enter') tryUnlock(); }); $('#pw2').addEventListener('keydown', e => { if (e.key === 'Enter') unlock(); });
$('#backfolders').onclick = () => { const fd = S.docs.get(S.folder); const up = fd && fd.type === 'folder' ? parentOf(fd) : null; if (up) { S.folder = up; renderList(); } else show('folders'); }; $('#backlist').onclick = () => { flushSave(); show('list'); };
async function deleteAllNotes() {
  const live = [...S.docs.values()].filter(d => d.type === 'note' && !d.deleted); if (!live.length) { toast('No hay notas que eliminar'); return; }
  if (!confirm('¿Eliminar TODAS las notas (' + live.length + ')? Irán a Eliminadas.')) return;
  if (!confirm('Última confirmación: se eliminarán ' + live.length + ' notas de todas las carpetas. ¿Continuar?')) return;
  for (const n of live) { n.deleted = true; await saveDoc(n); } renderFolders(); toast('Todas las notas eliminadas');
}
$('#delnote').onclick = deleteCurrentNote; $('#sharenote').onclick = () => { if (S.cur) shareNote(S.cur.id); }; $('#sharebtn').onclick = () => { if (S.cur) shareNote(S.cur.id); };
const ICO_SCAN = '<svg viewBox="0 0 24 24"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8"/><path d="M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8"/><path d="M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16"/><path d="M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M7 12h10"/></svg>';
const ICO_PIN = '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 3.5 3.5H6.5L10 10z"/><path d="M12 13.5V20"/></svg>';
const ICO_SHARE = '<svg viewBox="0 0 24 24"><path d="M12 3.5v11"/><path d="M8.2 7.3L12 3.5l3.8 3.8"/><path d="M5.5 12.5v7A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5v-7"/></svg>';
$('#notemenu').onclick = e => { if (!S.cur) return; const rc = e.currentTarget.getBoundingClientRect(); const n = S.cur; const items = [{fila: [
    {t: 'Escanear', ic: ICO_SCAN, fn: () => { if (window.scanOpen) scanOpen(); }},
    {t: n.pinned ? 'Desfijar' : 'Fijar', ic: ICO_PIN, fn: async () => { n.pinned = !n.pinned; await saveDoc(n); refreshLists(); toast(n.pinned ? 'Nota fijada' : 'Nota desfijada'); }},
    {t: 'Compartir', ic: ICO_SHARE, fn: () => $('#sharenote').click()}
  ]}, [`Solo en este teléfono${isLocalDoc(n) ? '<b class="mk">✓</b>' : ''}`, () => toggleNoteLocal(n)], ['Renombrar', () => renameNote(n)]];
  if (n.by === 'instinct' && !n.seen) items.push(['Deshacer cambio de Instinct', () => instUndo(n)]);
  items.push(['Historial de cambios', () => instHistory(n)]);
  items.push(['Cambiar el icono de la nota', () => $('#noteicon').click()]);
  
  items.push(['Eliminar nota', () => $('#delnote').click(), 'red']); menu(items, rc.right - 200, rc.bottom + 4); }; $('#newnote').onclick = newNote; $('#newnotef').onclick = newNote; $('#lockbtn').onclick = lockApp; $('#lsearch').oninput = renderList;
$('#newfolder').onclick = async () => { const n = await dialog('Nombre de la carpeta'); if (n && n.trim()) { await saveDoc({id: uid(), type: 'folder', name: n.trim(), icon: '', created: Date.now()}); renderFolders(); } };
$('#gsearch').oninput = e => { const q = e.target.value, res = searchDocs(q), g = $('#gresults'); HLQ = q.trim(); g.classList.toggle('hidden', !q.trim()); g.innerHTML = noteRows(res); g.querySelectorAll('.nrow').forEach(r => r.onclick = e => { if (e.target.closest('.ndots')) { noteMenu(r.dataset.n, r); return; } S.folder = 'all'; S.hl = q.trim(); openNote(r.dataset.n); }); };
document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu,#panel,#tools,.bm,.row2')) closeMenus(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); else { applyTheme(); if (KEY) { pullNeeded = true; kick(); ping(); processInbox(); } } });
/* API local (busqueda futura solo sobre datos locales descifrados) y pruebas */
window.Notas = {search: q => searchDocs(q).map(d => ({id: d.id, title: d.title, snippet: plain(d.html).slice(0, 120)})), state: S, saveDoc, saveBlob, loadBlob, kick, pull, flushSave, chip, db: DB, unlocked: () => !!KEY};
(async () => { applyTheme(); await DB.open(); history.replaceState({v: 'lock'}, '', '#lock'); setView('lock'); chip(); })();

/* cursor siempre visible sobre teclado + barra */
function keepCaret() {
  const ed = document.getElementById('doc'); const s = getSelection(); if (!s.rangeCount || !ed.contains(s.anchorNode)) return;
  const r = s.getRangeAt(0).cloneRange(); r.collapse(false); let rc = r.getClientRects()[0]; if (!rc) { const sp = document.createElement('span'); sp.appendChild(document.createTextNode('\u200b')); r.insertNode(sp); rc = sp.getBoundingClientRect(); sp.remove(); ed.normalize(); }
  const sc = document.getElementById('edscroll'), tb = document.getElementById('toolbar').getBoundingClientRect(), top = sc.getBoundingClientRect().top + 8;
  const vv = window.visualViewport, bottomLimit = Math.min(tb.top, vv ? vv.height + vv.offsetTop : innerHeight) - 28;
  if (rc.bottom > bottomLimit) sc.scrollTop += rc.bottom - bottomLimit + 4; else if (rc.top < top) sc.scrollTop -= top - rc.top + 4;
}
document.addEventListener('selectionchange', () => { if (document.activeElement && document.activeElement.id === 'doc') requestAnimationFrame(keepCaret); });
document.getElementById('doc').addEventListener('input', () => { requestAnimationFrame(keepCaret); altoDoc(); });
document.getElementById('doc').addEventListener('focus', () => setTimeout(keepCaret, 350));
if (window.visualViewport) visualViewport.addEventListener('resize', () => setTimeout(keepCaret, 80));
window.__keepCaret = keepCaret;

/* ---------- El cursor va donde se toca, tambien debajo de un bloque ----------
   Un bloque con formato (fondo de parrafo, bloque plegable, tabla, lista) ocupa
   su relleno y se traga el toque: el cursor se queda dentro y desde ahi no se
   puede seguir escribiendo debajo. Aqui manda el toque: debajo de todo el texto
   el cursor se va al final, y sobre el relleno de un bloque se pone en el texto
   que tiene dentro. Enter al final de un bloque sale a un parrafo nuevo, y el
   atras tambien sale. */
const WRAPS = '.bgb,.fold,.fixedb,.tblwrap,blockquote,ul.chk,ol,ul,table';
function wrapDe(el) { const b = el && el.closest ? el.closest(WRAPS) : null; return b && doc().contains(b) ? b : null; }
function parrafoDespuesDe(bloque) {
  let p = bloque.nextElementSibling;
  if (p && p.tagName === 'P' && !p.textContent.trim() && !p.querySelector('img,table,.bgb,.fold,.fixedb,.tblwrap')) return p;
  p = document.createElement('p'); p.innerHTML = '<br>'; bloque.after(p); return p;
}
function ponCursor(nodo, alFinal) {
  const r = document.createRange(); r.selectNodeContents(nodo); r.collapse(!alFinal);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  try { doc().focus({preventScroll: true}); } catch (e) { doc().focus(); }
}
/* La cita: un parrafo con clase, sin envoltorio ni trato especial. */
function citaPoner() {
  const s = getSelection(); if (!s.rangeCount) return;
  const an = s.anchorNode; const el = an && (an.nodeType === 1 ? an : an.parentElement);
  let p = el && el.closest('p');
  if (!p || p.parentElement !== doc()) { document.execCommand('formatBlock', false, 'P'); const a2 = getSelection().anchorNode; const e2 = a2 && (a2.nodeType === 1 ? a2 : a2.parentElement); p = e2 && e2.closest('p'); }
  if (p && p.parentElement === doc()) p.classList.add('q');
}
/* Enter al final de una cita: sale a un parrafo normal debajo, como en Apple. */
function salirDeCitaSiToca() {
  const s = getSelection(); if (!s.rangeCount || !s.isCollapsed) return false;
  const r = s.getRangeAt(0); const n = r.startContainer;
  const el = n.nodeType === 1 ? n : n.parentElement;
  const p = el && el.closest('p.q'); if (!p) return false;
  const resto = document.createRange(); resto.selectNodeContents(p);
  try { resto.setStart(r.endContainer, r.endOffset); } catch (_) { return false; }
  if (resto.toString().replace(/\u200b/g, '').trim()) return false;
  const np = document.createElement('p'); np.innerHTML = '<br>'; p.after(np);
  ponCursor(np, false); onEdit(); return true;
}
/* Si la nota termina en un bloque, se le deja un parrafo detras: asi siempre
   hay donde tocar y donde escribir debajo, sin depender del navegador. */
function parrafoDespuesDeTodo() {
  const d = doc(); const ult = d.lastElementChild;
  if (ult && ult.matches(WRAPS)) parrafoDespuesDe(ult);
}
function cursorAlFinal() {
  const d = doc();
  if (!d.children.length) { const p = document.createElement('p'); p.innerHTML = '<br>'; d.appendChild(p); }
  let ult = d.lastElementChild;
  if (ult.matches(WRAPS)) ult = parrafoDespuesDe(ult);
  ponCursor(ult, true); onEdit();
}
function cursorEnBloque(b, y) {
  const dentro = [...b.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6')].filter(e => !e.closest('.bm'));
  let mejor = b, dist = 1e9;
  for (const e of dentro) { const r = e.getBoundingClientRect(); const dd = Math.abs((r.top + r.bottom) / 2 - y); if (dd < dist) { dist = dd; mejor = e; } }
  const r = mejor.getBoundingClientRect();
  ponCursor(mejor, y > (r.top + r.bottom) / 2);
}
/* El alto del texto llega hasta abajo: si no, el hueco de debajo es del marco y
   el toque ahi no pone el cursor en ningun sitio. */
let altoT = 0;
function altoDoc() {
  clearTimeout(altoT);
  altoT = setTimeout(() => {
    const d = doc(), sc = $('#edscroll'); if (!d || !sc) return;
    const usado = d.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    const alto = Math.max(220, sc.clientHeight - usado - 90);
    if (Math.abs((parseFloat(d.style.minHeight) || 0) - alto) > 4) d.style.minHeight = alto + 'px';
  }, 120);
}
/* El toque no se cancela: si se cancela, el WebView se queda con el gesto a
   medias y el cursor tarda en aparecer (eso era el "se traba" de la cita). Se
   deja pasar el toque normal y, en el siguiente cuadro, se pone el cursor donde
   toca. Asi el gesto termina siempre. */
$('#edscroll').addEventListener('pointerdown', e => {
  const d = doc(); if (!d) return;
  const t = e.target;
  if (t.closest && t.closest('#title,.trow,#tagrow,#localrow,#instbar')) return;
  const b = wrapDe(t);
  const abajo = e.clientY > d.getBoundingClientRect().bottom - 2;
  const enRelleno = b && (t === b || !(t.textContent || '').trim());
  if (!enRelleno && !abajo) return;
  const y = e.clientY;
  requestAnimationFrame(() => { if (enRelleno) cursorEnBloque(b, y); else cursorAlFinal(); });
}, {passive: true, capture: true});
doc().addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  if (salirDeCitaSiToca()) { e.preventDefault(); return; }
  const s = getSelection(); if (!s.rangeCount || !s.isCollapsed) return;
  const r = s.getRangeAt(0);
  const b = wrapDe(r.startContainer); if (!b) return;
  const resto = document.createRange(); resto.selectNodeContents(b);
  try { resto.setStart(r.endContainer, r.endOffset); } catch (_) { return; }
  if (resto.toString().replace(/\u200b/g, '').trim()) return;   // queda texto: que parta el navegador
  e.preventDefault();
  const p = parrafoDespuesDe(b);
  ponCursor(p, false); onEdit();
});
/* Salir del bloque con el atras del telefono. */
function salirDelBloque() {
  if (salirDeCitaSiToca()) return true;
  const s = getSelection(); if (!s || !s.rangeCount) return false;
  const b = wrapDe(s.getRangeAt(0).startContainer); if (!b) return false;
  const p = parrafoDespuesDe(b);
  ponCursor(p, false); onEdit(); return true;
}
if (window.visualViewport) visualViewport.addEventListener('resize', () => setTimeout(altoDoc, 90));
window.addEventListener('resize', () => setTimeout(altoDoc, 90));

/* nunca permitir desplazamiento lateral de la app (focus/scrollIntoView en pantallas fuera de vista) */
['#app', 'html', 'body'].forEach(s => { const e = document.querySelector(s); if (e) e.addEventListener('scroll', () => { if (e.scrollLeft) e.scrollLeft = 0; }, {passive: true}); });
document.querySelectorAll('.screen').forEach(e => e.addEventListener('scroll', () => { if (e.scrollLeft) e.scrollLeft = 0; }, {passive: true}));
window.addEventListener('scroll', () => { if (window.scrollX) window.scrollTo(0, window.scrollY); }, {passive: true});
if (window.visualViewport) visualViewport.addEventListener('scroll', () => { if (visualViewport.offsetLeft) window.scrollTo(0, window.scrollY); });

bioUi();
if (!localStorage.getItem('manualLock') && remOn()) setTimeout(async () => { if (KEY) return; let p = ''; try { p = AndroidBridge.remGet(); } catch (e) {} if (p) { await unlock(p); if (!KEY) { try { AndroidBridge.remClear(); } catch (e) {} } } else if (bioOn()) bioLogin(); }, 300);
else if (bioOn()) setTimeout(() => { if (!KEY) bioLogin(); }, 1200);

/* ---------- Compartir solo la selección ---------- */
function selText() { const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return ''; const d = $('#doc'); const r = sel.getRangeAt(0); if (!d || !d.contains(r.commonAncestorContainer)) return ''; return sel.toString().replace(/\u00a0/g, ' ').trim(); }
function selUpdate() { const b = $('#selbar'); if (!b) return; if (TB_EDIT) { b.classList.add('hidden'); return; } const on = S.view === 'editor' && !!selText(); b.classList.toggle('hidden', !on); const t = $('#tools'); if (t) t.classList.toggle('hidden', on); }
document.addEventListener('selectionchange', () => { selTrack(); selUpdate(); });
(() => { const b = $('#sharesel'); if (!b) return; for (const x of [b, $('#delsel'), $('#colorsel'), $('#marksel'), $('#selb'), $('#seli'), $('#selu')]) { if (!x) continue; x.addEventListener('pointerdown', e => e.preventDefault()); x.addEventListener('mousedown', e => e.preventDefault()); }
  for (const [id, k] of [['#selb', 'B'], ['#seli', 'I'], ['#selu', 'U']]) { const el = $(id); if (el) el.onclick = () => runTool(k); }
  const openP = t => { const p = $('#panel'); if (!p.classList.contains('hidden') && p.dataset.t === t) { closeMenus(); return; } p.dataset.t = ''; panel(t); };
  $('#colorsel').onclick = () => openP('brush'); $('#marksel').onclick = () => openP('mark');
  $('#delsel').onclick = () => { const t = selText(); if (!t) return; if (!confirm('¿Borrar el texto seleccionado (' + t.length + ' caracteres)? Puedes deshacer con el botón de deshacer del teclado.')) return; doc().focus(); document.execCommand('delete'); onEdit(); selUpdate(); toast('Texto borrado'); };
  b.onclick = async () => { const t = selText(); if (!t) return; if (!localStorage.getItem('shareWarn')) { if (!confirm('Al compartir, el contenido sale SIN cifrar hacia la app que elijas. ¿Continuar?')) return; localStorage.setItem('shareWarn', '1'); }
    if (window.AndroidBridge && AndroidBridge.shareOut) { let r = ''; try { r = AndroidBridge.shareOut('', t, '[]'); } catch (e) { r = 'ERR|' + e; } shareReport(r, 0); }
    else if (navigator.share) { try { await navigator.share({text: t}); } catch (e) {} } else { try { await navigator.clipboard.writeText(t); toast('Texto copiado'); } catch (e) {} } }; })();

/* ---------- Adjuntos: mantener presionado = Compartir / Borrar ---------- */
/* ---- Lector de PDF dentro de la app, sin red y sin librerias de terceros ---- */
async function openAttachment(el) {
  if (el.classList.contains('lnkc')) { const u = el.dataset.url || (el.querySelector('a') || {}).href || ''; if (u) { if (window.AndroidBridge && AndroidBridge.openUrl) AndroidBridge.openUrl(u); else window.open(u, '_blank'); } return; }
  const mime = (el.dataset.mime || '').toLowerCase();
  const name = (el.dataset.name || '').toLowerCase();
  const esPdf = mime === 'application/pdf' || /\.pdf$/.test(name);
  if (esPdf && window.AndroidBridge && AndroidBridge.pdfOpen) { await openPdfViewer(el); return; }
  if (el.classList.contains('imgb')) { const b = await loadBlob(el.dataset.blob); if (b) { const im = el.querySelector('img'); if (im && im.src) return; } }
  shareAttachment(el);
}
async function openPdfViewer(el) {
  const b = await loadBlob(el.dataset.blob);
  if (!b) { toast('Este PDF aún no está descargado en este teléfono'); return; }
  let n = -1;
  try { n = AndroidBridge.pdfOpen(b64(b.bytes)); } catch (e) { n = -1; }
  if (!n || n < 1) { try { AndroidBridge.pdfClose(); } catch (e) {} toast('No se pudo abrir el PDF'); return; }
  document.querySelectorAll('#pdfview').forEach(x => x.remove());
  const ov = document.createElement('div'); ov.id = 'pdfview';
  ov.innerHTML = '<header><button id="pdfclose" class="link">Cerrar</button><b id="pdftitle"></b><span id="pdfnum" class="mono">1 / ' + n + '</span></header><div id="pdfbody"></div>';
  document.body.appendChild(ov);
  ov.querySelector('#pdftitle').textContent = el.dataset.name || 'PDF';
  const body = ov.querySelector('#pdfbody');
  /* Se dibuja a la resolucion del zoom, no se estira la imagen: por eso al acercar se ve nitido. */
  /* Base en pixeles de pantalla, no en puntos CSS: asi la pagina ya se ve nitida al abrir. */
  const DPR = Math.min(3, window.devicePixelRatio || 2);
  const BASE = Math.max(700, Math.round(Math.min(innerWidth, 900) * DPR * 1.15));
  let escala = 1;
  const anchoDe = () => Math.min(3200, Math.round(BASE * escala));
  const draw = (d) => {
    if (d.dataset.done) return; d.dataset.done = '1';
    let out = ''; try { out = AndroidBridge.pdfPage(+d.dataset.i, anchoDe()); } catch (e) { out = ''; }
    if (out) { d.querySelector('img').src = 'data:image/jpeg;base64,' + out; d.classList.remove('fail'); }
    else d.classList.add('fail');
  };
  const io = ('IntersectionObserver' in window) ? new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) draw(e.target); }), {root: body, rootMargin: '800px'}) : null;
  for (let i = 0; i < n; i++) {
    const d = document.createElement('div'); d.className = 'pdfp'; d.dataset.i = i;
    const im = document.createElement('img'); im.alt = 'Página ' + (i + 1); d.appendChild(im);
    body.appendChild(d);
    if (io) io.observe(d); else draw(d);
  }
  let ult = 1;
  body.addEventListener('scroll', () => {
    /* la pagina que manda es la primera cuyo borde inferior pasa del centro de la vista */
    const centro = body.scrollTop + body.clientHeight / 3;
    let i = 1;
    for (const d of body.querySelectorAll('.pdfp')) { if (d.offsetTop <= centro) i = +d.dataset.i + 1; }
    i = Math.min(n, Math.max(1, i));
    if (i !== ult) { ult = i; ov.querySelector('#pdfnum').textContent = i + ' / ' + n; }
  });
  /* Zoom: los botones dan pasos y el pellizco de dos dedos da cualquier valor entre 1 y 5.
     Al soltar se vuelve a dibujar cada pagina visible a la resolucion nueva. */
  const MAXZ = 5;
  const pinta = (s) => { escala = Math.min(MAXZ, Math.max(1, s)); body.style.setProperty('--pw', Math.round(100 * escala) + '%'); };
  const repinta = () => {
    pinta(escala);
    body.querySelectorAll('.pdfp').forEach(d => {
      const r = d.getBoundingClientRect();
      const cerca = r.bottom > -600 && r.top < innerHeight + 600;
      if (cerca) { d.dataset.done = ''; d.classList.remove('fail'); d.querySelector('img').removeAttribute('src'); draw(d); }
    });
  };
  /* En la compilacion de prueba el lector puede arrancar ya acercado (config.zoom),
     para poder fotografiar la nitidez sin depender de un gesto. */
  const z0 = Number((window.NOTAS_CONFIG && NOTAS_CONFIG.zoom) || 1) || 1;
  pinta(z0 > 1 ? z0 : 1);
  /* Sin botones: dos toques seguidos acercan y otros dos vuelven a la pagina entera. */
  let ultTap = 0;
  body.addEventListener('click', e => {
    if (e.target.closest && e.target.closest('a')) return;
    const t = Date.now();
    if (t - ultTap < 1000) { ultTap = 0; pinta(escala < 1.5 ? 2.5 : 1); repinta(); }
    else ultTap = t;
  });
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  let pellizco = null;
  body.addEventListener('touchstart', e => { if (e.touches.length === 2) { pellizco = { d: dist(e.touches), s: escala }; e.preventDefault(); } }, {passive: false});
  body.addEventListener('touchmove', e => {
    if (!pellizco || e.touches.length !== 2) return;
    e.preventDefault();
    pinta(pellizco.s * (dist(e.touches) / Math.max(1, pellizco.d)));
  }, {passive: false});
  const suelta = e => { if (pellizco && e.touches.length < 2) { pellizco = null; repinta(); } };
  body.addEventListener('touchend', suelta);
  body.addEventListener('touchcancel', suelta);
  const cerrar = () => { try { AndroidBridge.pdfClose(); } catch (e) {} if (io) io.disconnect(); ov.remove(); };
  ov.querySelector('#pdfclose').onclick = cerrar;
}
async function shareAttachment(el) {
  const b = await loadBlob(el.dataset.blob); if (!b) { toast('Este adjunto aún no está descargado en este teléfono'); return; }
  const name = (el.dataset.name || b.name || 'archivo').replace(/[^\w.\- ]/g, '_'); const ext = EXTM[(b.mime || '').split(';')[0]] || 'bin';
  const nm = /\.[A-Za-z0-9]{2,5}$/.test(name) && name !== 'nota-de-voz' ? name : (name === 'nota-de-voz' ? 'audio' : 'archivo') + '.' + ext;
  const files = [{n: nm, m: (b.mime || 'application/octet-stream').split(';')[0], d: b64(b.bytes)}];
  if (!localStorage.getItem('shareWarn')) { if (!confirm('Al compartir, el contenido sale SIN cifrar hacia la app que elijas. ¿Continuar?')) return; localStorage.setItem('shareWarn', '1'); }
  if (window.AndroidBridge && AndroidBridge.shareOut) { const go = () => { let r = ''; try { r = AndroidBridge.shareOut('', '', JSON.stringify(files)); } catch (e) { r = 'ERR|' + e; } shareReport(r, 1); }; sheet('Se compartirá 1 archivo', [nm + ' · ' + dlSize(b.bytes.length)], [['Abrir Compartir', go], ['Cancelar']]); }
  else toast('Compartir solo funciona en la app');
}
/* v52: mover una imagen, un archivo o una nota de voz a otra carpeta.
   Se saca a una nota nueva en la carpeta destino y se quita de la nota actual. */
/* v53: enviar cualquier adjunto (imagen, nota de voz, archivo) a otra nota */
function pickNoteSheet(title, cb, excludeId) {
  const w = sheet(title, [], [['Cancelar']]);
  const bx = w.querySelector('.box2');
  const inp = document.createElement('input'); inp.id = 'pickq2'; inp.placeholder = 'Buscar nota'; inp.autocomplete = 'off';
  const ul = document.createElement('div'); ul.className = 'pickl';
  const rowb = bx.querySelector('.row2b');
  bx.insertBefore(inp, rowb); bx.insertBefore(ul, rowb);
  const all = () => [...S.docs.values()].filter(d => d.type === 'note' && !d.deleted && !d._lk && d.id !== excludeId).sort((a, b) => b.updated - a.updated);
  const draw = () => {
    const q = inp.value.trim().toLowerCase(); ul.innerHTML = '';
    const list = all().filter(n => !q || (n.title || '').toLowerCase().includes(q)).slice(0, 30);
    if (!list.length) { ul.innerHTML = '<div class="empty">Sin notas</div>'; return; }
    list.forEach(n => { const b = document.createElement('button'); b.className = 'pickb'; b.dataset.n = n.id; b.textContent = n.title || 'Sin título'; b.onclick = () => { w.remove(); cb(n); }; ul.appendChild(b); });
  };
  inp.oninput = draw; draw();
}
function attBlock(el) {
  const cp = el.cloneNode(true); cp.removeAttribute('contenteditable'); delete cp.dataset.lp; delete cp.dataset.mv;
  return cp.tagName === 'DIV' ? cp.outerHTML : '<p>' + cp.outerHTML + '</p>';
}
async function sendAttachmentToNote(el) {
  const src = S.cur; if (!src) return;
  pickNoteSheet('Enviar a otra nota', async (t) => {
    await flushSave();
    const block = attBlock(el);
    const tgt = S.docs.get(t.id); if (!tgt) return;
    tgt.html = (tgt.html && tgt.html !== '<p><br></p>' ? tgt.html : '') + block;
    tgt.updated = Date.now();
    try { await saveDoc(tgt); } catch (e) { toast('No se pudo enviar'); return; }
    try { for (const b of blobIdsOf(block)) if (await DB.get('blobs', b)) await enqueue('blob', b); } catch (e) {}
    if (S.view === 'list') renderList();
    toast('Adjunto enviado a "' + (tgt.title || 'Sin título') + '"');
  }, src.id);
}
/* v65: cada adjunto (imagen, archivo, audio) puede llevar su nombre, y ese nombre
   cuenta para el buscador: se puede buscar "Pepito Perez" y sale la nota que lo tiene. */
function attName(el) { return (el.dataset.name || '').trim(); }
function paintAttName(el) {
  const nm = attName(el);
  if (el.classList.contains('audio')) {
    let s = el.querySelector('.nm');
    if (!s) { s = document.createElement('span'); s.className = 'nm'; el.insertBefore(s, el.firstChild); }
    s.textContent = nm || 'Audio';
    return;
  }
  if (el.classList.contains('imgb')) {
    const cap = el.querySelector('.cap2');
    const sz = el.dataset.size ? dlSize(+el.dataset.size) : '';
    if (!cap && !nm && !sz) return;
    let c = cap;
    if (!c) { c = document.createElement('div'); c.className = 'cap2'; el.appendChild(c); }
    c.textContent = [nm, sz].filter(Boolean).join(' · ');
    return;
  }
  if (el.classList.contains('filec')) { const b = el.querySelector('b'); if (b) b.textContent = nm || 'Archivo'; }
  if (el.classList.contains('lnkc')) { const b = el.querySelector('.tx b'); if (b) b.textContent = nm || linkHost(el.dataset.url || '') || 'Enlace'; }
}
async function renameAttachment(el, after) {
  const esEnlace = el.classList.contains('lnkc');
  const v = await dialog(esEnlace ? 'Renombrar enlace' : 'Renombrar adjunto', attName(el));
  if (v === null) return;
  const t = v.trim();
  if (t) el.dataset.name = t; else delete el.dataset.name;
  paintAttName(el);
  after();
  toast(t ? 'Adjunto renombrado' : 'Adjunto sin nombre');
}
async function moveAttachmentTo(el) {
  const n = S.cur; if (!n) return;
  const fs = [...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted);
  if (!fs.length) { toast('No hay otra carpeta'); return; }
  fs.sort((a, b) => folderPath(a.id).map(x => x.name).join(' / ').localeCompare(folderPath(b.id).map(x => x.name).join(' / '), 'es'));
  const rc = el.getBoundingClientRect();
  menu(fs.map(f => [('— '.repeat(Math.max(0, folderPath(f.id).length - 1))) + esc(f.name) + (f.lk ? ' ' + LSVG : ''), async () => {
    if (f.lk && !FK.has(f.id)) { if (!(await promptUnlock(f.id))) return; }
    await flushSave();
    const mk = el.dataset.mv || (el.dataset.mv = 'mv' + Math.random().toString(36).slice(2));
    const live = $('#doc [data-mv="' + mk + '"]') || (el.isConnected ? el : null);
    if (!live) { toast('El adjunto ya no está en la nota'); return; }
    const cp = live.cloneNode(true); cp.removeAttribute('contenteditable'); delete cp.dataset.lp; delete cp.dataset.mv;
    const html = cp.tagName === 'DIV' ? cp.outerHTML : '<p>' + cp.outerHTML + '</p>';
    const nn = {id: uid(), type: 'note', folder: f.id, title: '', html, created: Date.now(), updated: Date.now()};
    try { await saveDoc(nn); } catch (e) { toast('No se pudo mover'); return; }
    live.remove(); if (S.cur && S.cur.id === n.id) n.html = doc().innerHTML; await saveDoc(n);
    try { for (const b of blobIdsOf(nn.html)) if (await DB.get('blobs', b)) await enqueue('blob', b); } catch (e) {}
    hydrateMedia(); onEdit();
    toast('Adjunto movido a ' + f.name);
  }]), Math.min(rc.left, innerWidth - 240), Math.max(10, rc.top - 10));
}
(() => {
  let tm = null, sx = 0, sy = 0, moved = false;
  const openAt = el => {
    /* el teclado sube porque el area editable se queda con el foco: se suelta antes de abrir el menu */
    try { doc().blur(); } catch (e) {}
    try { const s = getSelection(); if (s) s.removeAllRanges(); } catch (e) {}
    const rc = el.getBoundingClientRect();
    const x = Math.min(Math.max(8, rc.left), innerWidth - 232);
    const y = rc.top > 220 ? rc.top - 8 : Math.min(rc.bottom + 8, innerHeight - 190);
    if (el.classList.contains('lnkc')) menu([['Abrir', () => openAttachment(el)], ['Renombrar', () => renameAttachment(el, onEdit)], ['Quitar de la nota', () => { el.remove(); onEdit(); toast('Enlace quitado'); }, 'red']], x, y);
    else menu([['Abrir', () => openAttachment(el)], ['Renombrar', () => renameAttachment(el, onEdit)], ['Compartir fuera de la app', () => shareAttachment(el)], ['Enviar a otra nota', () => sendAttachmentToNote(el)], ['Mover a otra carpeta', () => moveAttachmentTo(el)], ['Borrar adjunto', () => { if (confirm('¿Borrar este adjunto de la nota?')) { el.remove(); onEdit(); toast('Adjunto borrado'); } }, 'red']], x, y);
  };
  const start = e => { const el = e.target.closest && e.target.closest('.imgb,.filec,.audio,.lnkc'); if (!el || !$('#doc').contains(el)) return; const p = e.touches ? e.touches[0] : e; sx = p.clientX; sy = p.clientY; moved = false; clearTimeout(tm); tm = setTimeout(() => { tm = null; el.dataset.lp = '1'; openAt(el); }, 550); };
  /* La pulsacion larga abre el menu desde el temporizador; el toque corto lo abre desde el
     click, que es lo unico que llega siempre (el toque del sistema puede traer un movimiento
     minimo y entonces el temporizador se cancela). */
  const stop = () => { clearTimeout(tm); tm = null; };
  const d = $('#doc'); d.addEventListener('pointerdown', start); d.addEventListener('pointerup', stop); d.addEventListener('pointercancel', () => { clearTimeout(tm); tm = null; });
  d.addEventListener('pointermove', e => { if (tm && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) { moved = true; clearTimeout(tm); tm = null; } });
  d.addEventListener('contextmenu', e => { if (e.target.closest && e.target.closest('.imgb,.filec,.audio,.lnkc')) e.preventDefault(); });
  d.addEventListener('click', e => { const el = e.target.closest && e.target.closest('[data-lp]'); if (el) { delete el.dataset.lp; e.stopPropagation(); e.preventDefault(); } }, true);
  /* Toque corto en un adjunto: abre su menu. En el telefono el toque llega por touchend,
     que es lo que el WebView entrega siempre; el click queda para el navegador. */
  let ultimoAdj = 0;
  const abreAdjunto = el => { const t = Date.now(); if (t - ultimoAdj < 600) return; ultimoAdj = t; openAt(el); };
  d.addEventListener('touchend', e => {
    const el = e.target.closest && e.target.closest('.imgb,.filec,.audio');
    if (!el || !$('#doc').contains(el) || moved) return;
    e.preventDefault();
    abreAdjunto(el);
  }, {passive: false});
  d.addEventListener('click', e => {
    const el = e.target.closest && e.target.closest('.imgb,.filec,.audio');
    if (!el || !$('#doc').contains(el)) return;
    e.preventDefault(); e.stopPropagation();
    abreAdjunto(el);
  });
})();

const sortLbl = () => { const el = document.querySelector('#lsort .slbl'); if (el) el.textContent = NORDER === 'fecha' ? 'Fecha' : 'Nombre'; };
$('#lsort').onclick = () => { NORDER = NORDER === 'fecha' ? 'nombre' : 'fecha'; try { localStorage.setItem('norder', NORDER); } catch (e) {} renderList(); sortLbl(); toast(NORDER === 'fecha' ? 'Ordenado por fecha' : 'Ordenado por nombre'); };
sortLbl();
$('#lsearchbtn').onclick = () => { $('#lsearch').focus(); };
const lm = $('#listmenu'); if (lm) lm.onclick = e => listMenu(e.currentTarget);
$('#lsearchx').onclick = () => { $('#lsearch').value = ''; renderList(); $('#lsearch').focus(); };

/* ---------- v52: modo seleccion y mover entre carpetas ---------- */
let SELM = null;
function selEnter(id) {
  if (!SELM) { SELM = new Set(); const bt = document.querySelector('#list .bottom'); if (bt) bt.classList.add('hidden'); }
  if (id) SELM.add(id);
  renderList();
}
function selToggle(id) {
  if (!SELM) return;
  if (SELM.has(id)) SELM.delete(id); else SELM.add(id);
  if (!SELM.size) { selExit(); return; }
  renderList();
}
function selExit() {
  SELM = null;
  const bt = document.querySelector('#list .bottom'); if (bt) bt.classList.remove('hidden');
  const sm = $('#selmode'); if (sm) sm.classList.add('hidden');
  const nl = $('#notelist'); if (nl) nl.classList.remove('selmode');
  renderList();
}
function selBarUi() {
  const m = $('#selmode'); if (!m) return;
  m.classList.remove('hidden');
  const c = $('#selcount'); if (c) c.textContent = SELM.size + (SELM.size === 1 ? ' nota' : ' notas');
}
if ($('#selcancel')) $('#selcancel').onclick = () => selExit();
if ($('#selmove')) $('#selmove').onclick = async () => {
  if (!SELM || !SELM.size) return;
  const ids = [...SELM];
  const fs = [...S.docs.values()].filter(d => d.type === 'folder' && !d.deleted && d.id !== S.folder);
  if (!fs.length) { toast('No hay otra carpeta'); return; }
  fs.sort((a, b) => folderPath(a.id).map(x => x.name).join(' / ').localeCompare(folderPath(b.id).map(x => x.name).join(' / '), 'es'));
  const rc = $('#selmove').getBoundingClientRect();
  menu(fs.map(f => [('— '.repeat(Math.max(0, folderPath(f.id).length - 1))) + esc(f.name) + (f.lk ? ' ' + LSVG : ''), async () => {
    if (f.lk && !FK.has(f.id)) { if (!(await promptUnlock(f.id))) return; }
    let n = 0;
    for (const id of ids) {
      const d = S.docs.get(id); if (!d || d._lk || d.folder === f.id) continue;
      d.folder = f.id; try { await saveDoc(d); n++; } catch (e) {}
    }
    selExit(); refreshLists();
    toast(n + (n === 1 ? ' nota movida a ' : ' notas movidas a ') + f.name);
  }]), Math.min(rc.left, innerWidth - 240), Math.max(10, rc.top - 10));
};

/* ---------- v50/v51: nota y carpeta locales (solo en este teléfono) ---------- */
const PH_SVG = '<svg viewBox="0 0 12 20" width="9" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="1.5" y="1.2" width="9" height="17.6" rx="2.3"/><path d="M4.7 16.4h2.6"/></svg>';
const PHS = '<svg class="phf" viewBox="0 0 12 20" aria-hidden="true"><rect x="1.5" y="1.2" width="9" height="17.6" rx="2.3"/><path d="M4.7 16.4h2.6"/></svg>';
function folderIsLocal(id) { let f = S.docs.get(id), g = 0; while (f && g++ < 30) { if (f.local) return true; f = f.parent ? S.docs.get(f.parent) : null; } return false; }
function isLocalDoc(d) { if (!d) return false; if (d.local) return true; if (d.type === 'note' && d.folder) return folderIsLocal(d.folder); if (d.type === 'folder' && d.parent) return folderIsLocal(d.parent); return false; }
function localUi(n) {
  const row = $('#localrow'); if (row) row.classList.toggle('hidden', !n);
  const on = isLocalDoc(n), forced = !!(n && !n.local && on);
  const sw = $('#localsw'); if (sw) { sw.classList.toggle('on', on); sw.setAttribute('aria-checked', on ? 'true' : 'false'); sw.classList.toggle('lock', forced); }
  const sub = $('#localsub'); if (sub) sub.textContent = forced ? 'La carpeta no se sube' : 'No se sube al servidor';
  const ph = $('#titleph');
  if (ph) {
    ph.classList.toggle('hidden', !on);
    if (on) { const t = $('#title'); const lh = t ? (parseFloat(getComputedStyle(t).lineHeight) || 36) : 36; ph.style.marginTop = Math.max(0, Math.round((lh - 15) / 2)) + 'px'; }
    else ph.style.marginTop = '';
  }
}
function localAsk(kind) {
  const carp = kind === 'carpeta';
  const t1 = carp ? 'Esta carpeta no se subirá.' : 'Esta nota no se subirá.';
  const t2 = carp ? 'Lo que tenga dentro se queda solo aquí. Si pierdes el teléfono, se pierde.' : 'Si pierdes el teléfono, se pierde.';
  return new Promise(res => {
    const w = document.createElement('div'); w.id = 'lask';
    w.innerHTML = '<div class="lask-box"><p class="lask-t">' + t1 + '</p><p class="lask-s">' + t2 + '</p><div class="lask-b"><button id="lask-yes" class="pri">Sí, solo aquí</button><button id="lask-no" class="sec">Mejor que se guarde</button></div></div>';
    document.body.appendChild(w);
    const fin = v => { w.remove(); res(v); };
    w.querySelector('#lask-yes').onclick = () => fin(true);
    w.querySelector('#lask-no').onclick = () => fin(false);
  });
}
async function unqueueSubtree(fid) {
  for (const d of [...S.docs.values()]) {
    if ((d.type === 'note' && d.folder === fid) || (d.type === 'folder' && d.parent === fid)) {
      await unqueueItem('doc', d.id);
      for (const b of blobIdsOf(d.html || '')) await unqueueItem('blob', b);
      if (d.type === 'folder') await unqueueSubtree(d.id);
    }
  }
}
async function syncSubtree(fid) {
  for (const d of [...S.docs.values()]) {
    if ((d.type === 'note' && d.folder === fid) || (d.type === 'folder' && d.parent === fid)) {
      await enqueue('doc', d.id);
      for (const b of blobIdsOf(d.html || '')) if (await DB.get('blobs', b)) await enqueue('blob', b);
      if (d.type === 'folder') await syncSubtree(d.id);
    }
  }
}
async function toggleNoteLocal(n) {
  if (!n.local && isLocalDoc(n)) { toast('Esta nota está dentro de una carpeta que no se sube'); return; }
  if (n.local) {
    delete n.local; await saveDoc(n);
    for (const b of blobIdsOf(n.html)) if (await DB.get('blobs', b)) await enqueue('blob', b);
  } else {
    if (!localStorage.getItem('localAsk')) {
      const ok = await localAsk('nota');
      if (!ok) { toast('Se seguirá guardando en el servidor'); return; }
      try { localStorage.setItem('localAsk', '1'); } catch (e) {}
    }
    n.local = 1; await saveDoc(n);
  }
  if (S.cur && S.cur.id === n.id) { localUi(n); titleFit(); }
  refreshLists();
  toast(isLocalDoc(n) ? 'Solo en este teléfono' : 'Esta nota se guardará en el servidor');
}
async function toggleFolderLocal(f) {
  if (!f.local && isLocalDoc(f)) { toast('Esta carpeta está dentro de una que no se sube'); return; }
  if (f.local) {
    delete f.local; await saveDoc(f); await syncSubtree(f.id);
  } else {
    if (!localStorage.getItem('localAskF')) {
      const ok = await localAsk('carpeta');
      if (!ok) { toast('Se seguirá guardando en el servidor'); return; }
      try { localStorage.setItem('localAskF', '1'); } catch (e) {}
    }
    f.local = 1; await saveDoc(f); await unqueueSubtree(f.id);
  }
  renderFolders(); if (S.view === 'list') renderList();
  toast(isLocalDoc(f) ? 'La carpeta no se sube' : 'La carpeta se guardará en el servidor');
}
if ($('#localsw')) $('#localsw').onclick = async () => {
  const n = S.cur; if (!n || !n.id || !KEY) return;
  if (!n.local && isLocalDoc(n)) { toast('Esta nota está dentro de una carpeta que no se sube'); return; }
  await flushSave();
  await toggleNoteLocal(n);
};

/* ---------- Transcripcion de las notas de voz (Whisper en el servidor) ----------
   El audio se guarda y se cifra como siempre; la transcripcion va aparte, en
   segundo plano, para que la nota se pueda usar desde el primer segundo.
   El audio se parte en trozos que van en paralelo: el texto empieza a salir con
   el primer trozo y se va completando solo. Carpetas locales (las que no suben):
   el audio no sale del telefono y la nota se queda sin texto. Sin internet la
   transcripcion espera y sale cuando el telefono avisa que hay conexion; no se
   revisa la red en bucle. */
const TXCFG = () => (window.NOTAS_CONFIG && NOTAS_CONFIG.tx) || null;
let txCorriendo = false, txAvisoCuota = false;

function txTexto(w, el, texto, pendiente) {
  let tx = w.querySelector('.tx[data-txfor="' + el.dataset.blob + '"]');
  if (!tx && texto) { tx = document.createElement('div'); tx.className = 'tx'; tx.setAttribute('data-txfor', el.dataset.blob); el.after(tx); }
  if (!tx) return;
  tx.textContent = texto;
  tx.classList.toggle('pend', !!pendiente);
  if (!texto) tx.remove();
}
function txUnir(a, b) {
  a = (a || '').trim(); b = (b || '').trim();
  if (!a) return b; if (!b) return a;
  const x = a.split(/\s+/), y = b.split(/\s+/);
  let k = 0;
  for (let i = Math.min(12, x.length, y.length); i > 0; i--) {
    if (x.slice(-i).join(' ').toLowerCase() === y.slice(0, i).join(' ').toLowerCase()) { k = i; break; }
  }
  return (x.join(' ') + ' ' + y.slice(k).join(' ')).trim();
}
async function txActualizar(nota, blobId, fn) {
  const w = document.createElement('div'); w.innerHTML = nota.html || '';
  const el = w.querySelector('.audio[data-blob="' + blobId + '"]'); if (!el) return;
  fn(el, w);
  nota.html = w.innerHTML; nota.updated = Date.now();
  await saveDoc(nota);
  if (S.cur === nota) {
    const live = doc().querySelector('.audio[data-blob="' + blobId + '"]'); if (!live) return;
    const nuevo = w.querySelector('.tx[data-txfor="' + blobId + '"]');
    const viejo = doc().querySelector('.tx[data-txfor="' + blobId + '"]');
    if (nuevo) { const c = nuevo.cloneNode(true); if (viejo) viejo.replaceWith(c); else live.after(c); }
    else if (viejo) viejo.remove();
    if (el.dataset.tx) live.dataset.tx = el.dataset.tx; else delete live.dataset.tx;
    if (el.dataset.txts) live.dataset.txts = el.dataset.txts;
  }
}
function txPendiente() {
  for (const d of S.docs.values()) {
    if (d.type !== 'note' || d.deleted || d._lk || !d.html) continue;
    const w = document.createElement('div'); w.innerHTML = d.html;
    for (const el of w.querySelectorAll('.audio[data-blob]')) {
      const st = el.dataset.tx;
      if (st === 'pend') return {nota: d, blobId: el.dataset.blob, dur: +el.dataset.dur || 0};
      if (st === 'err' && Date.now() - (+el.dataset.txt || 0) > 600000) return {nota: d, blobId: el.dataset.blob, dur: +el.dataset.dur || 0};
    }
  }
  return null;
}
async function txKick() {
  if (txCorriendo || !TXCFG() || !KEY || !isOnline()) return;
  txCorriendo = true;
  try {
    for (;;) {
      const t = txPendiente(); if (!t) break;
      if (!isOnline()) break;
      await txUna(t);
    }
  } catch (e) { console.warn('transcripcion', e); }
  txCorriendo = false;
}
async function txUna(t) {
  const {nota, blobId} = t;
  if (isLocalDoc(nota)) { await txActualizar(nota, blobId, (el) => { el.dataset.tx = 'local'; }); return; }
  const b = await loadBlob(blobId); if (!b) return;
  await txActualizar(nota, blobId, (el, w) => { el.dataset.tx = 'par'; el.dataset.txt = String(Date.now()); txTexto(w, el, 'Transcribiendo el audio…', true); });
  const t0 = Date.now();
  try {
    const partes = await txPartes(b.bytes);
    const hechas = new Array(partes.length).fill('');
    await Promise.all(partes.map(async (parte, i) => {
      const r = await txEnviar(parte);
      hechas[i] = String(r.text || '').trim();
      try { console.log('TX_TROZO ' + i + ' ' + (r.ms || 0) + 'ms ' + hechas[i].length + ' letras'); } catch (e) {}
      let acum = ''; for (const x of hechas) if (x) acum = txUnir(acum, x);
      await txActualizar(nota, blobId, (el, w) => txTexto(w, el, acum, false));
    }));
    let fin = ''; for (const x of hechas) if (x) fin = txUnir(fin, x);
    try { console.log('TX_MS ' + (Date.now() - t0) + ' trozos ' + partes.length + ' blob ' + blobId + ' letras ' + fin.length); } catch (e) {}
    await txActualizar(nota, blobId, (el, w) => {
      el.dataset.tx = fin ? 'ok' : 'vacio'; el.dataset.txts = String(Date.now() - t0);
      txTexto(w, el, fin, false);
    });
  } catch (e) {
    const cuota = !!e.cuota;
    await txActualizar(nota, blobId, (el, w) => { el.dataset.tx = cuota ? 'cuota' : 'err'; el.dataset.txt = String(Date.now()); txTexto(w, el, '', false); });
    if (cuota && !txAvisoCuota) { txAvisoCuota = true; toast('Cuota de transcripción agotada por hoy: el audio queda guardado y se reintenta mañana'); }
  }
}
async function txPartes(bytes) {
  /* Se pasa todo el audio a 16 kHz mono una sola vez y se corta en los silencios:
     asi el texto no queda cortado a mitad de una palabra ni se repite un trozo. */
  const AC = window.AudioContext || window.webkitAudioContext;
  let audio = null, ac = null;
  try { ac = new AC(); audio = await ac.decodeAudioData(bytes.buffer.slice(0)); } catch (e) { audio = null; }
  try { if (ac) ac.close(); } catch (e) {}
  if (!audio || !(audio.duration > 0)) return [bytes];
  const dur = audio.duration, sr = 16000;
  let pcm;
  try {
    const off = new OfflineAudioContext(1, Math.ceil(dur * sr), sr);
    const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start(0);
    pcm = (await off.startRendering()).getChannelData(0);
  } catch (e) { return [bytes]; }
  if (dur <= 50) return [txWavDe(pcm, 0, pcm.length)];
  const n = Math.min(6, Math.ceil(dur / 45));
  const cortes = [0];
  for (let i = 1; i < n; i++) {
    const centro = Math.round((dur * i / n) * sr);
    const radio = Math.round(1.5 * sr), ventana = Math.round(0.1 * sr);
    let mejor = centro, menor = Infinity;
    for (let c = Math.max(ventana, centro - radio); c <= Math.min(pcm.length - ventana, centro + radio); c += Math.round(0.02 * sr)) {
      let e = 0;
      for (let k = c - ventana; k < c + ventana; k += 8) e += pcm[k] * pcm[k];
      if (e < menor) { menor = e; mejor = c; }
    }
    if (mejor > cortes[cortes.length - 1] + sr * 10) cortes.push(mejor);
  }
  cortes.push(pcm.length);
  const partes = [];
  for (let i = 0; i < cortes.length - 1; i++) partes.push(txWavDe(pcm, cortes[i], cortes[i + 1]));
  return partes;
}
function txWavDe(pcm, desde, hasta) {
  const sr = 16000, n = Math.max(1, hasta - desde);
  const out = new ArrayBuffer(44 + n * 2), v = new DataView(out);
  const txt = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  txt(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); txt(8, 'WAVE'); txt(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44;
  for (let i = desde; i < hasta; i++) { const x = Math.max(-1, Math.min(1, pcm[i] || 0)); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2; }
  return new Uint8Array(out);
}
async function txEnviar(bytes) {
  const cfg = TXCFG();
  /* El permiso va con el mismo token que la app usa contra su servidor: el worker
     de transcripcion se lo pregunta al servidor de notas antes de transcribir. */
  const r = await fetch(cfg.url, {method: 'POST', headers: {'content-type': 'audio/wav', authorization: 'Bearer ' + AUTH}, body: bytes});
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const err = new Error(j.error || ('http ' + r.status)); err.cuota = !!j.cuota || r.status === 429; throw err; }
  return j;
}
window.__txKick = txKick;

/* Solo copia de prueba: si el emulador dejo un audio en la carpeta de la app, se
   crea una nota de voz con el y se transcribe igual que una grabacion. En la app
   de verdad AndroidBridge.audioPrueba() devuelve vacio y esto no hace nada. */
async function txImportarPrueba() {
  try {
    if (!window.AndroidBridge || !AndroidBridge.audioPrueba) return;
    const s = AndroidBridge.audioPrueba(); if (!s) return;
    if ([...S.docs.values()].some(d => (d.html || '').indexOf('data-prueba="1"') >= 0)) return;
    const bytes = unb64(s); if (!bytes || !bytes.length) return;
    const id = uid();
    await saveBlob(id, bytes, 'audio/mpeg', 'nota-de-voz');
    let f = [...S.docs.values()].find(d => d.type === 'folder' && !d.deleted && !d.lk && d.name === 'Notas');
    if (!f) { f = {id: uid(), type: 'folder', name: 'Notas', icon: '', created: Date.now()}; await saveDoc(f); }
    const n = {id: uid(), type: 'note', folder: f.id, title: 'Nota de voz de prueba', html: '<div class="audio" data-blob="' + id + '" data-dur="0" data-name="nota-de-voz.mp3" data-tx="pend" data-prueba="1"></div><div><br></div>', created: Date.now(), updated: Date.now()};
    await saveDoc(n); refreshLists(); txKick();
  } catch (e) { console.warn('prueba', e); }
}

/* ---------- Asistente de IA (copia de prueba) ----------
   El boton de la chispa abre el asistente desde cualquier pantalla. Lee TODAS las
   notas que ya estan descifradas en el telefono, se queda con las que mas se
   parecen a la pregunta y manda esa pregunta con su texto al worker de la cuenta
   de pruebas (Workers AI). Nunca escribe, nunca borra y nunca toca el servidor de
   notas: la respuesta solo se muestra. Las carpetas "solo en este telefono" no
   salen del telefono y quedan fuera. Debajo del panel queda el diagnostico de la
   ultima pregunta: en cuantas notas busco y cuantos caracteres mando. */
const IACFG = () => {
  const c = (window.NOTAS_CONFIG && NOTAS_CONFIG.ia) || null; if (!c) return null;
  return Object.assign({}, c, {token: iaClave()});
};
/* La clave del asistente no va dentro del APK (el repositorio es publico): se
   pide una vez y se queda guardada en este telefono. */
function iaClave() {
  let k = ''; try { k = localStorage.getItem('notas.ia.clave') || ''; } catch (e) {}
  if (k) return k;
  const c = (window.NOTAS_CONFIG && NOTAS_CONFIG.ia) || {};
  return c.token || '';
}
async function iaPedirClave() {
  const v = await dialog('Clave del asistente', '', true);
  if (v === null || !String(v).trim()) return false;
  try { localStorage.setItem('notas.ia.clave', String(v).trim()); } catch (e) {}
  return true;
}
const iaEstilo = () => (localStorage.getItem('notas.ia.estilo') === 'hoja' ? 'hoja' : 'panel');
const IA_STOP = new Set(('que cual cuales como cuando donde quien quienes cuanto cuanta cuantos cuantas tengo tiene tienen hay para por con del las los una unos unas este esta estos estas sobre mis mio mi tus tu su sus me te le lo la de en el es son y o si no al se le les nos ' +
  'pregunta preguntar dime decir saber cuentame').split(' '));
let iaPensando = false;

function iaPalabras(q) {
  return fold(q).split(/[^a-z0-9@._-]+/i).filter(w => w.length > 2 && !IA_STOP.has(w));
}
function iaDiag(t) { const d = $('#iadiag'); if (!d) return; d.textContent = t || ''; d.classList.toggle('hidden', !t); }
function iaCerrar() { const el = $('#ia'); if (el) el.classList.add('hidden'); }
let iaCitada = null;
function iaAccion(a) {
  const el = $('#iaaccion'); if (!el) return;
  el.innerHTML = '';
  if (!a) { el.classList.add('hidden'); return; }
  const c = document.createElement('div'); c.className = 'iacard';
  const t = document.createElement('div'); t.className = 'iacard-t';
  t.textContent = (a.tipo === 'recordatorio' ? 'Recordatorio' : 'Evento') + ': ' + a.titulo + ' · ' + (a.cuandoTexto || a.cuando);
  const b = document.createElement('button'); b.className = 'iacard-b'; b.textContent = 'Crear';
  b.onclick = () => iaCrear(a, b, t);
  c.appendChild(t); c.appendChild(b); el.appendChild(c); el.classList.remove('hidden');
}
async function iaCrear(a, b, t) {
  const cfg = IACFG(); if (!cfg || !cfg.url) return;
  b.disabled = true; b.textContent = 'Creando…';
  try {
    const r = await fetch(String(cfg.url).replace(/\/preguntar$/, '/crear'), {
      method: 'POST',
      headers: {'content-type': 'application/json', 'x-token': cfg.token || ''},
      body: JSON.stringify({tipo: a.tipo, titulo: a.titulo, cuando: a.cuando}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) { b.disabled = false; b.textContent = 'Reintentar'; t.textContent = 'No se pudo crear. Prueba otra vez.'; return; }
    b.remove();
    t.textContent = 'Creado: ' + a.titulo + ' · ' + (a.cuandoTexto || a.cuando);
    toast(a.tipo === 'recordatorio' ? 'Recordatorio creado' : 'Evento creado');
  } catch (e) { b.disabled = false; b.textContent = 'Reintentar'; }
}
function iaEnNota() { const e = $('#editor'); return !!(e && !e.classList.contains('hidden')); }
let iaPidiendoClave = false;
function iaAbrir() {
  const cfg = IACFG(); const el = $('#ia'); if (!el) return;
  if (!cfg || !cfg.url) { toast('Esta copia no trae el asistente'); return; }
  if (!cfg.token && !iaPidiendoClave) {
    iaPidiendoClave = true;
    iaPedirClave().then(ok => { iaPidiendoClave = false; if (ok) iaAbrir(); else toast('Sin la clave el asistente no puede contestar'); });
    return;
  }
  const estilo = iaEstilo(), enNota = iaEnNota();
  el.classList.remove('hidden');
  el.classList.toggle('ia-panel', estilo === 'panel');
  el.classList.toggle('ia-sheet', estilo === 'hoja');
  $('#iatit').textContent = (estilo === 'panel' && enNota) ? 'Preguntar a esta nota' : 'Preguntar a Notas';
  $('#iainput').placeholder = (estilo === 'panel' && enNota) ? 'Pregunta sobre esta nota...' : 'Pregunta sobre tus notas...';
  const i = $('#iainput'); if (i) setTimeout(() => { try { i.focus({preventScroll: true}); } catch (e) { try { i.focus(); } catch (e2) {} } }, 80);
}
function iaPinta(resp, nota, seccion, preg, pendiente) {
  const pr = $('#iapreg'), re = $('#iaresp'), pi = $('#iapie');
  if (pr) { pr.textContent = preg || ''; pr.classList.toggle('hidden', !preg); }
  if (re) { re.textContent = resp; re.classList.toggle('pend', !!pendiente); }
  if (pi) {
    pi.innerHTML = '';
    pi.classList.toggle('tap', !!nota);
    if (nota) {
      pi.append('De esta nota: ');
      const b = document.createElement('b'); b.textContent = nota; pi.append(b);
      if (seccion) pi.append(' · sección «' + seccion + '»');
    }
    pi.classList.toggle('hidden', !nota);
  }
}
/* De una nota larga se manda solo el trozo que importa: la ventana alrededor de
   la primera palabra de la pregunta. Asi al modelo le llega lo necesario y no la
   nota entera. */
function iaTrozo(texto, pals, max) {
  max = max || 1200;
  if (!texto || texto.length <= max) return texto || '';
  const low = fold(texto);
  let best = -1;
  for (const w of pals) { const i = low.indexOf(w); if (i >= 0 && (best < 0 || i < best)) best = i; }
  if (best < 0) return texto.slice(0, max) + '…';
  const desde = Math.max(0, best - Math.floor(max * 0.35));
  return (desde > 0 ? '…' : '') + texto.slice(desde, desde + max) + (desde + max < texto.length ? '…' : '');
}
/* Busca en TODAS las notas descifradas: puntua por palabras de la pregunta, con
   el titulo valiendo mas que el cuerpo, y se queda con las cuatro mejores. Si la
   pregunta no se parece a ninguna, manda la nota abierta y las mas recientes. */
function iaNotasPara(pregunta) {
  const pals = iaPalabras(pregunta);
  const todas = [...S.docs.values()].filter(d => d.type === 'note' && !d.deleted && !d._lk && !isLocalDoc(d));
  const conTexto = [], punt = [];
  for (const d of todas) {
    const texto = plain(d.html || ''); if (!texto) continue;
    conTexto.push(d);
    const titulo = fold(d.title || ''), cuerpo = fold(texto);
    let p = 0;
    for (const w of pals) {
      if (titulo.includes(w)) p += 5;
      let n = 0, k = cuerpo.indexOf(w);
      while (k >= 0 && n < 10) { n++; k = cuerpo.indexOf(w, k + w.length); }
      p += n;
    }
    if (p > 0) punt.push([p, d]);
  }
  punt.sort((a, b) => b[0] - a[0]);
  let elegidas = punt.slice(0, 4).map(x => x[1]);
  if (!elegidas.length) {
    const abierta = S.cur && S.cur.type === 'note' && !S.cur.deleted && !isLocalDoc(S.cur) ? [S.cur] : [];
    elegidas = abierta.concat(conTexto.slice().sort((a, b) => b.updated - a.updated).slice(0, 3));
  }
  const out = [], vistos = new Set();
  for (const d of elegidas) {
    if (!d || vistos.has(d.id)) continue;
    const texto = plain(d.html || ''); if (!texto) continue;
    vistos.add(d.id); out.push({titulo: d.title || 'Sin título', texto: iaTrozo(texto, pals), doc: d, largo: texto.length});
  }
  return {notas: out.slice(0, 4), total: conTexto.length};
}
/* La seccion de la nota donde esta la respuesta: el encabezado mas cercano por
   encima de la primera palabra de la pregunta. */
function iaSeccion(d, pregunta) {
  const pals = iaPalabras(pregunta); if (!d || !pals.length) return '';
  const w = document.createElement('div'); w.innerHTML = d.html || '';
  const hs = [...w.querySelectorAll('h1,h2,h3,h4')].map(h => ({t: h.textContent.trim(), k: fold(h.textContent).trim().slice(0, 40)})).filter(h => h.k);
  const plano = fold(plain(d.html || ''));
  let idx = -1; for (const p of pals) { const i = plano.indexOf(p); if (i >= 0 && (idx < 0 || i < idx)) idx = i; }
  let elegido = '';
  for (const h of hs) { const i = plano.indexOf(h.k); if (i >= 0 && (idx < 0 || i <= idx)) elegido = h.t; }
  return elegido || (hs[0] ? hs[0].t : '');
}
async function iaPreguntar() {
  const cfg = IACFG(); if (!cfg || !cfg.url) return;
  if (iaPensando) return;
  const inp = $('#iainput'); const q = ((inp && inp.value) || '').trim();
  if (!q) { toast('Escribe la pregunta'); return; }
  if (!isOnline()) { iaPinta('Sin internet: el asistente necesita conexión.', '', '', q); iaDiag('Sin conexión'); return; }
  const {notas, total} = iaNotasPara(q);
  const letras = notas.reduce((a, n) => a + n.texto.length, 0);
  iaDiag('Busqué en ' + total + (total === 1 ? ' nota' : ' notas') + ' · mandé ' + notas.length + ' trozo' + (notas.length === 1 ? '' : 's') + ' (' + letras + ' caracteres)' + (iaVozInfo ? ' · ' + iaVozInfo : ''));
  iaVozInfo = '';
  if (!notas.length) { iaPinta('Todavía no hay notas con texto para buscar.', '', '', q); return; }
  iaPensando = true; iaAccion(null); iaCitada = null; iaPinta('Pensando…', '', '', q, true);
  const ctl = new AbortController(); const reloj = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(cfg.url, {
      method: 'POST',
      headers: {'content-type': 'application/json', 'x-token': cfg.token || ''},
      body: JSON.stringify({pregunta: q, notas: notas.map(n => ({titulo: n.titulo, texto: n.texto}))}),
      signal: ctl.signal,
    });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (r.status === 401) { iaPinta('Falta la clave del asistente. Ajustes → Clave del asistente.', '', '', q); return; }
    if (!r.ok) {
      const cuota = !!j.cuota || r.status === 429;
      iaPinta(cuota ? 'El asistente llegó al límite de hoy. Busqué en ' + total + ' notas.' : 'El asistente no contestó esta vez. Busqué en ' + total + ' notas; prueba otra vez.', '', '', q);
      return;
    }
    let resp = String(j.respuesta || '').trim();
    resp = resp.replace(/\s*De esta nota:[\s\S]*$/i, '').trim();
    if (!resp) {
      iaPinta('Busqué en ' + total + ' notas y no encontré la respuesta. Revisé: ' + notas.map(n => n.titulo).join(', ') + '.', '', '', q);
      return;
    }
    const citada = notas.find(n => n.titulo === (j.nota || '')) || null;
    iaCitada = citada ? {doc: citada.doc, frase: q} : null;
    iaPinta(resp, j.nota || '', citada ? iaSeccion(citada.doc, q) : '', q);
    iaAccion(j.accion || null);
    if (inp) inp.value = '';
  } catch (e) {
    const tarde = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
    iaPinta(tarde ? 'El asistente se tardó más de la cuenta. Busqué en ' + total + ' notas; prueba otra vez.' : 'No pude conectar con el asistente. Busqué en ' + total + ' notas.', '', '', q);
  } finally { clearTimeout(reloj); iaPensando = false; }
}
/* La pregunta por voz: se graba con el mismo microfono de las notas de voz, se
   pasa a WAV 16 kHz y se transcribe en el worker (Whisper). El texto cae en el
   campo y la pregunta sale sola. Nada de audio se guarda. */
let iaRec = null, iaStream = null, iaVozInfo = '';
function iaMicOn(on) { const b = $('#iamic'); if (b) b.classList.toggle('on', !!on); }
async function iaMicrofono() {
  const cfg = IACFG(); if (!cfg || !cfg.url || iaPensando) return;
  if (iaRec) { try { iaRec.stop(); } catch (e) {} return; }
  let prueba = '';
  try { if (window.AndroidBridge && AndroidBridge.audioPrueba) prueba = AndroidBridge.audioPrueba() || ''; } catch (e) {}
  if (prueba && prueba.charAt(0) === '?') { iaVozInfo = 'diag: ' + prueba.slice(1); prueba = ''; }
  if (prueba) { iaVozInfo = 'prueba ' + prueba.length + ' car.'; iaTranscribir(new Blob([unb64(prueba)])); return; }
  if (!iaVozInfo) iaVozInfo = 'micro';
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({audio: true}); }
  catch (e) { toast('Sin permiso de micrófono'); return; }
  iaStream = stream;
  const mt = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  const chunks = [];
  iaRec = new MediaRecorder(stream, mt ? {mimeType: mt, audioBitsPerSecond: 32000} : {});
  iaRec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  iaRec.onstop = () => {
    iaMicOn(false);
    try { if (iaStream) iaStream.getTracks().forEach(t => t.stop()); } catch (e) {}
    iaStream = null; iaRec = null;
    const blob = new Blob(chunks, {type: mt || 'audio/webm'});
    if (blob.size) iaTranscribir(blob);
  };
  iaRec.start(); iaMicOn(true);
  iaDiag('Escuchando… toca otra vez para parar');
  setTimeout(() => { if (iaRec) { try { iaRec.stop(); } catch (e) {} } }, 30000);
}
async function iaTranscribir(blob) {
  const cfg = IACFG(); if (!cfg || !cfg.url) return;
  const url = String(cfg.url).replace(/\/preguntar$/, '/transcribir');
  iaDiag('Transcribiendo… ' + iaVozInfo);
  try {
    /* Se manda el audio tal cual sale del microfono (o el de prueba): el worker
       lo entiende. Convertirlo a WAV en el telefono salia en silencio y el modelo
       contestaba cualquier cosa. */
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const tipo = blob.type || 'audio/mpeg';
    iaVozInfo = (iaVozInfo || 'audio') + ' · ' + bytes.length + ' b · ' + tipo;
    iaDiag('Transcribiendo… ' + iaVozInfo);
    const r = await fetch(url, {method: 'POST', headers: {'content-type': tipo, 'x-token': cfg.token || ''}, body: bytes});
    let j = {}; try { j = await r.json(); } catch (e) {}
    const texto = String(j.text || '').trim();
    if (!r.ok || !texto) { iaDiag(''); iaPinta('No pude entender el audio. Prueba otra vez o escríbelo.', '', '', ''); return; }
    const inp = $('#iainput'); if (inp) inp.value = texto;
    iaPreguntar();
  } catch (e) {
    iaDiag(''); iaPinta('No pude entender el audio. Prueba otra vez o escríbelo.', '', '', '');
  }
}
(function iaEnganchar() {
  document.querySelectorAll('[data-ia]').forEach(b => { b.onclick = e => { e.preventDefault(); iaAbrir(); }; });
  const c = $('#iaclose'); if (c) c.onclick = iaCerrar;
  const pi = $('#iapie'); if (pi) pi.onclick = () => {
    if (!iaCitada) return;
    const d = iaCitada.doc, frase = iaCitada.frase;
    iaCerrar();
    S.hl = (iaPalabras(frase)[0] || '');
    openNote(d.id);
    setTimeout(() => { if (S.hl) highlightHits(S.hl); }, 200);
  };
  const en = $('#iaenviar'); if (en) en.onclick = e => { e.preventDefault(); iaPreguntar(); };
  const mi = $('#iamic'); if (mi) mi.onclick = e => { e.preventDefault(); iaMicrofono(); };
  const i = $('#iainput');
  if (i) i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); iaPreguntar(); } });
  const bl = $('#backlist'); if (bl) bl.addEventListener('click', iaCerrar);
})();
