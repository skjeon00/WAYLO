// PDF -> 줄 단위 텍스트. pdf.js를 확장 안에서 돌리므로 파일이 밖으로 나가지 않는다.
(function (root) {
  let lib = null;
  async function pdfText(buffer) {
    if (!lib) {
      lib = await import('./vendor/pdf.min.mjs');
      lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';
    }
    const doc = await lib.getDocument({ data: buffer, cMapUrl: 'vendor/cmaps/', cMapPacked: true }).promise;
    const lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const { items } = await page.getTextContent();
      let line = '', lastY = null;
      for (const it of items) {
        if (!('str' in it)) continue;
        const y = it.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 2 && line.trim()) { lines.push(line); line = ''; }
        line += it.str;
        lastY = y;
        if (it.hasEOL) { if (line.trim()) lines.push(line); line = ''; lastY = null; }
      }
      if (line.trim()) lines.push(line);
      if (p < doc.numPages) lines.push('');   // 쪽 구분: 긴 문서에서 절차를 쪽 단위로 묶는 데 쓴다
    }
    return lines.map((l) => (l === '' ? l : l.replace(/\s+/g, ' ').trim())).join('\n');
  }
  // 글자가 없는 PDF(그림으로 저장된 매뉴얼): 쪽을 그림으로 그린 뒤 그림 속 글자를 읽는다.
  // 글자 인식은 공개 라이브러리 Tesseract(확장에 함께 들어 있음)로 하고, 파일과 그림은 밖으로 나가지 않는다.
  const MAX_OCR_PAGES = 40;
  async function pdfOcr(buffer, onProgress) {
    if (!lib) {
      lib = await import('./vendor/pdf.min.mjs');
      lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';
    }
    if (!root.Tesseract) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/tesseract/tesseract.min.js'; s.onload = ok; s.onerror = no; document.head.append(s); });
    const base = new URL('vendor/tesseract/', location.href).href;
    const worker = await root.Tesseract.createWorker('kor', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base, workerBlobURL: false, gzip: true, cacheMethod: 'none' });
    try {
      const doc = await lib.getDocument({ data: buffer, cMapUrl: 'vendor/cmaps/', cMapPacked: true }).promise;
      const n = Math.min(doc.numPages, MAX_OCR_PAGES);
      const pages = [];
      for (let p = 1; p <= n; p++) {
        if (onProgress) onProgress(p, n);
        const page = await doc.getPage(p);
        const vp0 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: Math.min(3, 1100 / vp0.width) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
        // 매뉴얼의 제목과 설명 줄은 글자가 크고, 캡처 화면 속 글자는 작다. 제목 크기를 기준으로 큰 줄만 남긴다.
        const lines = [];
        for (const b of data.blocks || []) for (const par of b.paragraphs || []) for (const ln of par.lines || []) {
          const hs = (ln.words || []).map((w) => w.bbox.y1 - w.bbox.y0).sort((x, y) => x - y);
          lines.push({ text: ln.text.trim(), h: hs.length ? hs[hs.length >> 1] : ln.bbox.y1 - ln.bbox.y0 });
        }
        const title = lines.find((l) => /^[<《〈＜][^>》〉＞]{2,20}[>》〉＞]/.test(l.text));
        pages.push(title ? lines.filter((l) => l.h >= title.h * 0.6).map((l) => l.text).join(String.fromCharCode(10)) : data.text);
      }
      return root.Waylo.parser.cleanOcr(pages).join(String.fromCharCode(10, 12, 10));
    } finally { await worker.terminate(); }
  }
  root.Waylo = Object.assign(root.Waylo || {}, { pdfText, pdfOcr });
})(globalThis);
