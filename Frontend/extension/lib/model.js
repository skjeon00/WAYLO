// 학습한 매칭 모델의 추론부 (model/train.py와 같은 계산). 브라우저 안에서만 돌고 외부로 아무것도 보내지 않는다.
(function (root) {
  let B = 0, D = 0, W = null, E = null, scaleE = 1;
  const cache = new Map();

  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

  function fnv(g) {
    let h = 2166136261;
    for (let i = 0; i < g.length; i++) {
      h ^= g.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h % B;
  }

  function encode(s) {
    const n = norm(s);
    let enc = cache.get(n);
    if (enc) return enc;
    const counts = new Map();
    const add = (g) => { const b = fnv(g); counts.set(b, (counts.get(b) || 0) + 1); };
    const t = '^' + n + '$';
    for (let i = 0; i < n.length; i++) add(n[i]);
    for (let i = 0; i < t.length - 1; i++) add(t.slice(i, i + 2));
    for (let i = 0; i < t.length - 2; i++) add(t.slice(i, i + 3));
    const sparse = new Map();
    const dense = new Float32Array(D);
    let sq = 0;
    for (const [b, c] of counts) {
      const a = c * W[b];
      sparse.set(b, a);
      sq += a * a;
      const off = b * D;
      for (let k = 0; k < D; k++) dense[k] += c * E[off + k] * scaleE;
    }
    for (let k = 0; k < D; k++) sq += dense[k] * dense[k];
    enc = { sparse, dense, len: Math.sqrt(sq) + 1e-8 };
    if (cache.size > 20000) cache.clear();
    cache.set(n, enc);
    return enc;
  }

  function score(q, l) {
    if (!W) return 0;
    const a = encode(q), b = encode(l);
    let dot = 0;
    const [small, big] = a.sparse.size < b.sparse.size ? [a.sparse, b.sparse] : [b.sparse, a.sparse];
    for (const [k, v] of small) { const u = big.get(k); if (u !== undefined) dot += v * u; }
    for (let k = 0; k < D; k++) dot += a.dense[k] * b.dense[k];
    return dot / (a.len * b.len);
  }

  // buf: model.bin(ArrayBuffer), meta: model.json
  function load(buf, meta) {
    B = meta.B; D = meta.D; scaleE = meta.scaleE;
    const wq = new Uint8Array(buf, 0, B);
    W = new Float32Array(B);
    for (let i = 0; i < B; i++) W[i] = wq[i] * meta.scaleW;
    E = new Int8Array(buf, B, B * D);
    cache.clear();
  }

  const api = { load, score, ready: () => !!W };
  root.Waylo = Object.assign(root.Waylo || {}, { model: api });
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
