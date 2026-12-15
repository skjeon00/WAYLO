const KEY = 'waylo_state', LOG = 'waylo_log', UI = 'waylo_ui', HIST = 'waylo_history', LEARNED = 'waylo_learned', CFG = 'waylo_cfg';
const $ = (id) => document.getElementById(id);
const I = Waylo.i18n, T = I.t;
const SAMPLE = `2026학년도 2학기 교내 장학금 신청 안내

1. 신청 기간: 2026. 11. 23.(월) ~ 11. 30.(월)
2. 신청 대상: 재학생 (휴학생 제외)
3. 제출 서류: 신청서, 통장 사본
4. 신청 방법
 ① 통합포털 로그인
 ② 학생지원 > 장학금 신청 메뉴 클릭
 ③ '장학금 신청' 탭에서 신청서 작성
 ④ 제출하기 버튼 클릭
5. 문의: 학생지원팀`;

let state = null;
let ui = { lang: 'ko' };
let reports = new Map(); // `${tabId}:${frameId}` -> report
let notice = '';         // 되묻기에서 방금 고른 답을 한 번 알려 주는 문구

const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pct = (s) => Math.round(s * 100) + '%';

function save(next) {
  state = next;
  return chrome.storage.local.set({ [KEY]: state });
}

function logEvent(type, data) {
  chrome.storage.local.get(LOG, (r) => {
    const arr = r[LOG] || [];
    arr.push({ t: Date.now(), type, ...data });
    chrome.storage.local.set({ [LOG]: arr.slice(-2000) });
  });
}

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids);
  return n;
}

