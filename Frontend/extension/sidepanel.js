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

// 그림 기호: sidepanel.html 맨 위에 모아 둔 <symbol>을 불러 쓴다
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const pad2 = (n) => String(n).padStart(2, '0');
// 받침에 따라 조사를 고른다 (을/를). 한글이 아니면 숫자·영문 끝소리로 어림한다.
function josa(word, withFinal, without) {
  const c = String(word || '').replace(/[^\p{L}\p{N}]+$/u, '').slice(-1);
  const k = c.charCodeAt(0);
  if (k >= 0xac00 && k <= 0xd7a3) return (k - 0xac00) % 28 ? withFinal : without;
  return /[136780lmnr]/i.test(c) ? withFinal : without;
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

// 맨 위 큰 카드의 모양을 정한다. mode: click(파랑) | manual(남색) | ask(후보 고르기) | off(길 벗어남)
function setCard(mode, kick, title, ic) {
  $('nowcard').className = mode;
  $('nowkick').textContent = kick;
  $('nowtitle').textContent = title;
  $('nowtitle').classList.toggle('long', title.length > 24);
  $('nowicon').replaceChildren(icon(ic));
  $('mode').textContent = T({ click: 'modeGuide', manual: 'modeManual', ask: 'modeAsk', off: 'modeOff' }[mode]);
}

// 로그인이 끝나기를 기다리는 중인가: 가장 최근에 보고한 화면(맨 위 프레임)을 따른다
function loginWait() {
  const top = [...reports.values()].filter((r) => r.isTop && r.step === state.current).sort((a, b) => b.at - a.at)[0];
  return !!top && top.tier === 'login' && !state.done;
}

function renderStatus() {
  const sub = $('nowsub'), box = $('status');
  sub.textContent = '';
  box.textContent = '';
  if (state.done) return;
  const step = state.steps[state.current];
  const isClick = step.kind === 'click';
  const wait = loginWait();
  $('next').replaceChildren(T(wait ? 'loginDone' : isClick ? 'next' : 'nextManual'), icon('check'));
  if (wait) {   // 로그인 전: 다음 단계는 안내하지 않는다
    setCard('manual', T('kickManual'), T('headLogin'), 'lock');
    sub.append(T('loginSub'));
    box.append(el('div', { id: 'loginwait', className: 'soft' }, icon('lock'), el('span', { textContent: T('manualNote') })));
    box.hidden = $('next').hidden = $('nowbtns').hidden = false;
    $('loc').hidden = true;
    return;
  }
  let mode = isClick ? 'click' : 'manual', kick = T(isClick ? 'kickClick' : 'kickManual'), ic = isClick ? 'scan' : 'lock';
  let title = isClick ? T('headClick', { target: step.target, eul: josa(step.target, '을', '를') }) : step.text;
  // 결과를 받는 화면에 이미 와 있으면, 남은 단계를 하나씩 넘기지 않고 바로 마칠 수 있게 한다
  if (state.current < state.steps.length - 1 && [...reports.values()].some((r) => r.step === state.current && r.arrived)) {
    box.append(el('div', { id: 'arrived', className: 'soft' }, el('b', { textContent: T('arrived') }), el('div', { className: 'hint', style: 'margin:2px 0 8px', textContent: T('arrived2') }),
      el('button', { id: 'finishnow', className: 'primary small', textContent: T('finishNow'), onclick: finishNow })));
  }
  if (!isClick) {
    sub.append(T('stManual2'));
    box.append(el('div', { className: 'soft' }, icon('lock'), el('span', { textContent: T('manualNote') })));
  } else {
    if (notice) sub.append(el('div', { className: 'said', textContent: notice }));
    const best = bestReport();
    const p = best && best.picks[0];
    if (!best) {
      sub.append(T('stWait'));
    } else if (best.tier === 'high') {
      sub.append(T(p.opener ? 'stOpen' : 'stHigh', { label: p.label, pct: pct(p.score) }));
    } else if (best.tier === 'mid') {
      mode = 'ask';
      title = T('headAsk');
      sub.append(T('askSub', { n: best.picks.length }));
      const opts = el('div', { className: 'opts' });
      best.picks.forEach((x, i) => {
        opts.append(el('button', { className: 'ask', type: 'button', onclick: () => answer(x.label, x.host || best.host) },
          el('span', { className: 'n', textContent: i + 1 }),
          el('span', { className: 't' }, el('small', { textContent: T('askPct', { pct: pct(x.score) }) }), el('b', { textContent: x.label })),
          icon('chev')));
      });
      opts.append(el('p', { className: 'hint', style: 'margin:0', textContent: T('askPickHint') }));
      opts.append(el('button', { className: 'asknone', type: 'button', onclick: () => rejectAll(best.picks.map((x) => x.label)) }, T('askNone'), icon('help')));
      box.append(opts);
    } else if (best.tier === 'hidden') {
      sub.append(T('stHidden', { label: p.label }));
    } else {
      sub.append(T('stNone', { target: step.target }));
    }
    // 못 찾았을 때 AI가 준 설명(왜 이 화면에 없는지, 어디서 하면 되는지)
    const noted = [...reports.values()].find((r) => r.step === state.current && r.note);
    if (noted) box.append(el('div', { id: 'ainote', className: 'soft', textContent: T('aiNote', { note: noted.note }) }));
  }
  const off = !!state.off;
  if (off) {
    mode = 'off'; kick = T('kickOff'); ic = 'refresh'; title = T('headOff');
    sub.textContent = T('offSub', { clicked: state.off.clicked || '?' });
  }
  setCard(mode, kick, title, ic);
  // 길에서 벗어났으면 다시 찾기만, 후보를 고르는 중이면 후보만 보인다
  box.hidden = off;
  const said = isClick && step.text && norm(step.text) !== norm(step.target);
  $('loc').hidden = off || mode === 'ask' || !said;
  $('loctext').textContent = said ? step.text : '';
  $('next').hidden = off || mode === 'ask';
  $('nowbtns').hidden = off;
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
  const off = state.off && !state.done && !loginWait() ? state.off : null;
  box.hidden = !off;
  if (!off) return;
  box.textContent = '';
  const step = state.steps[state.current];
  box.append(el('div', { className: 'was' }, el('span', { className: 'lab', textContent: T('offWas') }), el('b', { textContent: step.kind === 'click' ? step.target : step.text })));
  const cur = [...reports.values()].filter((r) => r.step === state.current);
  const found = cur.some((r) => r.tier !== 'none' && r.tier !== 'manual');
  const resumes = cur.map((r) => r.resume).filter((x) => x != null);
  const resume = resumes.length ? Math.min(...resumes) : null;
  const msg = found ? T('offHere') : resume != null ? T('offStep', { n: resume + 1, target: state.steps[resume].target }) : T('offLost');
  box.append(el('div', { id: 'offmsg', textContent: msg }));
  if (found || resume != null) {
    box.append(el('button', { id: 'reroute', className: 'primary big', type: 'button', onclick: () => {
      const to = found ? state.current : resume;
      logEvent('reroute', { from: state.current, to });
      const next = { ...state, current: to };
      delete next.off;
      reports.clear();
      save(next);
    } }, T('reroute'), icon('refresh')));
  } else {
    box.append(el('button', { id: 'goback', className: 'primary big', type: 'button', onclick: async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab) chrome.tabs.goBack(tab.id).catch(() => {});
    } }, T('back'), icon('left')));
  }
  box.append(el('button', { id: 'offdismiss', className: 'big', type: 'button', textContent: T('dismiss'), onclick: () => { const next = { ...state }; delete next.off; save(next); } }));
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
  // 접혀 있어도 남은 조건 수가 보이게 제목 옆에 적는다
  $('condbadge').className = 'badge' + (left ? ' over' : ' ok');
  $('condbadge').textContent = left ? T('condBadgeLeft', { n: left }) : T('condBadgeAll');
  // 요약과 조건 카드는 아래에 있으므로, 놓치면 안 되는 것(마감, 안 본 조건)만 목적지 아래에 작게 알린다
  const alerts = $('alerts');
  alerts.textContent = '';
  const alertChip = (cls, text, boxId) => alerts.append(el('button', { type: 'button', className: 'badge ' + cls, onclick: () => { $(boxId).open = true; $(boxId).scrollIntoView({ block: 'start', behavior: 'smooth' }); } }, text, icon('chev')));
  if (d) alertChip(d.state === 'over' ? 'over' : '', badge.textContent, 'summary');
  if (left) alertChip('over', T('condBadgeLeft', { n: left }), 'condbox');
  alerts.hidden = !alerts.children.length;
}

