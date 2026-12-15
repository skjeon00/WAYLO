// 안내문을 LLM으로 읽어 절차와 단계로 나눈다 (선택 기능, 기본은 꺼짐). LLM은 Waylo 서버가 부른다: 키는 서버에만 있다.
// 밖으로 나가는 것은 안내문(글자 또는 PDF)뿐이다. 화면 내용은 보내지 않는다. 화면에서 누를 곳을 찾는 일은 확장 안에서 한다.
// LLM 결과는 그대로 쓰지 않는다: 메뉴·버튼 이름이 원문에 실제로 있는지 대조하고, 없으면 "직접 진행"으로 바꾼다.
(function (root) {
  const CAUTION = /(제출|최종|결제|납부|삭제|취소|전자서명|신청완료)/;
  const norm = (s) => String(s || '').replace(/\s+/g, '');
  const tidy = (s) => String(s || '').replace(/\s*[>›»▶→]+\s*$/, '').replace(/^\s*[\[「'"‘“]|[\]」'"’”]\s*$/g, '').replace(/\s+/g, ' ').trim();
  function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + '.' + s.length; }
  function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }

  // 서버(/v1/analyze)에 안내문을 보내고 LLM 답을 받는다. API 키는 서버에만 있다.
  async function ask(server, payload, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || 200000);
    try {
      const r = await fetch(String(server).replace(/\/+$/, '') + '/v1/analyze', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!r.ok) throw new Error('http ' + r.status);
      return await r.json();
    } catch (e) { throw new Error(e.name === 'AbortError' ? 'timeout' : String(e.message || e)); } finally { clearTimeout(timer); }
  }

  // 질문 한 줄로 신청 방법을 찾아 안내문 글로 받는다. { text, sources: [{title,url}], grounded, model }
  async function find(server, q, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || 120000);
    try {
      const r = await fetch(String(server).replace(/\/+$/, '') + '/v1/find', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: String(q) }) });
      if (!r.ok) throw new Error('http ' + r.status);
      const j = await r.json();
      if (!j || typeof j.text !== 'string' || j.text.trim().length < 40) throw new Error('empty');
      const sources = (Array.isArray(j.sources) ? j.sources : []).filter((x) => x && /^https:\/\//.test(x.url)).slice(0, 8).map((x) => ({ title: String(x.title || '').slice(0, 80), url: String(x.url) }));
      // 찾은 글에서 군말을 덜어 낸다: "메뉴 경로:" 머리말, 별표 강조
      j.text = j.text.replace(/^(\s*\d+[.)]\s*)메뉴\s*경로\s*[:：]\s*/gm, '$1').replace(/\*\*/g, '');
      return { text: j.text, sources, grounded: !!j.grounded && sources.length > 0, model: j.model };
    } catch (e) { throw new Error(e.name === 'AbortError' ? 'timeout' : String(e.message || e)); } finally { clearTimeout(timer); }
  }
  // 질문인가, 안내문인가: 짧은 한 줄이고 메뉴 경로나 번호 목록이 없으면 질문으로 본다.
  function isQuestion(text) {
    const t = String(text || '').trim();
    return t.length >= 4 && t.length <= 80 && !/[\n\f]/.test(t) && !/[>→▶▷]|https?:|www\./.test(t);
  }

  // LLM 답을 확장이 쓰는 절차 모양으로 바꾸면서 검증한다. source 가 있으면(글자 문서) 원문에 없는 이름은 믿지 않는다.
  function shape(data, source, rulePaths) {
    const src = source ? norm(source) : null;
    const inSrc = (t) => !src || src.includes(norm(t));
    const rules = (rulePaths || []).map((p) => p.map(norm).join('>'));
    const out = [];
    for (const p of (data && data.procedures) || []) {
      let path = (Array.isArray(p.path) ? p.path : []).map(tidy).filter((t) => t && !/^(홈페이지|누리집|로그인)$/.test(t) && inSrc(t));
      // 규칙이 원문에서 찾은 경로 중에 이 경로를 품은 더 긴 것이 있으면(LLM이 중간 메뉴를 빼먹은 경우) 그쪽을 쓴다
      const mine = path.map(norm);
      const longer = (rulePaths || []).filter((rp) => { const r = rp.map(norm); let i = 0; for (const seg of r) if (seg === mine[i]) i++; return mine.length >= 2 && i === mine.length && r.length > mine.length && r[r.length - 1] === mine[mine.length - 1]; });
      if (longer.length === 1) path = longer[0].slice();
      const seen = new Set(path.map(norm).concat('로그인'));
      const steps = [];
      let lead = true;
      for (const s of Array.isArray(p.steps) ? p.steps : []) {
        const target = tidy(s.target), quote = String(s.quote || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        if (s.kind === 'click' && target) {
          if (lead && seen.has(norm(target))) continue;          // 경로를 steps 에 또 적은 것
          lead = false;
          if (target.length <= 24 && inSrc(target)) steps.push({ kind: 'click', target, text: quote || target, caution: CAUTION.test(target) });
          else steps.push({ kind: 'manual', target: null, text: quote || target, caution: false });   // 원문에 없는 이름: 가리키지 않는다
        } else {
          lead = false;
          const text = (quote || target).replace(/^[\s①-⑳☑✔▮◾■□▪·•\-–]+/, '').trim();
          if (text) steps.push({ kind: 'manual', target: null, text, caution: false });
        }
      }
      if (!path.length && steps.filter((s) => s.kind === 'click').length < 1) continue;
      // 메뉴 경로가 없는 안내문(사이트 주소와 사업 이름만 있는 것): 로그인을 맨 앞에 두지 않는다. 사업을 찾아 들어간 뒤에 로그인하게 된다.
      const find = !path.length && steps[0] && steps[0].kind === 'click' ? steps.shift() : null;
      if (find) steps.unshift(find, ...(steps[0] && steps[0].kind === 'click' && /신청/.test(steps[0].target) ? [steps.shift()] : []), { kind: 'click', target: '로그인', text: '로그인', caution: false });
      const pathText = path.join(' > ');
      const all = [...(find ? [] : [{ kind: 'click', target: '로그인', text: '로그인', caution: false }]), ...path.map((t) => ({ kind: 'click', target: t, text: pathText, caution: false })), ...steps];
      out.push({ title: tidy(p.title) || path[path.length - 1] || '절차', path, page: +p.page || (p.steps && p.steps[0] && +p.steps[0].page) || 1, count: 1, steps: all,
        checked: !!src, known: rules.includes(path.map(norm).join('>')) });
    }
    return out;
  }

  // 지금 응답하는 분석 서버 주소를 찾는다: 후보(마지막으로 됐던 주소, 기본 주소)를 차례로 확인하고, 모두 안 되면 공개 파일에서 새 주소를 읽는다.
  const okUrl = (u) => typeof u === 'string' && /^https?:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(u.trim());
  async function alive(server, ms) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms || 4000);
    try { const r = await fetch(String(server).replace(/\/+$/, '') + '/v1/health', { signal: ctl.signal, cache: 'no-store' }); return r.ok; } catch (e) { return false; } finally { clearTimeout(timer); }
  }
  async function resolveServer(candidates, pointer) {
    const tried = [];
    for (const c of candidates) {
      if (!okUrl(c) || tried.includes(c)) continue;
      tried.push(c);
      if (await alive(c)) return { server: c.trim().replace(/\/+$/, ''), via: 'known' };
    }
    if (pointer) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 6000);
        const r = await fetch(pointer + '?t=' + Date.now(), { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(timer);
        const j = r.ok ? await r.json() : null;
        if (j && okUrl(j.server) && !tried.includes(j.server) && await alive(j.server)) return { server: j.server.trim().replace(/\/+$/, ''), via: 'pointer' };
      } catch (e) { /* 아래에서 실패로 처리 */ }
    }
    return null;
  }

  // { text } 또는 { pdf: ArrayBuffer }. paths: 규칙이 원문에서 찾은 메뉴 경로들(힌트이자 검증 기준).
  async function analyze({ text, pdf, server, paths, timeoutMs }) {
    const r = await ask(server, pdf ? { pdf: b64(pdf), paths: [] } : { text: String(text), paths: paths || [] }, timeoutMs);
    const procs = shape(r.data, pdf ? null : text, paths);
    if (!procs.length) throw new Error('empty');
    const url = r.data && typeof r.data.url === 'string' && /^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}/i.test(r.data.url) && (!text || norm(text).includes(norm(r.data.url.replace(/^https?:\/\//, '').replace(/\/$/, '')))) ? r.data.url : null;
    return { model: r.model, cached: !!r.cached, procs, url: url && (/^https?:/.test(url) ? url : 'https://' + url) };
  }

  const api = { analyze, shape, hash, resolveServer, find, isQuestion };
  root.Waylo = Object.assign(root.Waylo || {}, { llm: api });
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
