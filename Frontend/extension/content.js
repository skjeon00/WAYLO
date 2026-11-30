// 모든 페이지/프레임에서 실행된다. 현재 단계의 목표를 화면에서 찾아 파란 박스로 표시하고,
// 사용자가 누르면 다음 단계로 넘긴다. 누르기/입력은 절대 대신 하지 않는다.
(() => {
  if (window.__waylo) return;
  window.__waylo = true;

  const M = globalThis.Waylo.matcher;
  const Model = globalThis.Waylo.model;
  const I = globalThis.Waylo.i18n;
  // 학습 모델은 안내가 켜졌을 때만 불러온다(약 1MB, 확장 안에 들어 있는 파일). 실패하면 규칙+사전만 쓴다.
  let modelState = 'idle';   // idle -> loading -> ready | failed
  function loadModel() {
    modelState = 'loading';
    Promise.all([
      fetch(chrome.runtime.getURL('model/model.bin')).then((r) => r.arrayBuffer()),
      fetch(chrome.runtime.getURL('model/model.json')).then((r) => r.json()),
    ]).then(([buf, meta]) => {
      Model.load(buf, meta);
      M.setScorer((t, l) => 0.5 * M.lexical(t, l) + 0.5 * Model.score(t, l));
      modelState = 'ready';
    }).catch(() => { modelState = 'failed'; }).then(() => schedule(0));
  }
  const KEY = 'waylo_state', LOG = 'waylo_log', UI = 'waylo_ui', LEARNED = 'waylo_learned', WHERE = 'waylo_where';
  let learned = {};      // 사용자가 되묻기에서 골라 준 답: `${host}|${목표}` -> 메뉴 이름 (FR-13)
  const SEL = 'a[href],button,input[type=button],input[type=submit],input[type=image],[role=button],[role=link],[role=menuitem],[role=tab],[role=treeitem],[role=option],[onclick],summary,area[href],input[type=checkbox],input[type=radio]';   // treeitem: 학사행정 시스템류의 트리 메뉴
  const docId = Math.random().toString(36).slice(2);

  let state = null;      // {active, done, steps, current}
  let shown = [];        // [{el, target, label, score, opener, rank}]
  let tier = 'none', myScore = 0, suppressed = false, elsewhere = false;   // elsewhere: 다른 프레임이 안내를 띄우고 있음
  let timer = null, lastHref = location.href, lastHover = 0, scrolledStep = -1;
  let lastHit = null;    // 바로 앞 단계에서 누른 메뉴 {step, target, label, el, level}. 이름이 같은 하위 메뉴를 가려내는 데 쓴다.

  // ---------- 오버레이 (shadow DOM이라 사이트 CSS와 섞이지 않는다) ----------
  const host = document.createElement('waylo-overlay');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    .box{position:fixed;border:3px solid #1d64d8;border-radius:6px;box-shadow:0 0 0 4px rgba(29,100,216,.22);box-sizing:border-box}
    .box.mid,.box.opener{border-style:dashed}
    .tip{position:fixed;background:#1d64d8;color:#fff;font:600 13px/1.4 system-ui,'Malgun Gothic',sans-serif;padding:6px 10px;border-radius:6px;max-width:260px}
  </style><div id="layer"></div>`;
  const layer = shadow.getElementById('layer');
  let nodes = [], raf = 0;

  function place() {
    raf = 0;
    if (!shown.length) return;
    shown.forEach((it, i) => {
      const r = it.el.getBoundingClientRect();
      const [box, tip] = nodes[i];
      const gone = r.width === 0 && r.height === 0;
      box.style.display = tip.style.display = gone ? 'none' : '';
      if (gone) return;
      box.style.left = r.left - 4 + 'px';
      box.style.top = r.top - 4 + 'px';
      box.style.width = r.width + 8 + 'px';
      box.style.height = r.height + 8 + 'px';
      const below = r.bottom + 8 + 34 < window.innerHeight;
      tip.style.left = Math.max(4, Math.min(r.left - 4, window.innerWidth - 270)) + 'px';
      tip.style.top = (below ? r.bottom + 10 : Math.max(4, r.top - 42)) + 'px';
    });
    raf = requestAnimationFrame(place);
  }

  function setShown(items) {
    shown = items;
    layer.textContent = '';
    nodes = items.map((it) => {
      const box = document.createElement('div');
      box.className = 'box' + (it.opener ? ' opener' : tier === 'mid' ? ' mid' : '');
      const tip = document.createElement('div');
      tip.className = 'tip';
      const n = state.current + 1;
      tip.textContent = it.opener
        ? I.t({ hover: 'tipOpenHover', click: 'tipOpenClick' }[openHow(it.el)] || 'tipOpen', { n, label: it.label })
        : tier === 'mid'
          ? I.t('tipCand', { n, r: it.rank + 1, label: it.label })
          : I.t('tipClick', { n, label: it.label });
      layer.append(box, tip);
      return [box, tip];
    });
    if (items.length && !host.isConnected) document.documentElement.appendChild(host);
    if (!raf && items.length) place();
  }

  // ---------- 화면 읽기 ----------
  function labelOf(el) {
    let t = (el.innerText || el.textContent || el.value || '').trim();
    if (!t) t = el.getAttribute('aria-label') || el.title || (el.querySelector && el.querySelector('img[alt]') || {}).alt || '';
    return t.replace(/\s+/g, ' ').trim();
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.opacity !== '0';
  }

  function collect() {
    const out = [];
    const els = document.querySelectorAll(SEL);
    for (let i = 0; i < els.length && out.length < 3000; i++) {
      let el = els[i];
      // 체크박스·선택 단추는 옆에 적힌 글자가 이름이다. 박스는 그 글자(label)에 그린다.
      if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
        const lb = (el.labels && el.labels[0]) || el.closest('label');
        if (!lb) continue;
        el = lb;
      }
      let label = labelOf(el);
      if (el.tagName === 'LABEL' && el.querySelector('button,a,select')) {   // 항목 이름만: 옆에 붙은 '상세보기' 같은 버튼 글자는 뺀다
        const c = el.cloneNode(true);
        c.querySelectorAll('button,a,select').forEach((n) => n.remove());
        label = (c.textContent || '').replace(/\s+/g, ' ').trim();
      }
      if (label.length >= 1 && label.length <= 40) out.push({ el, label });
    }
    return out;
  }

  // 접힌 메뉴가 어떻게 열리는지: 마우스를 올리면 열리는지(hover), 눌러야 열리는지(click), 알 수 없는지(null).
  // 스타일시트의 :hover 규칙과 요소의 종류로 판단한다. 스크립트로 여는 메뉴는 알 수 없어 null이 된다.
  let hoverSel = null, hoverSheets = -1;
  function hoverSelectors() {
    if (hoverSel && hoverSheets === document.styleSheets.length) return hoverSel;
    hoverSel = []; hoverSheets = document.styleSheets.length;
    const walk = (rules) => {
      for (const r of rules) {
        if (r.cssRules && !r.selectorText) { try { walk(r.cssRules); } catch (e) { /* ignore */ } continue; }
        if (!r.selectorText || r.selectorText.indexOf(':hover') < 0) continue;
        for (const sel of r.selectorText.split(',')) {
          const i = sel.indexOf(':hover');
          if (i < 0 || !/\S/.test(sel.slice(i + 6))) continue;      // :hover 뒤에 하위 요소가 있어야 "올리면 다른 것이 나타나는" 규칙이다
          const base = sel.slice(0, i).trim();
          if (base && hoverSel.length < 400) hoverSel.push(base);
        }
      }
    };
    for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch (e) { /* 다른 출처의 스타일시트는 읽을 수 없다 */ } }
    return hoverSel;
  }
  function openHow(el) {
    const sels = hoverSelectors();
    let n = el;
    for (let d = 0; n && n !== document.body && d < 4; d++, n = n.parentElement) {
      for (const s of sels) { try { if (n.matches(s)) return 'hover'; } catch (e) { /* 잘못된 선택자 */ } }
    }
    const c = el.closest('button,summary,[aria-expanded],[aria-haspopup],[role=treeitem],[role=tab],[role=button]');
    if (c || el.querySelector('button,summary,[aria-expanded]')) return 'click';
    return null;
  }

  // 숨겨진 메뉴 항목이면, 그걸 품고 있는 "보이는" 조상을 찾아 거기를 열라고 안내한다.
  function openerOf(el) {
    let n = el.parentElement;
    while (n && n !== document.body && !isVisible(n)) n = n.parentElement;
    return n && n !== document.body && n !== document.documentElement ? n : null;
  }

  // 되묻기에서 사용자가 골라 준 답이 있으면 그 메뉴를 확신으로 안내하고, 아니라고 한 메뉴는 후보에서 뺀다.
  function pickStep(step, cands) {
    const answer = step.confirm || learned[location.hostname + '|' + M.norm(step.target)];
    if (answer) {
      const same = cands.filter((c) => M.norm(c.label) === M.norm(answer)).map((c) => ({ ...c, visible: isVisible(c.el), score: 1 }));
      const best = same.find((c) => c.visible) || same[0];
      if (best) return { tier: 'high', picks: [best] };
    }
    const no = (step.reject || []).map(M.norm);
    return pick(step.target, no.length ? cands.filter((c) => !no.includes(M.norm(c.label))) : cands);
  }

  // 방금 누른 바로 그 메뉴인가. 트리 메뉴는 펼칠 때 요소를 새로 만들기도 해서, 이름과 깊이가 같으면 같은 것으로 본다.
  function isLastHit(c) {
    if (c.el === lastHit.el) return true;
    if (!lastHit.level || M.norm(c.label) !== M.norm(lastHit.label)) return false;
    return c.el.getAttribute('aria-level') === lastHit.level;
  }

  function pick(target, cands) {
    const ranked = M.rank(target, cands).map((c) => {
      const visible = isVisible(c.el);
      return { ...c, visible, score: c.score * (visible ? 1 : 0.98) };
    }).sort((a, b) => b.score - a.score);
    return M.decide(ranked);
  }

  // ---------- 판단 ----------
  function evaluate() {
    timer = null;
    if (!state || !state.active || state.done) { tier = 'none'; myScore = 0; setShown([]); return; }
    if (modelState === 'idle') loadModel();
    if (modelState === 'loading') return;
    const step = state.steps[state.current];
    if (!step || step.kind !== 'click' || !step.target) {
      tier = 'manual'; myScore = 0; setShown([]); report([], null); return;
    }
    let cands = collect();
    // 이미 로그인한 상태면 '로그인' 단계는 건너뛴다. ('로그인 연장' 같은 엉뚱한 버튼을 가리키지 않도록)
    if (M.norm(step.target) === M.norm('로그인') && window.top === window && cands.some((c) => /^로그아웃$/.test(c.label.trim()) ) && !cands.some((c) => /^(?:통합\s*)?로그인$/.test(c.label.trim()))) {
      log('auto_skip', { step: state.current, target: step.target });
      setCurrent(state.current + 1);
      return;
    }
    const prev = lastHit && lastHit.step === state.current - 1 ? lastHit : null;
    // 안내문에 같은 이름이 연달아 나오면("장학관리 > 장학관리") 방금 누른 것은 빼고 그 아래 것을 찾는다.
    if (prev && M.norm(prev.target) === M.norm(step.target)) cands = cands.filter((c) => !isLastHit(c));
    let d = pickStep(step, cands);
    // 목표가 안 보이는데 방금 누른 메뉴와 이름이 같은 하위 메뉴가 생겼으면, 그걸 열어 보라고 안내한다.
    let via = null;
    // (후보가 전부 방금 누른 것과 같은 이름일 때도 마찬가지다. 그건 목표가 아니라 지나가는 길이다.)
    const onlyPrevName = prev && d.tier === 'mid' && d.picks.every((p) => M.norm(p.label) === M.norm(prev.label));
    if (prev && (d.tier === 'none' || onlyPrevName)) {
      via = cands.find((c) => M.norm(c.label) === M.norm(prev.label) && !isLastHit(c) && isVisible(c.el)) || null;
    }
    tier = d.tier;
    myScore = d.picks.length ? d.picks[0].score : 0;

    // 현재 단계 목표가 없는데 뒤 단계 목표가 뚜렷이 보이면 알린다 (단계 보정은 background가 프레임 전체를 보고 결정).
    let ahead = null;
    if (tier === 'none') {
      for (let j = state.current + 1; j < Math.min(state.steps.length, state.current + 3); j++) {
        const s = state.steps[j];
        if (s.kind !== 'click' || !s.target) continue;
        const dj = pick(s.target, cands);
        if (dj.tier === 'high' && dj.picks[0].visible) { ahead = j; break; }
      }
    }

    // 길을 벗어난 상태면, 지금 화면에서 다시 시작할 수 있는 단계를 찾는다 (FR-11). 가까운 앞 단계부터 본다.
    let resume = null;
    if (state.off && tier === 'none') {
      const order = [];
      for (let j = state.current - 1; j >= 0; j--) order.push(j);
      for (let j = state.current + 1; j < state.steps.length; j++) order.push(j);
      for (const j of order) {
        const s = state.steps[j];
        if (s.kind !== 'click' || !s.target) continue;
        const dj = pickStep(s, cands);
        if (dj.tier === 'high' && dj.picks[0].visible) { resume = j; break; }
      }
    }

    let items = d.picks.map((p, i) => {
      if (p.visible) return { el: p.el, target: p.el, label: p.label, score: p.score, opener: false, rank: i };
      const op = openerOf(p.el);
      return op ? { el: op, target: p.el, label: p.label, score: p.score, opener: true, rank: i } : null;
    }).filter(Boolean);
    if (d.picks.length && !items.length) tier = 'hidden';
    if (!via && onlyPrevName) { d = { tier: 'none', picks: [] }; tier = 'none'; myScore = 0; items = []; }   // 방금 누른 것만 남았으면 권하지 않는다
    if (via) {   // passive: 눌러도 단계는 그대로이고, 펼쳐진 뒤에 진짜 목표를 다시 찾는다
      tier = 'high'; myScore = 0.8; ahead = null;
      items = [{ el: via.el, target: via.el, label: step.target, score: 0.8, opener: true, passive: true, rank: 0 }];
      d = { tier, picks: [{ label: step.target, score: 0.8 }] };
    }

    setShown(items);
    if (tier === 'high' && items[0] && !items[0].opener && scrolledStep !== state.current) {
      scrolledStep = state.current;
      const r = items[0].el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) items[0].el.scrollIntoView({ block: 'center' });
    }
    report(d.picks.map((p, i) => ({ label: p.label, score: p.score, opener: !!(items[i] && items[i].opener) })), ahead, resume);
  }

  function schedule(ms) {
    if (timer) return;            // 스로틀: 계속 변하는 페이지에서도 최대 0.3초마다 한 번만 다시 본다
    timer = setTimeout(evaluate, ms == null ? 300 : ms);
  }

  function send(msg) {
    try { const p = chrome.runtime.sendMessage(msg); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 확장 재시작됨 */ }
  }

  function report(picks, ahead, resume) {
    send({ type: 'waylo_report', docId, isTop: window.top === window, host: location.hostname, step: state.current, tier, score: myScore, picks, ahead, resume: resume == null ? null : resume, model: modelState });
  }

  function log(type, data) {
    try {
      chrome.storage.local.get(LOG, (r) => {
        const arr = r[LOG] || [];
        arr.push({ t: Date.now(), type, host: location.hostname, ...data });
        chrome.storage.local.set({ [LOG]: arr.slice(-2000) });
      });
    } catch (e) { /* ignore */ }
  }

  function setCurrent(j) {
    state = { ...state, current: j, done: j >= state.steps.length };
    delete state.off;
    try { chrome.storage.local.set({ [KEY]: state }); } catch (e) { /* ignore */ }
    schedule(0);
  }

  // ---------- 이벤트 ----------
  document.addEventListener('click', (e) => {
    if (!state || !state.active || state.done) return;
    if (!shown.length && !elsewhere) return;      // 어느 프레임도 안내하고 있지 않으면 사용자가 스스로 찾는 중이다
    const t = e.target;
    const hit = suppressed ? null : shown.find((it) => !it.passive && (it.target.contains(t) || (t.labels && [...t.labels].includes(it.target))));
    if (hit) {
      log('hit', { step: state.current, tier, rank: hit.rank, target: state.steps[state.current].target, label: hit.label, score: +hit.score.toFixed(2) });
      lastHit = { step: state.current, target: state.steps[state.current].target, label: hit.label, el: hit.target, level: hit.target.getAttribute('aria-level') };
      setCurrent(state.current + 1);
      return;
    }
    if (shown.some((it) => it.passive && it.el.contains(t))) { schedule(100); return; }
    const c = t.closest && t.closest(SEL);
    if (c && c.tagName === 'INPUT' && (c.type === 'checkbox' || c.type === 'radio')) return;   // 항목을 체크하는 것은 길을 벗어난 게 아니다
    // 접힌 메뉴를 여는 동작은 잘못 누른 게 아니다: 누른 것이 목표를 품고 있거나, 목표가 든 하위 메뉴의 제목일 때.
    if (c && shown.some((it) => it.opener && (c.contains(it.target) || (c.parentElement && c.parentElement.contains(it.target))))) return;
    if (!c && shown.some((it) => it.opener && it.el.contains(t))) return;
    if (c) {
      const clicked = labelOf(c).slice(0, 40);
      log('miss', { step: state.current, tier, target: state.steps[state.current].target, clicked });
      send({ type: 'waylo_miss', step: state.current, clicked });   // 이 뒤에 화면이 바뀌면 길을 벗어난 것 (FR-10)
    }
  }, true);

  document.addEventListener('mouseover', () => {
    if (!shown.some((it) => it.opener)) return;   // CSS :hover 메뉴는 DOM 변화가 없어서 따로 본다
    const now = Date.now();
    if (now - lastHover > 250) { lastHover = now; schedule(150); }
  }, true);

  new MutationObserver((muts) => {
    if (!state || !state.active) return;
    if (muts.every((m) => m.target === host)) return;
    schedule();
  }).observe(document.documentElement, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-expanded'],
  });

  setInterval(() => {
    if (location.href !== lastHref) {
      const moved = location.href.replace(/#$/, '') !== lastHref.replace(/#$/, '');
      lastHref = location.href;
      if (state && state.active) { schedule(); if (moved) send({ type: 'waylo_nav' }); }
    }
  }, 700);

  // 각 단계의 목표가 보였던 화면 주소를 적어 둔다. 사이드패널에서 그 단계를 누르면 그 화면으로 돌아가는 데 쓴다.
  // 주소는 이 브라우저의 저장소에만 남고 밖으로 보내지 않는다.
  let remembered = '';
  function remember(step) {
    if (window.top !== window || !/^https?:/.test(location.href)) return;
    const mark = state.startedAt + '|' + step + '|' + location.href;
    if (mark === remembered) return;
    remembered = mark;
    chrome.storage.local.get(WHERE, (r) => {
      const w = r[WHERE] && r[WHERE].id === state.startedAt ? r[WHERE] : { id: state.startedAt, urls: {} };
      if (w.urls[step] === location.href) return;
      w.urls[step] = location.href;
      chrome.storage.local.set({ [WHERE]: w });
    });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'waylo_goto') {   // 사이드패널에서 단계를 눌렀다: 그 단계의 화면으로 이동 (맨 위 프레임만)
      if (window.top === window && /^https?:\/\//.test(msg.url || '') && msg.url !== location.href) location.assign(msg.url);
      return;
    }
    if (msg.type !== 'waylo_best' || !state) return;
    if (state.active && !state.done && msg.step === state.current && msg.best >= 0.3) remember(msg.step);
    // 다른 프레임이 "확신" 수준으로 찾았을 때만 양보한다. 서로 애매하면 양쪽 후보를 모두 보여준다.
    suppressed = msg.step === state.current && msg.best >= 0.75 && msg.best > myScore + 0.05;
    elsewhere = msg.step === state.current && msg.best >= 0.3 && msg.best > myScore;
    host.style.display = suppressed ? 'none' : '';
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[UI]) { I.setLang((changes[UI].newValue || {}).lang); schedule(0); }
    if (changes[LEARNED]) { learned = changes[LEARNED].newValue || {}; schedule(0); }
    if (!changes[KEY]) return;
    state = changes[KEY].newValue || null;
    suppressed = false;
    elsewhere = false;
    host.style.display = '';
    schedule(0);
  });

  chrome.storage.local.get([KEY, UI, LEARNED], (r) => {
    state = r[KEY] || null;
    I.setLang((r[UI] || {}).lang);
    learned = r[LEARNED] || {};
    if (state && state.active && !state.done) send({ type: 'waylo_nav' });   // 새 화면이 열렸음을 알린다
    schedule(0);
  });
})();
