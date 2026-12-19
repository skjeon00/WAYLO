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
  // plain: 사진으로 올린 안내문. 매뉴얼용 줄 고르기를 하지 않고 읽은 글자를 그대로 쓴다.
  async function pdfOcr(buffer, onProgress, plain) {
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
      const pages = [], raws = [];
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
        raws.push(String(data.text || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join(String.fromCharCode(10)));
        const lines = [];
        for (const b of data.blocks || []) for (const par of b.paragraphs || []) for (const ln of par.lines || []) {
          const hs = (ln.words || []).map((w) => w.bbox.y1 - w.bbox.y0).sort((x, y) => x - y);
          lines.push({ text: ln.text.trim(), h: hs.length ? hs[hs.length >> 1] : ln.bbox.y1 - ln.bbox.y0 });
        }
        const title = lines.find((l) => /^[<《〈＜][^>》〉＞]{2,20}[>》〉＞]/.test(l.text));
        pages.push(title ? lines.filter((l) => l.h >= title.h * 0.6).map((l) => l.text).join(String.fromCharCode(10)) : data.text);
      }
      const cleaned = plain ? [] : root.Waylo.parser.cleanOcr(pages);
      // 매뉴얼 모양이 아니라서 고른 줄이 하나도 없으면(일반 안내문을 스캔한 PDF) 읽은 글자를 그대로 쓴다
      return (cleaned.some((p) => p.trim()) ? cleaned : raws).join(String.fromCharCode(10, 12, 10));
    } finally { await worker.terminate(); }
  }
  // 사진(안내문을 찍거나 캡처한 그림) 여러 장 -> 쪽마다 사진 한 장이 든 PDF.
  // 그림 PDF와 같은 길(AI로 읽기, 꺼져 있으면 그림 속 글자 읽기)로 보내려고 PDF로 묶는다. 묶는 일은 이 브라우저 안에서 한다.
  const MAX_PHOTOS = 10, MAX_SIDE = 2000, MAX_BYTES = 9 * 1024 * 1024;
  async function photoJpeg(file, side, quality) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { throw new Error('image'); }   // 브라우저가 열 수 없는 형식(HEIC 등)
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * k)); canvas.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);   // 투명한 그림은 흰 바탕으로
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    if (bmp.close) bmp.close();
    const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', quality));
    if (!blob) throw new Error('image');
    return { w: canvas.width, h: canvas.height, data: new Uint8Array(await blob.arrayBuffer()) };
  }
  function jpegsToPdf(imgs) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (n, body) => { offs[n] = len; put(n + ' 0 obj\n'); body(); put('\nendobj\n'); };
    put('%PDF-1.4\n');
    const n = imgs.length;   // 1: 목차, 2: 쪽 묶음, 그 뒤로 사진마다 쪽·그림·내용 세 개씩
    obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => put('<< /Type /Pages /Count ' + n + ' /Kids [' + imgs.map((_, i) => (3 + i * 3) + ' 0 R').join(' ') + '] >>'));
    imgs.forEach((im, i) => {
      const pg = 3 + i * 3, w = Math.round(im.w * 0.75), h = Math.round(im.h * 0.75), draw = 'q ' + w + ' 0 0 ' + h + ' 0 0 cm /Im0 Do Q';
      obj(pg, () => put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] /Resources << /XObject << /Im0 ' + (pg + 1) + ' 0 R >> >> /Contents ' + (pg + 2) + ' 0 R >>'));
      obj(pg + 1, () => { put('<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.data.length + ' >>\nstream\n'); put(im.data); put('\nendstream'); });
      obj(pg + 2, () => put('<< /Length ' + draw.length + ' >>\nstream\n' + draw + '\nendstream'));
    });
    const xref = len, total = 3 + n * 3;
    put('xref\n0 ' + total + '\n0000000000 65535 f \n');
    for (let k = 1; k < total; k++) put(String(offs[k]).padStart(10, '0') + ' 00000 n \n');
    put('trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    const out = new Uint8Array(len);
    let at = 0;
    for (const b of parts) { out.set(b, at); at += b.length; }
    return out.buffer;
  }
  async function photosToPdf(files) {
    const list = [...files].slice(0, MAX_PHOTOS);
    // 서버가 받는 크기를 넘으면 사진을 더 줄여 다시 묶는다
    for (const [side, q] of [[MAX_SIDE, 0.85], [1600, 0.75], [1200, 0.65]]) {
      const imgs = [];
      for (const f of list) imgs.push(await photoJpeg(f, side, q));
      const buf = jpegsToPdf(imgs);
      if (buf.byteLength <= MAX_BYTES || side === 1200) return buf;
    }
  }
  root.Waylo = Object.assign(root.Waylo || {}, { pdfText, pdfOcr, photosToPdf, MAX_PHOTOS });
})(globalThis);