// ---------- 다국어 (FR-16) ----------
function applyLang() {
  I.setLang(ui.lang);
  document.documentElement.lang = ui.lang;
  document.querySelectorAll('[data-i18n]').forEach((n) => { n.textContent = T(n.dataset.i18n); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((n) => { n.placeholder = T(n.dataset.i18nPlaceholder); });
  // 자주 찾는 길: 누르면 도착 칸에 채워 준다 (바로 보내지는 않는다)
  const chips = document.getElementById('chips');
  if (chips) {
    chips.querySelectorAll('button').forEach((b) => b.remove());
    T('chips').split('|').forEach((c) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = c; b.onclick = () => { const n = document.getElementById('notice'); n.value = c; n.focus(); }; chips.append(b); });
  }
  document.querySelectorAll('[data-i18n-title]').forEach((n) => { n.title = T(n.dataset.i18nTitle); n.setAttribute('aria-label', n.title); });
}

// 여러 프레임의 보고를 하나로 합친다. 확신한 프레임이 있으면 그것을, 없으면 모든 프레임의 후보를 모아 점수순 3개.
function bestReport() {
  const cur = [...reports.values()].filter((r) => r.step === state.current).sort((a, b) => b.score - a.score);
  const high = cur.find((r) => r.tier === 'high');
  if (high) return high;
  const mids = cur.filter((r) => r.tier === 'mid');
  if (!mids.length) return cur[0];
  const seen = new Set();
  const picks = mids.flatMap((r) => r.picks.map((p) => ({ ...p, host: r.host }))).sort((a, b) => b.score - a.score)
    .filter((p) => !seen.has(norm(p.label)) && seen.add(norm(p.label))).slice(0, 3);
  return { ...mids[0], picks };
}

// ---------- 현재 단계 상태 + 애매하면 되묻기 (FR-13) ----------
function finishNow() {
  logEvent('finish_early', { step: state.current });
  const next = { ...state, current: state.steps.length, done: true };
  delete next.off;
  save(next);
}

function renderStatus() {
  const box = $('status');
  box.textContent = '';
  const n = state.current + 1;
  if (state.done) { box.textContent = T('stDone'); return; }
  const step = state.steps[state.current];
  // 결과를 받는 화면에 이미 와 있으면, 남은 단계를 하나씩 넘기지 않고 바로 마칠 수 있게 한다
  if (state.current < state.steps.length - 1 && [...reports.values()].some((r) => r.step === state.current && r.arrived)) {
    box.append(el('div', { id: 'arrived', style: 'margin:0 0 10px;padding:10px 12px;border-radius:12px;background:#eef2fd' }, el('b', { textContent: T('arrived') }), el('div', { className: 'hint', style: 'margin:2px 0 8px', textContent: T('arrived2') }),
      el('button', { id: 'finishnow', className: 'primary small', textContent: T('finishNow'), onclick: finishNow })));
  }
  if (step.kind !== 'click') {
    box.append(T('stManual', { text: step.text }), el('br'), T('stManual2', { next: T(state.current >= state.steps.length - 1 ? 'finish' : 'next') }));
    return;
  }
  if (notice) box.append(el('div', { className: 'hint', style: 'margin:0 0 6px', textContent: notice }));
  const best = bestReport();
  if (!best) { box.append(T('stWait')); return; }
  const p = best.picks[0];
  if (best.tier === 'high') {
    box.append(T(p.opener ? 'stOpen' : 'stHigh', { label: p.label, pct: pct(p.score) }));
  } else if (best.tier === 'mid') {
    box.append(el('b', { textContent: T('askTitle', { target: step.target }) }));
    const opts = el('div', { className: 'opts' });
    best.picks.forEach((x) => {
      opts.append(el('button', { className: 'ask', textContent: `${x.label}  (${pct(x.score)})`, onclick: () => answer(x.label, x.host || best.host) }));
    });
    opts.append(el('button', { className: 'asknone', textContent: T('askNone'), onclick: () => rejectAll(best.picks.map((x) => x.label)) }));
    box.append(opts);
  } else if (best.tier === 'hidden') {
    box.append(T('stHidden', { label: p.label }));
  } else {
    box.append(T('stNone', { target: step.target }));
  }
  // 못 찾았을 때 AI가 준 설명(왜 이 화면에 없는지, 어디서 하면 되는지)
  const noted = [...reports.values()].find((r) => r.step === state.current && r.note);
  if (noted) box.append(el('div', { id: 'ainote', className: 'hint', style: 'margin:8px 0 0;padding:8px 10px;border-radius:10px;background:#f4f1e6', textContent: T('aiNote', { note: noted.note }) }));
}

function patchStep(fn) {
  const steps = state.steps.map((x, k) => (k === state.current ? fn(x) : x));
  return save({ ...state, steps });
}

function answer(label, host) {
  const target = state.steps[state.current].target;
  notice = T('askSaved', { label });
  logEvent('answer', { step: state.current, target, label });
  if (host) {
    chrome.storage.local.get(LEARNED, (r) => {
      chrome.storage.local.set({ [LEARNED]: { ...(r[LEARNED] || {}), [host + '|' + norm(target)]: label } });
    });
  }
  reports.clear();
  patchStep((x) => ({ ...x, confirm: label }));
}

function rejectAll(labels) {
  logEvent('answer', { step: state.current, target: state.steps[state.current].target, label: null });
  reports.clear();
  patchStep((x) => ({ ...x, reject: [...(x.reject || []), ...labels] }));
}

// ---------- 길 벗어남 알림과 다시 길 찾기 (FR-10, FR-11) ----------
function renderOff() {
  const box = $('off');
  const off = state.off && !state.done ? state.off : null;
  box.hidden = !off;
  if (!off) return;
  box.textContent = '';
  box.append(el('b', { textContent: T('offTitle', { clicked: off.clicked || '?' }) }));
  const cur = [...reports.values()].filter((r) => r.step === state.current);
  const found = cur.some((r) => r.tier !== 'none' && r.tier !== 'manual');
  const resumes = cur.map((r) => r.resume).filter((x) => x != null);
  const resume = resumes.length ? Math.min(...resumes) : null;
  const msg = found ? T('offHere') : resume != null ? T('offStep', { n: resume + 1, target: state.steps[resume].target }) : T('offLost');
  box.append(el('div', { id: 'offmsg', style: 'margin-top:4px', textContent: msg }));
  const row = el('div', { className: 'row' });
  if (found || resume != null) {
    row.append(el('button', { id: 'reroute', className: 'primary small', textContent: T('reroute'), onclick: () => {
      const to = found ? state.current : resume;
      logEvent('reroute', { from: state.current, to });
      const next = { ...state, current: to };
      delete next.off;
      reports.clear();
      save(next);
    } }));
  } else {
    row.append(el('button', { id: 'goback', className: 'primary small', textContent: T('back'), onclick: async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab) chrome.tabs.goBack(tab.id).catch(() => {});
    } }));
  }
  row.append(el('button', { id: 'offdismiss', className: 'small', textContent: T('dismiss'), onclick: () => { const next = { ...state }; delete next.off; save(next); } }));
  box.append(row);
}