// ---------- 남은 길: 단계마다 막대 한 칸. 지나온 칸은 먹색, 지금 칸은 파랑. 누르면 그 단계로 간다 ----------
function renderSegs() {
  const box = $('segs'), n = state.steps.length, cur = state.done ? n : state.current;
  box.textContent = '';
  box.className = n > 12 ? 'many' : '';
  box.setAttribute('aria-label', T('routeLabel', { n, k: Math.min(cur + 1, n) }));
  state.steps.forEach((s, i) => {
    const seg = el('i', { className: i < cur ? 'done' : i === cur ? 'cur' : '', title: `${i + 1}. ${s.kind === 'click' ? s.target : T('manual')}` });
    seg.onclick = () => { if (i !== state.current || state.done) jump(i); };
    box.append(seg);
  });
}

const stepName = (s) => (s.kind === 'click' ? s.target : s.text);
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
function destTitle() {
  if (state.info && state.info.title) return state.info.title;
  if (state.found && state.found.q) return state.found.q;
  const last = [...state.steps].reverse().find((s) => s.kind === 'click');
  return last ? last.target : stepName(state.steps[state.steps.length - 1]);
}

// 맨 위 목적지, 그다음 단계, 주 버튼의 글자
function renderHead() {
  const n = state.steps.length, i = Math.min(state.current, n - 1), cs = state.steps[i];
  $('desttitle').textContent = destTitle();
  const site = hostOf(state.url) || tabInfo.host || '';
  $('destsite').hidden = !site;
  $('destsite').textContent = site;
  $('nownum').textContent = pad2(i + 1);
  $('next').replaceChildren(T(cs.kind === 'click' ? 'next' : 'nextManual'), icon('check'));
  const ns = state.steps[i + 1];
  $('nexttitle').textContent = ns ? stepName(ns) : T('nextEnd');
  $('nextnum').textContent = ns ? pad2(i + 2) : '';
  $('nexticon').replaceChildren(icon(!ns || i + 2 === n ? 'flag' : ns.kind === 'click' ? 'right' : 'lock'));
}

