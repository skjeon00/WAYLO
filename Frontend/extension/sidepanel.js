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
let ui = { lang: 'ko', voice: false };
let reports = new Map(); // `${tabId}:${frameId}` -> report
let notice = '';         // 되묻기에서 방금 고른 답을 한 번 알려 주는 문구
let spoken = '';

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
}

// ---------- 음성 안내 (FR-15): 같은 내용은 한 번만 읽는다 ----------
function speak(key, text) {
  if (!ui.voice || !text || key === spoken || !window.speechSynthesis) return;
  spoken = key;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = ui.lang === 'en' ? 'en-US' : 'ko-KR';
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
  document.body.dataset.spoken = text;   // 마지막으로 읽은 문장 (테스트와 화면 낭독기 확인용)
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
function renderStatus() {
  const box = $('status');
  box.textContent = '';
  const n = state.current + 1;
  if (state.done) { box.textContent = T('stDone'); return; }
  const step = state.steps[state.current];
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
    speak(`${state.current}:high:${p.opener}`, T(p.opener ? 'spOpen' : 'spClick', { n, label: p.label }));
  } else if (best.tier === 'mid') {
    box.append(el('b', { textContent: T('askTitle', { target: step.target }) }));
    const opts = el('div', { className: 'opts' });
    best.picks.forEach((x) => {
      opts.append(el('button', { className: 'ask', textContent: `${x.label}  (${pct(x.score)})`, onclick: () => answer(x.label, x.host || best.host) }));
    });
    opts.append(el('button', { className: 'asknone', textContent: T('askNone'), onclick: () => rejectAll(best.picks.map((x) => x.label)) }));
    box.append(opts);
    speak(`${state.current}:mid`, T('spAsk', { n }));
  } else if (best.tier === 'hidden') {
    box.append(T('stHidden', { label: p.label }));
  } else {
    box.append(T('stNone', { target: step.target }));
  }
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
  speak(`${state.current}:off:${off.at}`, T('spOff'));
}

// ---------- 안내문 요약 (FR-14)과 내 조건 확인 (FR-09) ----------
function renderSummary() {
  const info = state.info || {};
  const dl = $('sumlist');
  dl.textContent = '';
  const add = (k, v) => { if (v) dl.append(el('dt', { textContent: T(k) }), el('dd', { textContent: v })); };
  if (info.title) dl.append(el('dd', { style: 'grid-column:1/-1;font-weight:700', textContent: info.title }));
  add('sumPeriod', info.period);
  add('sumWho', info.who);
  add('sumDocs', (info.docs || []).join(', '));
  add('sumContact', info.contact);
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

function render() {
  const on = !!(state && state.active);
  $('input').hidden = on;
  $('guide').hidden = !on;
  if (!on) { renderHistory(); return; }
  const n = state.steps.length;
  $('progress').firstElementChild.style.width = (100 * Math.min(state.current, n)) / n + '%';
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
    li.append(num, body);
    ol.append(li);
  });
  $('next').textContent = T(state.current >= n - 1 ? 'finish' : 'next');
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
    let text = /\.txt$/i.test(file.name) ? await file.text() : await Waylo.pdfText(await file.arrayBuffer());
    if (!text.replace(//g, '').trim()) {   // 글자가 없는 그림 PDF: 그림 속 글자를 읽는다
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

$('analyze').onclick = () => {
  const text = $('notice').value;
  const parsed = Waylo.parser.parse(text.replace(//g, ''));
  let { steps } = parsed;
  const url = parsed.url;
  // 가이드북처럼 여러 절차가 든 긴 문서: 통째로 한 절차로 만들지 않고, 어떤 절차를 할지 먼저 고르게 한다.
  const procs = Waylo.parser.procedures(text);
  if (procs.length >= 2 && steps.length > 15) { showProcs(procs, url, text); return; }
  if (procs.length === 1 && steps.length > 25) steps = procs[0].steps;
  if (!steps.length) { alertInline(T('errNoSteps')); return; }
  start(steps, url, text);
};

function start(steps, url, text) {
  $('procs').hidden = true;
  reports.clear();
  notice = '';
  logEvent('start', { steps: steps.length });
  save({ active: true, done: false, current: 0, steps, url, info: Waylo.parser.info(text.replace(//g, '')), checks: [], startedAt: Date.now() });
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

function alertInline(msg) {
  let p = $('err');
  if (!p) { p = document.createElement('p'); p.id = 'err'; p.style.color = '#b42318'; $('analyze').parentElement.after(p); }
  p.textContent = msg;
}

$('prev').onclick = () => go(-1);
$('next').onclick = () => go(1);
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

// ---------- 설정: 언어, 음성 ----------
Object.entries(I.langs).forEach(([code, name]) => $('lang').append(el('option', { value: code, textContent: name })));
function saveUi() { chrome.storage.local.set({ [UI]: ui }); }
$('lang').onchange = () => { ui = { ...ui, lang: $('lang').value }; saveUi(); applyLang(); render(); };
$('voice').onchange = () => {
  ui = { ...ui, voice: $('voice').checked };
  saveUi();
  spoken = '';
  if (!ui.voice && window.speechSynthesis) speechSynthesis.cancel();
  if (state && state.active) renderStatus();
};

chrome.storage.local.get([KEY, UI], (r) => {
  state = r[KEY] || null;
  ui = { ...ui, ...(r[UI] || {}) };
  $('lang').value = ui.lang;
  $('voice').checked = !!ui.voice;
  applyLang();
  render();
});

// ---------- 기록 보내기 설정 ----------
function saveCfg() {
  chrome.storage.local.set({ [CFG]: { share: $('shareOn').checked, server: $('shareServer').value.trim(), key: $('shareKey').value.trim() } });
}
['shareOn', 'shareServer', 'shareKey'].forEach((id) => $(id).addEventListener('change', saveCfg));
chrome.storage.local.get(CFG, (r) => {
  const c = r[CFG] || {};
  $('shareOn').checked = !!c.share;
  $('shareServer').value = c.server || '';
  $('shareKey').value = c.key || '';
});

// 지금 올라가 있는 확장이 최신인지 한눈에 보이게 버전을 제목 옆에 적는다
document.querySelector('header b').append(el('span', { id: 'ver', style: 'font-size:11px;font-weight:400;color:#6b7280;margin-left:6px', textContent: 'v' + chrome.runtime.getManifest().version }));
