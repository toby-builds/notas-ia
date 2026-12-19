// OCR en el teléfono con Tesseract (WASM) empaquetado en la app: sin red, sin enviar la foto a ningún servidor.
(function () {
  let loading = null, worker = null;
  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
  async function get() {
    if (worker) return worker;
    if (!loading) loading = (async () => {
      if (!window.Tesseract) await loadScript('ocr/tesseract.min.js');
      worker = await Tesseract.createWorker('spa+eng', 1, { workerPath: new URL('ocr/worker.min.js', location.href).href, corePath: new URL('ocr/core/', location.href).href, langPath: new URL('ocr/lang/', location.href).href, gzip: true, workerBlobURL: false });
      return worker;
    })();
    return loading;
  }
  window.NotasOCR = async function (blob) { const w = await get(); const r = await w.recognize(blob); return (r && r.data && r.data.text) || ''; };
})();