// 마친 화면: 따라온 단계를 다시 보여 주고, 신청 사이트를 열거나 새로 시작할 수 있게 한다
function renderDone() {
  const n = state.steps.length, title = state.info && state.info.title;
  $('donechip').textContent = T('doneChip', { n });
  $('donesub').textContent = title ? T('doneSubT', { title }) : T('doneSub');
  const ul = $('donelist');
  ul.textContent = '';
  state.steps.forEach((s, i) => ul.append(el('li', { title: T('jump'), onclick: () => jump(i) }, icon('check'), el('span', { textContent: stepName(s) }))));
  const ok = state.url && /^https?:\/\//.test(state.url);
  $('doneopen').hidden = !ok;
  if (ok) $('doneopen').href = state.url;
}

let shownStep = '';
function render() {
  const on = !!(state && state.active);
  $('input').hidden = on;
  $('guide').hidden = !on;
  if (!on) { $('mode').textContent = T('modeHome'); renderHistory(); showTab(); return; }
  const n = state.steps.length;
  $('run').hidden = $('allbox').hidden = !!state.done;
  $('donebox').hidden = !state.done;
  $('finishfoot').hidden = !!state.done;
  if (state.done) { $('mode').textContent = T('modeDone'); renderDone(); }
  renderSegs();
  renderHead();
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
  $('navpos').textContent = state.done ? '' : `${Math.min(state.current + 1, n)} / ${n}`;
  // 단계가 바뀌면 지금 단계가 보이도록 목록을 옮긴다 (글자를 고치는 중에는 화면을 움직이지 않는다)
  const mark = state.startedAt + '|' + state.current;
  if (mark !== shownStep) {
    // 안내를 새로 시작하면 맨 위의 요약은 접어 둔다 (필요할 때 눌러서 펼친다)
    if (!shownStep.startsWith(state.startedAt + '|')) $('summary').open = false;
    shownStep = mark;
    // 지금 할 일은 맨 위의 큰 카드에 있으므로, 단계가 바뀌면 패널을 맨 위로 올린다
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

// 지금 보고 있는 탭의 이름 (첫 화면의 "현재 열려 있는 탭에서 시작"과 안내 화면의 사이트 이름표에 쓴다)
let tabInfo = {};
async function showTab() {
  let info = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) info = await chrome.tabs.sendMessage(tab.id, { type: 'waylo_title' }, { frameId: 0 });
  } catch (e) { /* 확장이 들어갈 수 없는 탭 */ }
  tabInfo = info || {};
  $('tabname').textContent = tabInfo.title || tabInfo.host || T('legFromVal');
}
chrome.tabs.onRemoved.addListener((id) => { for (const k of [...reports.keys()]) if (k.startsWith(id + ':')) reports.delete(k); if (state && state.active) { renderOff(); renderStatus(); } });
chrome.tabs.onActivated.addListener(() => { showTab(); fitPage(); });
chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === 'complete') showTab(); if (info.status) fitPage(); });