// ---------- 안내문 요약 (FR-14)과 내 조건 확인 (FR-09) ----------
function renderSummary() {
  const info = state.info || {};
  const dl = $('sumlist');
  dl.textContent = '';
  const add = (k, v) => { if (v) dl.append(el('dt', { textContent: T(k) }), el('dd', { textContent: v })); };
  if (info.title) dl.append(el('dd', { style: 'grid-column:1/-1;font-weight:700', textContent: info.title }));
  if (state.found) {   // 질문에서 나온 안내: 무엇을 물었고, 어디서 온 내용인지 밝힌다
    add('sumAsk', state.found.q);
    const dd = el('dd', { id: 'foundnote', style: 'grid-column:1/-1' });
    foundNote(state.found, dd);
    dl.append(dd);
  }
  add('sumPeriod', info.period);
  add('sumWho', info.who);
  add('sumDocs', (info.docs || []).join(', '));
  add('sumContact', info.contact);
  if (state.url && /^https?:\/\//.test(state.url)) {   // 안내문에 적힌 신청 사이트: 누르면 새 탭으로 연다
    const a = el('a', { id: 'siteurl', href: state.url, target: '_blank', rel: 'noopener', textContent: state.url.replace(/^https?:\/\//, '') });
    const dd = el('dd', {}); dd.append(a);
    dl.append(el('dt', { textContent: T('sumSite') }), dd);
  }
  const c = state.steps.filter((s) => s.kind === 'click').length;
  add('sumSteps', T('sumStepsVal', { n: state.steps.length, c, m: state.steps.length - c }));
  const d = info.deadline, badge = $('deadline');
  badge.hidden = !d;
  if (d) {
    badge.className = 'badge' + (d.state === 'over' ? ' over' : '');
    badge.textContent = T({ left: 'dLeft', today: 'dToday', over: 'dOver', soon: 'dSoon' }[d.state], { n: d.days });
  }
  const conds = info.conditions || [];
  $('condbox').hidden = !conds.length;
  const wrap = $('conds');
  wrap.textContent = '';
  const checks = state.checks || [];
  conds.forEach((text, i) => {
    const cb = el('input', { type: 'checkbox', checked: !!checks[i] });
    cb.onchange = () => { const now = state.checks || []; save({ ...state, checks: conds.map((_, k) => (k === i ? cb.checked : !!now[k])) }); };
    wrap.append(el('label', {}, cb, el('span', { textContent: text })));
  });
  const left = conds.filter((_, i) => !checks[i]).length;
  $('condmsg').textContent = left ? T('condLeft', { n: left }) : T('condAll');
}

// ---------- 길 그림: 구불구불한 점선 위에 단계 번호를 놓는다. 지나온 구간은 파란 실선, 지금 단계는 테두리가 있는 큰 점 ----------
function renderRoute() {
  const svg = $('route'), NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const n = state.steps.length, cur = state.done ? n : state.current;
  svg.textContent = '';
  svg.setAttribute('aria-label', T('routeLabel', { n, k: Math.min(cur + 1, n) }));
  const small = n > 8;                                  // 단계가 많으면 번호 없는 작은 점으로 그린다 (지금 단계만 번호)
  const gap = (316 - 12) / (n + 1);
  const pts = [[12, 62]];
  for (let i = 0; i < n; i++) pts.push([12 + gap * (i + 1), i % 2 ? 64 : 28]);
  pts.push([320, n % 2 ? 50 : 42]);
  const d = (list) => list.map((p, i) => { if (!i) return `M${p[0]} ${p[1]}`; const q = list[i - 1], h = (p[0] - q[0]) / 2; return `C ${q[0] + h} ${q[1]}, ${p[0] - h} ${p[1]}, ${p[0]} ${p[1]}`; }).join(' ');
  svg.append(mk('path', { d: d(pts), fill: 'none', stroke: '#a9b4d0', 'stroke-width': 3.2, 'stroke-dasharray': '0.1 8.5', 'stroke-linecap': 'round' }));
  if (cur > 0) svg.append(mk('path', { d: d(pts.slice(0, Math.min(cur, n) + 1 + (state.done ? 1 : 0))), fill: 'none', stroke: '#3f5bd8', 'stroke-width': 3.2, 'stroke-linecap': 'round' }));
  svg.append(mk('circle', { cx: 12, cy: 62, r: 6, fill: '#f5f7fb', stroke: cur > 0 ? '#3f5bd8' : '#a9b4d0', 'stroke-width': 3.2 }));
  const goal = state.done || cur === n - 1 ? '#3f5bd8' : '#a9b4d0', gy = pts[n + 1][1];
  svg.append(mk('rect', { x: 318, y: gy - 14, width: 32, height: 26, rx: 7, fill: state.done ? '#3f5bd8' : '#f5f7fb', stroke: goal, 'stroke-width': 3 }));
  svg.append(state.done ? mk('path', { d: `M327 ${gy - 1} l5 5 l9 -10`, fill: 'none', stroke: '#fff', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
    : mk('path', { d: `M330 ${gy - 8} v12 l3.2 -3.2 l2.6 5.4 l2.2 -1 l-2.6 -5.4 h4.2 z`, fill: goal }));
  state.steps.forEach((s, i) => {
    const [x, y] = pts[i + 1], g = mk('g', { class: 'n' + (i === cur ? ' cur' : '') });
    g.append(mk('title', {}, `${i + 1}. ${s.kind === 'click' ? s.target : T('manual')}`));
    if (i < cur) {
      g.append(mk('circle', { cx: x, cy: y, r: small ? 6 : 11, fill: '#3f5bd8' }));
      if (!small) g.append(mk('path', { d: `M${x - 4.5} ${y + 0.5} l3 3 l6 -6.5`, fill: 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    } else if (i === cur) {
      g.append(mk('circle', { cx: x, cy: y, r: 14, fill: '#fff', stroke: '#3f5bd8', 'stroke-width': 3 }), mk('text', { x, y: y + 4.5 }, i + 1));
    } else {
      g.append(mk('circle', { cx: x, cy: y, r: small ? 5 : 11, fill: '#dde5f6' }));
      if (!small) g.append(mk('text', { x, y: y + 4.5 }, i + 1));
    }
    g.addEventListener('click', () => { if (i !== state.current || state.done) jump(i); });
    svg.append(g);
  });
}

let shownStep = '';
function render() {
  const on = !!(state && state.active);
  $('input').hidden = on;
  $('guide').hidden = !on;
  if (!on) { renderHistory(); return; }
  const n = state.steps.length;
  $('progress').firstElementChild.style.width = (100 * Math.min(state.current, n)) / n + '%';
  renderRoute();
  const cs = state.steps[Math.min(state.current, n - 1)];
  $('nowkick').textContent = T(state.done ? 'kickDone' : cs.kind === 'click' ? 'kickClick' : 'kickManual');
  $('nowtitle').textContent = state.done ? (state.info && state.info.title) || T('stDone') : cs.kind === 'click' ? cs.target : cs.text;
  $('donecount').textContent = T('doneCount', { k: Math.min(state.current, n), n });
  renderSummary();
  renderOff();
  renderStatus();
  const ol = $('steps');
  ol.textContent = '';
  state.steps.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = i === state.current && !state.done ? 'cur' : i < state.current ? 'done' : '';
    const num = el('div', { className: 'num', textContent: i < state.current ? '✓' : i + 1, title: T('jump'), tabIndex: 0 });
    num.setAttribute('role', 'button');
    num.onclick = () => jump(i);
    num.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(i); } };
    const body = el('div', { className: 'body' });
    if (s.kind === 'click') {
      const inp = el('input', { value: s.target });
      inp.addEventListener('change', () => {
        const steps = state.steps.map((x, k) => (k === i ? { ...x, target: inp.value.trim(), confirm: undefined, reject: undefined } : x));
        save({ ...state, steps });
      });
      body.append(inp);
    } else {
      body.append(el('b', { textContent: T('manual') }));
    }
    const src = el('div', { className: 'src', textContent: T('src') + s.text });
    if (s.caution) src.append(el('span', { className: 'tag', textContent: T('caution') }));
    body.append(src);
    // 단계 줄 어디를 눌러도 그 단계로 간다 (글자를 고치는 입력칸은 제외)
    li.title = T('jump');
    li.onclick = (e) => { if (e.target.closest('input,button,a,.num')) return; if (i !== state.current || state.done) jump(i); };
    li.append(num, body);
    ol.append(li);
  });
  $('next').textContent = T(state.current >= n - 1 ? 'finish' : 'next');
  $('navpos').textContent = state.done ? '' : `${Math.min(state.current + 1, n)} / ${n}`;
  // 단계가 바뀌면 지금 단계가 보이도록 목록을 옮긴다 (글자를 고치는 중에는 화면을 움직이지 않는다)
  const mark = state.startedAt + '|' + state.current;
  if (mark !== shownStep) {
    // 질문에서 나온 안내는 어디서 온 내용인지 보이도록 요약을 펼쳐 두고, 안내문에서 나온 안내는 접어 둔다
    if (!shownStep.startsWith(state.startedAt + '|')) $('summary').open = !!state.found;
    shownStep = mark;
    // 지금 할 일은 맨 위의 길 그림과 큰 카드에 있으므로, 단계가 바뀌면 패널을 맨 위로 올린다
    if (!(document.activeElement && document.activeElement.tagName === 'INPUT')) window.scrollTo(0, 0);
  }
}

// 단계 번호를 누르면 그 단계로 옮기고, 그 단계의 목표가 보였던 화면이 따로 있으면 그 화면으로 돌아간다.
// Waylo는 주소만 옮긴다. 버튼을 대신 누르지는 않는다.
function jump(i) {
  const id = state.startedAt;
  logEvent('manual_move', { from: state.current, to: i });
  const next = { ...state, current: i, done: false };
  delete next.off;
  save(next);
  chrome.storage.local.get('waylo_where', (r) => {
    const w = r.waylo_where;
    const url = w && w.id === id && w.urls ? w.urls[i] : null;
    if (url) chrome.runtime.sendMessage({ type: 'waylo_jump', url }).catch(() => {});
  });
}

function go(delta) {
  const n = state.steps.length;
  const current = Math.max(0, Math.min(n, state.current + delta));
  logEvent('manual_move', { from: state.current, to: current });
  const next = { ...state, current, done: current >= n };
  // 사용자가 '누르기' 단계를 손으로 두 번 넘겼다면 이 문서의 AI 분석이 화면과 안 맞는 것이다:
  // 저장해 둔 분석을 버려서, 같은 문서를 다시 넣으면 새로 분석하게 한다 (틀린 결과가 계속 되풀이되지 않게).
  const cur = state.steps[state.current];
  if (delta > 0 && cur && cur.kind === 'click') {
    next.skips = (state.skips || 0) + 1;
    if (next.skips === 2 && state.llmId) {
      logEvent('llm_dropped', { step: state.current });
      chrome.storage.local.get(LLMC, (r) => { const c = r[LLMC] || {}; delete c[state.llmId]; chrome.storage.local.set({ [LLMC]: c }); });
    }
  }
  delete next.off;
  save(next);
}

// ---------- 신청 기록 저장 (FR-17): 이 브라우저에만 남는다 ----------
function addHistory(s) {
  chrome.storage.local.get(HIST, (r) => {
    const list = (r[HIST] || []).filter((h) => h.id !== s.startedAt);
    const title = (s.info && s.info.title) || s.steps.map((x) => x.target).filter(Boolean).slice(0, 2).join(' > ');
    list.unshift({
      id: s.startedAt, title, finishedAt: Date.now(), ms: Date.now() - s.startedAt, url: s.url || null, info: s.info || null,
      steps: s.steps.map(({ id, kind, target, text, caution }) => ({ id, kind, target, text, caution })),
    });
    chrome.storage.local.set({ [HIST]: list.slice(0, 30) });
  });
}

function renderHistory() {
  chrome.storage.local.get(HIST, (r) => {
    const list = r[HIST] || [];
    const ul = $('history');
    ul.textContent = '';
    $('histempty').hidden = !!list.length;
    $('histclear').hidden = !list.length;
    list.forEach((h) => {
      const date = new Date(h.finishedAt).toLocaleDateString(ui.lang === 'en' ? 'en-US' : 'ko-KR');
      const meta = T('histItem', { date, n: h.steps.length, min: Math.max(1, Math.round(h.ms / 60000)) });
      const again = el('button', { className: 'small again', textContent: T('histAgain'), onclick: () => {
        reports.clear();
        logEvent('start', { steps: h.steps.length, again: true });
        save({ active: true, done: false, current: 0, steps: h.steps, url: h.url, info: h.info, checks: [], startedAt: Date.now() });
      } });
      ul.append(el('li', {}, el('div', { className: 't' }, el('b', { textContent: h.title }), el('span', { className: 'hint', style: 'margin:0', textContent: meta })), again));
    });
  });
}

$('histclear').onclick = () => chrome.storage.local.remove(HIST, renderHistory);

$('pick').onclick = () => $('pdf').click();
$('pdf').onchange = async () => {
  const file = $('pdf').files[0];
  if (!file) return;
  $('pdfname').textContent = file.name + T('reading');
  try {
    imgPdf = null;
    let text = /\.txt$/i.test(file.name) ? await file.text() : await Waylo.pdfText(await file.arrayBuffer());
    if (!text.replace(//g, '').trim()) {   // 글자가 없는 그림 PDF
      const c = await getCfg();
      if (c.llm !== false) {   // AI 분석이 켜져 있으면(기본) PDF를 그대로 읽힌다 (시작을 누를 때 보낸다)
        imgPdf = { name: file.name, buf: await file.arrayBuffer() };
        $('notice').value = '';
        $('pdfname').textContent = file.name + T('llmImg');
        $('pdf').value = '';
        return;
      }
      text = await Waylo.pdfOcr(await file.arrayBuffer(), (p, n) => { $('pdfname').textContent = file.name + T('ocr', { p, n }); });
    }
    if (!text.replace(//g, '').trim()) throw new Error('empty');
    $('notice').value = text;
    $('pdfname').textContent = file.name;
  } catch (e) {
    $('pdfname').textContent = '';
    alertInline(T(e.message === 'empty' ? 'errScan' : 'errPdf'));
  }
  $('pdf').value = '';
};

$('sample').onclick = () => { $('notice').value = SAMPLE; };

let imgPdf = null;   // AI로 읽을 그림 PDF (글자가 없는 것)
let llmUrl = null;   // AI가 안내문에서 읽은 신청 사이트 주소
let llmId = null;    // 지금 쓰는 단계가 AI 분석에서 나왔다면 그 문서의 저장 이름
const LLMC = 'waylo_llm_cache', SRV = 'waylo_server';
const getCfg = async () => (await chrome.storage.local.get(CFG))[CFG] || {};

// 서버 주소는 사용자가 넣지 않는다: 마지막으로 됐던 주소 -> 기본 주소 -> 공개 파일에 적힌 새 주소 순으로 찾는다
async function getServer() {
  const last = (await chrome.storage.local.get(SRV))[SRV];
  const found = await Waylo.llm.resolveServer([last, Waylo.config.server], Waylo.config.pointer);
  if (!found) throw new Error('no server');
  if (found.server !== last) chrome.storage.local.set({ [SRV]: found.server });
  return found.server;
}

// 질문으로 신청 방법을 찾는다. 찾은 글은 안내문을 직접 넣은 것과 같은 길로 간다. 못 찾으면 null.
let found = null;   // { q, grounded, sources } — 지금 안내가 질문에서 나왔을 때
// 직접 확인해 둔 길: 실제 화면에서 끝까지 확인한 일은 서버에 묻지 않고 확인된 안내문을 바로 쓴다 (빠르고, 매번 같은 결과)
const KS = (kind, target, text, caution) => ({ kind, target: target || null, text: text || target, caution: !!caution });
const KNOWN = [
  { keys: ['국민연금', '가입증명'], title: '국민연금 가입증명서 발급', url: 'https://www.nps.or.kr', steps: [
    KS('click', '로그인'), KS('click', '전자민원', '전자민원 > 개인 > 증명서 발급 메뉴로 이동한다'), KS('click', '개인'), KS('click', '증명서 발급'),
    KS('click', '발급하기', '가입자 가입증명(국/영문)의 [발급하기] 버튼을 누른다'),
    KS('manual', null, '개인정보 수집·이용에 동의한다'), KS('click', '확인', '[확인] 버튼을 누른다', true)] },
  { keys: ['큐넷', '확인서'], title: '큐넷 확인서 발급 신청', url: 'https://www.q-net.or.kr', steps: [
    KS('click', '로그인'), KS('click', '자격증·확인서', '자격증·확인서 > 확인서발급 > 확인서발급 신청 메뉴로 이동한다'), KS('click', '확인서발급'), KS('click', '확인서발급 신청'),
    KS('manual', null, '자격구분, 시험구분, 확인서종류를 선택하고 발급용도를 입력한다'), KS('click', '신청', '[신청] 버튼을 누른다', true)] },
];
function knownGuide(q) {
  const n = norm(q).replace(/qnet/g, '큐넷');
  return KNOWN.find((k) => k.keys.every((w) => n.includes(norm(w)))) || null;
}

async function findNotice(q) {
  if ((await getCfg()).llm === false) { alertInline(T('findOff')); return null; }
  alertInline(T('finding'), true);
  const t0 = Date.now();
  try {
    const r = await Waylo.llm.find(await getServer(), q);
    logEvent('find', { ok: true, grounded: r.grounded, ms: Date.now() - t0 });
    found = { q, grounded: r.grounded, sources: r.sources };
    showFound(r.text);
    alertInline('');
    return r.text;
  } catch (e) {
    logEvent('find', { ok: false, error: String(e.message).slice(0, 40), ms: Date.now() - t0 });
    alertInline(T('findFail'));
    return null;
  }
}
function foundNote(f, box) {
  box.append(el('p', { className: 'hint', style: 'margin:0', textContent: T(f.grounded ? 'foundWeb' : 'foundAi') }));
  if (f.sources && f.sources.length) {
    const p = el('p', { className: 'hint', style: 'margin:4px 0 0', textContent: T('foundSrc') + ': ' });
    f.sources.forEach((x, i) => { if (i) p.append(', '); p.append(el('a', { href: x.url, target: '_blank', rel: 'noopener', textContent: x.title || String(i + 1) })); });
    box.append(p);
  }
}
function showFound(text) {
  const box = $('foundbox');
  box.textContent = '';
  box.hidden = !text;
  if (!text) return;
  box.append(el('b', { textContent: found.q }), el('pre', { textContent: text }));
  foundNote(found, box);
}

// 안내문을 AI로 읽는다. 꺼져 있거나 실패하면 null (그러면 기존 규칙 분석으로 간다).
async function llmProcs(text) {
  const c = await getCfg();
  llmId = null;
  if (c.llm === false) return null;   // 기본은 켜짐. 사용자가 끈 경우에만 쓰지 않는다
  const pdf = !text.trim() && imgPdf ? imgPdf.buf : null;
  if (!pdf && text.replace(//g, '').trim().length < 40) return null;
  const id = pdf ? 'v2pdf:' + imgPdf.name + ':' + pdf.byteLength : 'v2txt:' + Waylo.llm.hash(text);
  const cache = (await chrome.storage.local.get(LLMC))[LLMC] || {};
  if (cache[id]) { llmUrl = cache[id].url || null; llmId = id; return cache[id].procs; }   // 같은 문서는 다시 보내지 않는다
  alertInline(T('llmReading'), true);
  const t0 = Date.now();
  try {
    const server = await getServer();
    const paths = pdf ? [] : Waylo.parser.procedures(text).map((p) => p.path);
    const r = await Waylo.llm.analyze({ text, pdf: pdf ? pdf.slice(0) : null, server, paths });
    logEvent('llm', { ok: true, model: r.model, ms: Date.now() - t0, procs: r.procs.length, pdf: !!pdf });
    const keys = Object.keys(cache);
    if (keys.length >= 5) delete cache[keys[0]];
    cache[id] = { at: Date.now(), procs: r.procs, url: r.url };
    llmUrl = r.url || null;
    llmId = id;
    chrome.storage.local.set({ [LLMC]: cache });
    alertInline('');
    return r.procs;
  } catch (e) {
    logEvent('llm', { ok: false, error: String(e.message).slice(0, 40), ms: Date.now() - t0, pdf: !!pdf });
    alertInline(T('llmFail'));
    return null;
  }
}

$('analyze').onclick = async () => {
  let text = $('notice').value;
  $('analyze').disabled = true;
  found = null;
  showFound('');
  try {
    if (!imgPdf && Waylo.llm.isQuestion(text)) {   // 짧은 한 줄: 질문으로 보고 신청 방법을 찾아 온다
      const known = knownGuide(text);
      if (known) {
        logEvent('find', { ok: true, known: true });
        start(known.steps.map((x) => ({ ...x })), known.url, '');
        save({ ...state, info: { ...(state.info || {}), title: known.title } });
        return;
      }
      const got = await findNotice(text.trim());
      if (!got) return;
      // 찾아 온 글은 정해 둔 형식(번호 목록, '>' 경로, [버튼])이라 규칙 분석으로 바로 읽는다: AI를 한 번 더 부르지 않아 빠르고 결과가 일정하다
      analyzeRules(got);
      return;
    }
    const viaLlm = await llmProcs(text);
    if (viaLlm && viaLlm.length) {
      const url = Waylo.parser.parse(text.replace(//g, '')).url || llmUrl;
      if (viaLlm.length === 1) start(viaLlm[0].steps, url, text); else showProcs(viaLlm, url, text);
      return;
    }
    if (!text.trim() && imgPdf) {   // AI로 못 읽은 그림 PDF: 그림 속 글자를 읽어 기존 방식으로
      text = await Waylo.pdfOcr(imgPdf.buf.slice(0), (p, n) => { $('pdfname').textContent = imgPdf.name + T('ocr', { p, n }); });
      $('pdfname').textContent = imgPdf.name;
      $('notice').value = text;
      imgPdf = null;
    }
  } catch (e) { /* 아래 기존 분석으로 */ } finally { $('analyze').disabled = false; }
  if (!text.trim()) return;
  analyzeRules(text);
};

function analyzeRules(text) {
  const parsed = Waylo.parser.parse(text.replace(//g, ''));
  let { steps } = parsed;
  const url = parsed.url;
  // 가이드북처럼 여러 절차가 든 긴 문서: 통째로 한 절차로 만들지 않고, 어떤 절차를 할지 먼저 고르게 한다.
  const procs = Waylo.parser.procedures(text);
  if (procs.length >= 2 && steps.length > 15) { showProcs(procs, url, text); return; }
  if (procs.length === 1 && steps.length > 25) steps = procs[0].steps;
  if (!steps.length) { alertInline(T('errNoSteps')); return; }
  start(steps, url, text);
}

function start(steps, url, text) {
  $('procs').hidden = true;
  reports.clear();
  notice = '';
  logEvent('start', { steps: steps.length });
  save({ active: true, done: false, current: 0, steps, url, info: Waylo.parser.info(text.replace(//g, '')), checks: [], startedAt: Date.now(), llmId: llmId || undefined, found: found || undefined });
  $('notice').value = '';
  showFound('');
}

function showProcs(procs, url, text) {
  const box = $('procs');
  box.textContent = '';
  box.hidden = false;
  box.append(el('b', { textContent: T('procTitle', { n: procs.length }) }), el('p', { className: 'hint', textContent: T('procHint') }));
  const sorted = [...procs].sort((a, b) => (b.steps.length - b.path.length) - (a.steps.length - a.path.length) || b.count - a.count);
  for (const p of sorted) {
    const extra = p.steps.length - 1 - p.path.length;
    const btn = el('button', { className: 'proc', onclick: () => start(p.steps, url, text) });
    btn.append(el('b', { textContent: p.title }), el('span', { className: 'hint', textContent: p.path.join(' > ') }),
      el('span', { className: 'hint', textContent: T('procMeta', { n: p.steps.length, page: p.page }) + (extra > 0 ? T('procDetail') : '') }));
    box.append(btn);
  }
  box.scrollIntoView({ block: 'start' });
}

function alertInline(msg, neutral) {
  let p = $('err');
  if (!p) { p = document.createElement('p'); p.id = 'err'; $('loading').after(p); }
  $('loading').hidden = !(neutral && msg);   // 기다리는 동안(찾는 중·읽는 중)에만 로딩 막대를 보인다
  p.style.color = neutral ? '#1d64d8' : '#b42318';
  p.textContent = msg;
}

$('prev').onclick = () => go(-1);
$('next').onclick = () => go(1);
$('finishfoot').onclick = finishNow;
$('reset').onclick = () => { reports.clear(); notice = ''; save({ active: false }); };
$('export').onclick = () => {
  chrome.storage.local.get(LOG, (r) => {
    const blob = new Blob([JSON.stringify(r[LOG] || [], null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'waylo-log.json';
    a.click();
  });
};

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== 'waylo_report' || !sender.tab) return;
  reports.set(sender.tab.id + ':' + sender.frameId, msg);
  if (state && state.active) { renderOff(); renderStatus(); }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[HIST] && !(state && state.active)) renderHistory();
  if (!changes[KEY]) return;
  const prev = changes[KEY].oldValue || null;   // 패널 자신이 바꾼 경우에도 이전 값과 비교할 수 있게 저장소의 이전 값을 쓴다
  state = changes[KEY].newValue || null;
  if (!prev || !state || prev.current !== state.current) { reports.clear(); notice = ''; }
  if (state && state.done && !(prev && prev.done)) {
    logEvent('done', { ms: Date.now() - state.startedAt });
    addHistory(state);
  }
  render();
});

// ---------- 설정: 언어 ----------
Object.entries(I.langs).forEach(([code, name]) => $('lang').append(el('option', { value: code, textContent: name })));
function saveUi() { chrome.storage.local.set({ [UI]: ui }); }
$('lang').onchange = () => { ui = { ...ui, lang: $('lang').value }; saveUi(); applyLang(); render(); };

chrome.storage.local.get([KEY, UI], (r) => {
  state = r[KEY] || null;
  ui = { ...ui, ...(r[UI] || {}) };
  $('lang').value = ui.lang;
  applyLang();
  render();
});

// ---------- AI 분석 설정 ----------
function saveCfg() {
  chrome.storage.local.set({ [CFG]: { llm: $('llmOn').checked } });
}
['llmOn'].forEach((id) => $(id).addEventListener('change', saveCfg));
chrome.storage.local.get(CFG, (r) => {
  const c = r[CFG] || {};
  $('llmOn').checked = c.llm !== false;
});

// 지금 올라가 있는 확장이 최신인지 한눈에 보이게 버전을 제목 옆에 적는다
document.querySelector('header b').append(el('span', { id: 'ver', style: 'font-size:11px;font-weight:400;color:#6b7280;margin-left:6px', textContent: 'v' + chrome.runtime.getManifest().version }));
