/* Escaner de documentos: detecta bordes, endereza (perspectiva) y limpia. Todo en el telefono, sin internet. */
(() => {
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  /* ---- Deteccion automatica de las 4 esquinas ---- */
  function boxBlurGray(g, w, h, r) {
    const out = new Float32Array(w * h), tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { let s = 0, c = 0; const o = y * w; for (let x = -r; x <= r; x++) { if (x >= 0 && x < w) { s += g[o + x]; c++; } } for (let x = 0; x < w; x++) { tmp[o + x] = s / c; const a = x - r, b = x + r + 1; if (a >= 0) { s -= g[o + a]; c--; } if (b < w) { s += g[o + b]; c++; } } }
    for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let y = -r; y <= r; y++) { if (y >= 0 && y < h) { s += tmp[y * w + x]; c++; } } for (let y = 0; y < h; y++) { out[y * w + x] = s / c; const a = y - r, b = y + r + 1; if (a >= 0) { s -= tmp[a * w + x]; c--; } if (b < h) { s += tmp[b * w + x]; c++; } } }
    return out;
  }
  function otsu(g) {
    const hist = new Float64Array(256); for (let i = 0; i < g.length; i++) hist[clamp(g[i] | 0, 0, 255)]++;
    let total = g.length, sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, th = 128;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = total - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; th = t; } }
    return th;
  }
  function polyArea(p) { let a = 0; for (let i = 0; i < 4; i++) { const q = p[(i + 1) % 4]; a += p[i].x * q.y - q.x * p[i].y; } return Math.abs(a) / 2; }
  function orderQuad(pts) {
    // TL = min(x+y), BR = max(x+y), TR = max(x-y), BL = min(x-y)
    let tl = pts[0], br = pts[0], tr = pts[0], bl = pts[0];
    for (const p of pts) { if (p.x + p.y < tl.x + tl.y) tl = p; if (p.x + p.y > br.x + br.y) br = p; if (p.x - p.y > tr.x - tr.y) tr = p; if (p.x - p.y < bl.x - bl.y) bl = p; }
    return [tl, tr, br, bl];
  }
  function bestComponent(bin, w, h) {
    const lab = new Int32Array(w * h), stack = new Int32Array(w * h); let best = null, id = 0;
    for (let s0 = 0; s0 < w * h; s0++) {
      if (!bin[s0] || lab[s0]) continue; id++; let sp = 0; stack[sp++] = s0; lab[s0] = id;
      let area = 0; const pts = []; let minx = w, maxx = 0, miny = h, maxy = 0;
      const rowMin = new Int32Array(h).fill(w), rowMax = new Int32Array(h).fill(-1);
      while (sp) {
        const p = stack[--sp]; const x = p % w, y = (p - x) / w; area++;
        if (x < rowMin[y]) rowMin[y] = x; if (x > rowMax[y]) rowMax[y] = x;
        if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
        if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
        if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
      }
      if (area < w * h * 0.12) continue;
      let rowArea = 0; for (let y = miny; y <= maxy; y++) if (rowMax[y] >= rowMin[y]) { rowArea += rowMax[y] - rowMin[y] + 1; pts.push({x: rowMin[y], y}, {x: rowMax[y], y}); }
      const q = orderQuad(pts); const qa = polyArea(q); if (qa < 1) continue;
      const rect = Math.min(1, rowArea / qa); const frac = rowArea / (w * h);
      if (frac > 0.985) continue; // todo el cuadro: no es un documento
      const score = rect * Math.min(1, frac / 0.5 + 0.2) - (touchesAll(minx, miny, maxx, maxy, w, h) ? 0.25 : 0);
      if (!best || score > best.score) best = {score, rect, frac, quad: q};
    }
    return best;
  }
  const touchesAll = (a, b, c, d, w, h) => a <= 1 && b <= 1 && c >= w - 2 && d >= h - 2;
  // img: ImageData-like {data,width,height}. Devuelve {quad:[{x,y}x4] en coordenadas 0..1, ok:boolean}
  function detect(img) {
    const sc = Math.min(1, 420 / Math.max(img.width, img.height)); const w = Math.max(8, Math.round(img.width * sc)), h = Math.max(8, Math.round(img.height * sc));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const cx = cv.getContext('2d'); cx.drawImage(img.canvas, 0, 0, w, h);
    const d = cx.getImageData(0, 0, w, h).data; const g = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    const bl = boxBlurGray(g, w, h, 3); const th = otsu(bl);
    let best = null;
    for (const pol of [1, 0]) {
      const bin = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) bin[i] = (bl[i] > th) === !!pol ? 1 : 0;
      // cerrar huecos del texto: dilatar 1 y erosionar 1 es caro; el relleno por filas ya lo cubre
      const c = bestComponent(bin, w, h); if (c && (!best || c.score > best.score)) best = c;
    }
    if (best && best.rect > 0.72 && best.frac > 0.15) return {ok: true, quad: best.quad.map(p => ({x: p.x / (w - 1), y: p.y / (h - 1)}))};
    return {ok: false, quad: [{x: .08, y: .08}, {x: .92, y: .08}, {x: .92, y: .92}, {x: .08, y: .92}]};
  }
  /* ---- Perspectiva: de cuadrilatero a rectangulo ---- */
  function solve8(A, b) { // eliminacion gaussiana 8x8
    const n = 8; const M = A.map((r, i) => r.concat([b[i]]));
    for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; const pv = M[c][c] || 1e-12; for (let k = c; k <= n; k++) M[c][k] /= pv; for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c]; if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } }
    return M.map(r => r[n]);
  }
  // Devuelve canvas con el documento enderezado. src: canvas; quad en 0..1
  function warp(src, quad, maxSide = 1800) {
    const W = src.width, H = src.height; const q = quad.map(p => ({x: p.x * W, y: p.y * H}));
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    let ow = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), oh = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    const sc = Math.min(1, maxSide / Math.max(ow, oh)); ow = Math.max(16, Math.round(ow * sc)); oh = Math.max(16, Math.round(oh * sc));
    // homografia destino -> origen
    const dst = [[0, 0], [ow - 1, 0], [ow - 1, oh - 1], [0, oh - 1]]; const A = [], b = [];
    for (let i = 0; i < 4; i++) { const [x, y] = dst[i], X = q[i].x, Y = q[i].y; A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X); A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y); }
    const hh = solve8(A, b);
    const sx = src.getContext('2d').getImageData(0, 0, W, H).data; const out = document.createElement('canvas'); out.width = ow; out.height = oh;
    const ocx = out.getContext('2d'); const od = ocx.createImageData(ow, oh); const o = od.data;
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
      const den = hh[6] * x + hh[7] * y + 1; const X = (hh[0] * x + hh[1] * y + hh[2]) / den, Y = (hh[3] * x + hh[4] * y + hh[5]) / den;
      const x0 = Math.floor(X), y0 = Math.floor(Y); const idx = (y * ow + x) * 4;
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) { o[idx] = o[idx + 1] = o[idx + 2] = 255; o[idx + 3] = 255; continue; }
      const fx = X - x0, fy = Y - y0; const i00 = (y0 * W + x0) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
      for (let c = 0; c < 3; c++) o[idx + c] = sx[i00 + c] * (1 - fx) * (1 - fy) + sx[i10 + c] * fx * (1 - fy) + sx[i01 + c] * (1 - fx) * fy + sx[i11 + c] * fx * fy;
      o[idx + 3] = 255;
    }
    ocx.putImageData(od, 0, 0); return out;
  }
  /* ---- Filtros: documento (blanco y negro suave), color, gris ---- */
  function filter(srcCanvas, mode) {
    const w = srcCanvas.width, h = srcCanvas.height; const out = document.createElement('canvas'); out.width = w; out.height = h;
    const cx = out.getContext('2d'); cx.drawImage(srcCanvas, 0, 0); if (mode === 'orig') return out;
    const id = cx.getImageData(0, 0, w, h); const d = id.data; const g = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    // fondo local: desenfoque grande; se usa para quitar sombras y luz despareja
    const r = Math.max(8, Math.round(Math.min(w, h) / 14)); const sm = 4; // reducir para calcular rapido
    const sw = Math.max(8, Math.round(w / sm)), sh = Math.max(8, Math.round(h / sm)); const gs = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { let m = 0; for (let dy = 0; dy < sm; dy++) for (let dx = 0; dx < sm; dx++) { const yy = Math.min(h - 1, y * sm + dy), xx = Math.min(w - 1, x * sm + dx); const v = g[yy * w + xx]; if (v > m) m = v; } gs[y * sw + x] = m; }
    const bgs = boxBlurGray(boxBlurGray(gs, sw, sh, Math.max(2, Math.round(r / sm))), sw, sh, Math.max(2, Math.round(r / sm)));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; const bg = Math.max(40, bgs[Math.min(sh - 1, (y / sm) | 0) * sw + Math.min(sw - 1, (x / sm) | 0)]);
      const k = 255 / bg;
      if (mode === 'doc') { const rr = clamp(g[i] / bg, 0, 1.2); const v = clamp((rr - 0.5) / 0.42, 0, 1); const e = Math.round(255 * v * v * (3 - 2 * v)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = e; }
      else if (mode === 'gray') { const v = clamp(Math.round(g[i] * k), 0, 255); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; }
      else { for (let c = 0; c < 3; c++) d[i * 4 + c] = clamp(Math.round(d[i * 4 + c] * k), 0, 255); }
    }
    cx.putImageData(id, 0, 0); return out;
  }
  window.ScanCore = {detect, warp, filter};

  /* ---- Pantalla del escaner ---- */
  const $q = s => document.querySelector(s);
  let st = null; // {canvas, quad, ok, mode, warped, pages:[File], drag}
  async function loadCanvas(file) {
    const bmp = await createImageBitmap(file); const sc = Math.min(1, 2600 / Math.max(bmp.width, bmp.height)); const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * sc); cv.height = Math.round(bmp.height * sc);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); return cv;
  }
  function stageSize() { const box = $q('#scstage'); return {w: box.clientWidth || 340, h: box.clientHeight || 520}; }
  function layout() {
    const cv = $q('#sccv'); const {w, h} = stageSize(); const src = st.view === 'result' ? st.result : st.canvas; const s = Math.min(w / src.width, h / src.height);
    const dw = Math.round(src.width * s), dh = Math.round(src.height * s); const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.style.width = dw + 'px'; cv.style.height = dh + 'px'; cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr); st.dpr = dpr; st.dw = dw; st.dh = dh; draw();
  }
  function draw() {
    const cv = $q('#sccv'); const cx = cv.getContext('2d'); const src = st.view === 'result' ? st.result : st.canvas; cx.clearRect(0, 0, cv.width, cv.height); cx.drawImage(src, 0, 0, cv.width, cv.height);
    if (st.view === 'crop') {
      const P = st.quad.map(p => ({x: p.x * cv.width, y: p.y * cv.height}));
      cx.save(); cx.fillStyle = 'rgba(0,0,0,.45)'; cx.beginPath(); cx.rect(0, 0, cv.width, cv.height); cx.moveTo(P[0].x, P[0].y); for (const i of [3, 2, 1]) cx.lineTo(P[i].x, P[i].y); cx.closePath(); cx.fill('evenodd'); cx.restore();
      cx.lineWidth = 3 * st.dpr; cx.strokeStyle = '#ffd60a'; cx.beginPath(); cx.moveTo(P[0].x, P[0].y); for (let i = 1; i < 4; i++) cx.lineTo(P[i].x, P[i].y); cx.closePath(); cx.stroke();
      for (const p of P) { cx.beginPath(); cx.arc(p.x, p.y, 13 * st.dpr, 0, 7); cx.fillStyle = 'rgba(255,214,10,.9)'; cx.fill(); cx.lineWidth = 2 * st.dpr; cx.strokeStyle = '#1c1c1e'; cx.stroke(); }
    }
  }
  function setView(v) {
    st.view = v; $q('#sccrop').classList.toggle('hidden', v !== 'crop'); $q('#scres').classList.toggle('hidden', v !== 'result');
    $q('#sctitle').textContent = v === 'crop' ? 'Ajusta los bordes' : 'Página ' + (st.pages.length + 1);
    $q('#scmodes').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === st.mode)); layout();
  }
  async function analyze() {
    $q('#scmsg').textContent = 'Buscando los bordes…'; await new Promise(r => setTimeout(r, 30));
    const r = ScanCore.detect({canvas: st.canvas, width: st.canvas.width, height: st.canvas.height}); st.quad = r.quad; st.ok = r.ok;
    $q('#scmsg').textContent = r.ok ? 'Bordes detectados. Mueve las esquinas si hace falta.' : 'No pude detectar los bordes solo: arrastra las 4 esquinas.'; draw();
  }
  async function loadFile(file) {
    try { st.canvas = await loadCanvas(file); } catch (e) { toast('No pude leer la foto'); return false; }
    st.view = 'crop'; st.quad = [{x: .08, y: .08}, {x: .92, y: .08}, {x: .92, y: .92}, {x: .08, y: .92}]; $q('#scan').classList.remove('hidden'); setView('crop'); await analyze(); return true;
  }
  async function toResult() {
    $q('#scmsg').textContent = 'Enderezando…'; await new Promise(r => setTimeout(r, 30));
    st.warped = ScanCore.warp(st.canvas, st.quad); st.result = ScanCore.filter(st.warped, st.mode); setView('result'); $q('#scmsg').textContent = '';
  }
  function pageFile(cv, n) {
    return new Promise(res => cv.toBlob(b => { const d = new Date(); const p = x => String(x).padStart(2, '0'); res(new File([b], 'Escaneo ' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + (n > 1 ? '-p' + n : '') + '.jpg', {type: 'image/jpeg'})); }, 'image/jpeg', 0.88));
  }
  async function finish() {
    const cv = st.result; const f = await pageFile(cv, st.pages.length + 1); st.pages.push(f);
    $q('#scan').classList.add('hidden'); const pages = st.pages; st = null;
    for (const p of pages) await addPhoto(p, 'cam'); toast(pages.length > 1 ? pages.length + ' páginas añadidas' : 'Documento añadido');
  }
  async function nextPage() { st.stash = await pageFile(st.result, st.pages.length + 1); st.pick('scancam'); }
  function pointer(e) { const r = $q('#sccv').getBoundingClientRect(); return {x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1), w: r.width, h: r.height}; }
  function init() {
    $q('#sccv').addEventListener('pointerdown', e => { if (!st || st.view !== 'crop') return; const p = pointer(e); let bi = -1, bd = 44; st.quad.forEach((q, i) => { const d = Math.hypot((q.x - p.x) * p.w, (q.y - p.y) * p.h); if (d < bd) { bd = d; bi = i; } }); if (bi >= 0) { st.drag = bi; e.target.setPointerCapture(e.pointerId); e.preventDefault(); } });
    $q('#sccv').addEventListener('pointermove', e => { if (!st || st.drag == null) return; const p = pointer(e); st.quad[st.drag] = {x: p.x, y: p.y}; draw(); e.preventDefault(); });
    const up = () => { if (st) st.drag = null; }; $q('#sccv').addEventListener('pointerup', up); $q('#sccv').addEventListener('pointercancel', up);
    $q('#scgo').onclick = () => toResult();
    $q('#scretake').onclick = () => st && st.pick('scancam');
    $q('#scrotate').onclick = async () => { const s = st.canvas, c = document.createElement('canvas'); c.width = s.height; c.height = s.width; const x = c.getContext('2d'); x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(s, 0, 0); st.canvas = c; layout(); await analyze(); };
    $q('#scmodes').querySelectorAll('button').forEach(b => b.onclick = () => { st.mode = b.dataset.m; $q('#scmodes').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); if (st.view === 'result') { st.result = ScanCore.filter(st.warped, st.mode); layout(); } });
    $q('#scback').onclick = () => setView('crop'); $q('#scnext').onclick = () => nextPage(); $q('#scdone').onclick = () => finish();
    $q('#sccancel').onclick = () => { st = null; $q('#scan').classList.add('hidden'); };
    for (const id of ['scancam', 'scanimg']) $q('#' + id).onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (!st) st = {mode: 'doc', pages: [], pick: i => $q('#' + i).click()}; if (st.stash) { st.pages.push(st.stash); st.stash = null; } await loadFile(f); };
    window.addEventListener('resize', () => { if (st && st.canvas) layout(); });
  }
  window.scanOpen = () => { sheet('Escanear documento', ['Pon el documento sobre una superficie y toma la foto de frente. Después ajustas los bordes.'], [['Tomar foto', () => $q('#scancam').click()], ['Elegir de la galería', () => $q('#scanimg').click()], ['Cancelar']]); };
  window.scanState = () => st; window.scanLoad = async file => { if (!st) st = {mode: 'doc', pages: [], pick: i => $q('#' + i).click()}; return loadFile(file); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