// ---------- 화면 맞춤: 사이드패널이 차지한 만큼 사이트를 축소해서, 패널을 열기 전과 같은 배치(PC 화면)로 보이게 한다 ----------
// 패널이 열리면 사이트 폭이 줄어 모바일 배치로 바뀌거나 버튼이 접히는 사이트가 있다. 축소하면 사이트가 보는 폭은 그대로다.
// 축소는 그 탭에만 걸고(per-tab), 패널이 닫히면 background가 원래대로 돌린다.
let fitPort = null, fitTimer = 0;
const fitTabs = new Set();
function fitConnect() {
  try {
    fitPort = chrome.runtime.connect({ name: 'waylo_fit' });
    fitPort.onDisconnect.addListener(() => { fitPort = null; setTimeout(fitConnect, 500); });   // background가 쉬다가 깨어나면 다시 잇는다
    fitPort.postMessage({ tabs: [...fitTabs] });
  } catch (e) { fitPort = null; }
}
async function fitPage() {
  try {
    if (await chrome.tabs.getCurrent()) return;   // 사이드패널이 아니라 탭으로 열린 경우(시험)에는 하지 않는다
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab || !tab.width) return;
    const want = Math.max(0.5, Math.min(1, Math.round(100 * tab.width / (tab.width + window.innerWidth)) / 100));
    const now = await chrome.tabs.getZoom(tab.id);
    if (Math.abs(now - want) < 0.02) return;
    await chrome.tabs.setZoomSettings(tab.id, { scope: 'per-tab' });
    await chrome.tabs.setZoom(tab.id, want);
    fitTabs.add(tab.id);
    if (!fitPort) fitConnect(); else fitPort.postMessage({ tabs: [...fitTabs] });
  } catch (e) { /* 확장이 손댈 수 없는 탭(chrome:// 등) */ }
}
window.addEventListener('resize', () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitPage, 200); });
setInterval(() => { if (fitPort) try { fitPort.postMessage({ ping: 1 }); } catch (e) { /* 다시 이어진다 */ } }, 20000);
fitConnect();
fitPage();
// 안내문 파일을 받는다: PDF, 글 파일, 사진(여러 장 가능). 사진은 붙여 넣어도(Ctrl+V) 된다.
const isPhoto = (f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(f.name);
async function takeFiles(files) {
  const photos = files.filter(isPhoto);
  const file = photos.length ? null : files[0];
  if (!photos.length && !file) return;
  const name = photos.length ? (photos.length > 1 ? T('photoN', { name: photos[0].name || T('photo'), n: Math.min(photos.length, Waylo.MAX_PHOTOS) }) : photos[0].name || T('photo')) : file.name;
  $('pdfname').textContent = name + T('reading');
  alertInline('');
  try {
    imgPdf = null;
    // 사진은 쪽마다 한 장씩 든 PDF로 묶어, 글자가 없는 그림 PDF와 같은 길로 보낸다
    const buf = photos.length ? await Waylo.photosToPdf(photos) : null;
    let text = buf ? '' : /\.txt$/i.test(file.name) ? await file.text() : await Waylo.pdfText(await file.arrayBuffer());
    if (!text.replace(//g, '').trim()) {   // 글자가 없는 그림 PDF, 또는 사진
      const c = await getCfg();
      if (c.llm !== false) {   // AI 분석이 켜져 있으면(기본) 그대로 읽힌다 (시작을 누를 때 보낸다)
        imgPdf = { name, buf: buf || await file.arrayBuffer(), photo: !!buf };
        $('notice').value = '';
        $('pdfname').textContent = name + T(buf ? 'llmPhoto' : 'llmImg');
        return;
      }
      text = await Waylo.pdfOcr(buf || await file.arrayBuffer(), (p, n) => { $('pdfname').textContent = name + T('ocr', { p, n }); }, !!buf);
    }
    if (!text.replace(//g, '').trim()) throw new Error('empty');
    $('notice').value = text;
    $('pdfname').textContent = name;
  } catch (e) {
    $('pdfname').textContent = '';
    alertInline(T(e.message === 'empty' ? 'errScan' : e.message === 'image' ? 'errPhoto' : 'errPdf'));
  }
}
$('pdf').onchange = async () => {
  const files = [...$('pdf').files];
  await takeFiles(files);
  $('pdf').value = '';
};
// 캡처한 그림을 안내문 칸에 붙여 넣으면 사진을 올린 것과 같다 (글자를 붙여 넣는 것은 그대로 둔다)
$('notice').addEventListener('paste', (e) => {
  const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(isPhoto);
  if (!files.length || (e.clipboardData.getData('text') || '').trim()) return;
  e.preventDefault();
  takeFiles(files);
});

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
      text = await Waylo.pdfOcr(imgPdf.buf.slice(0), (p, n) => { $('pdfname').textContent = imgPdf.name + T('ocr', { p, n }); }, imgPdf.photo);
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
  p.style.color = neutral ? '#2332b8' : '#b42318';
  p.textContent = msg;
}

$('prev').onclick = () => go(-1);
$('next').onclick = () => {
  if (!loginWait()) { go(1); return; }
  // "로그인했어요": 단계는 그대로 두고 안내를 잇는다 (로그인했는데 화면에서 알아보지 못한 사이트)
  logEvent('login_ok', { step: state.current });
  reports.clear();
  save({ ...state, loginOk: true });
};
$('finishfoot').onclick = finishNow;
$('reset').onclick = $('donenew').onclick = () => { reports.clear(); notice = ''; save({ active: false }); };
// 화면이 달라요: 전체 단계를 펼쳐서, 맞는 단계로 옮기거나 찾을 이름을 고칠 수 있게 한다
$('diff').onclick = () => { $('allbox').open = true; $('allbox').scrollIntoView({ block: 'start', behavior: 'smooth' }); };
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
  reports.set(sender.tab.id + ':' + sender.frameId, { ...msg, at: Date.now() });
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

// ---------- 설정 ----------
function saveUi() { chrome.storage.local.set({ [UI]: ui }); }

chrome.storage.local.get([KEY, UI], (r) => {
  state = r[KEY] || null;
  ui = { ...ui, ...(r[UI] || {}), lang: 'ko' };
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
$('ver').textContent = 'Waylo v' + chrome.runtime.getManifest().version;
