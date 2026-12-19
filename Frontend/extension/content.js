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
      M.setFloor(meta.none);
      // 규칙이 "사실상 같은 이름"이라고 본 것(0.95 이상)은 그대로 믿고, 나머지는 규칙 점수와 학습 모델 점수를 반씩 섞는다
      M.setScorer((t, l) => { const x = M.lexical(t, l); return x >= 0.95 ? x : 0.5 * x + 0.5 * Model.score(t, l); });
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
    .box{position:fixed;border:4px solid #2739de;border-radius:16px;box-shadow:0 0 0 4px rgba(39,57,222,.16);box-sizing:border-box}
    .box.mid,.box.opener{border-style:dashed}
    .tip{position:fixed;display:flex;align-items:center;gap:9px;background:#2739de;color:#fff;font:700 15px/1.35 Pretendard,'Noto Sans KR','Malgun Gothic',system-ui,sans-serif;padding:8px 14px 8px 8px;border-radius:12px;max-width:300px;box-sizing:border-box;word-break:keep-all}
    .tip:not([data-n]){padding-left:14px}
    .tip[data-n]::before{content:attr(data-n);flex:none;background:#dafb6b;color:#111627;font-weight:800;font-size:14px;line-height:1;padding:6px 7px;border-radius:8px;font-variant-numeric:tabular-nums}
    .tip::after{content:'';position:absolute;left:calc(var(--cx,30px) - 8px);bottom:-7px;border:8px solid transparent;border-bottom:0;border-top-color:#2739de}
    .tip.below::after{bottom:auto;top:-7px;border:8px solid transparent;border-top:0;border-bottom-color:#2739de}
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
      // 말풍선은 표시한 곳 바로 위에 붙인다. 위에 자리가 없으면 아래로 내린다
      const h = tip.offsetHeight || 40;
      let above = r.top - h - 18 >= 4;
      if (above) {   // 위에 입력칸이 있으면(로그인 화면의 비밀번호 칸 등) 가리지 않게 아래로 내린다
        const under = document.elementFromPoint(Math.max(4, r.left + 30), r.top - 14 - h / 2);
        if (under && under.matches && under.matches('input,textarea,select')) above = false;
      }
      tip.classList.toggle('below', !above);
      // 꼬리는 늘 표시한 곳의 가운데를 가리킨다. 화면 끝이라 말풍선이 옆으로 밀려도 꼬리는 따라간다
      const w = tip.offsetWidth || 270, mid = r.left + r.width / 2;
      const left = Math.max(4, Math.min(r.width < 90 ? mid - 30 : r.left + 8, window.innerWidth - w - 4));
      tip.style.left = left + 'px';
      tip.style.setProperty('--cx', Math.max(16, Math.min(w - 16, mid - left)) + 'px');
      tip.style.top = (above ? r.top - h - 14 : Math.min(r.bottom + 14, window.innerHeight - h - 4)) + 'px';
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
      const full = it.field ? I.t('tipField', { n, label: it.label }) : it.entry ? I.t('tipEntry', { label: it.label }) : it.row ? I.t('tipRow', { n, title: it.title, label: it.label }) : it.opener
        ? I.t({ hover: 'tipOpenHover', click: 'tipOpenClick' }[openHow(it.el)] || 'tipOpen', { n, label: it.label })
        : tier === 'mid'
          ? I.t(it.ai ? 'tipCandAI' : 'tipCand', { n, r: it.rank + 1, label: it.label })
          : I.t(it.ai ? 'tipClickAI' : 'tipClick', { n, label: it.label });
      // 화면에는 번호 딱지와 짧은 말만 보인다. 어느 이름을 가리키는지 적은 전체 문장은 data-full에 남긴다
      const plain = !it.field && !it.entry && !it.row && !it.opener && tier !== 'mid';
      const isBtn = it.el.matches && it.el.matches('button,input,[role=button]');
      tip.dataset.full = full;
      if (/^\d+단계/.test(full)) tip.dataset.n = String(n).padStart(2, '0');
      tip.textContent = plain ? I.t(isBtn ? 'tipShortBtn' : 'tipShort') : full.replace(/^\d+단계[:.]?\s*/, '');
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
    if (!(el.innerText || '').trim()) t = String(t).replace(/\s*(?:버튼\s*)?(?:아이콘|이미지)\s*$/, '') || t;   // 그림 버튼의 설명글 끝에 붙는 말은 이름이 아니다
    return t.replace(/\s+/g, ' ').trim();
  }

  function isVisible(el, coveredOk) {   // coveredOk: 안내창 같은 것에 덮여 있는 것도 보이는 것으로 친다
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.opacity === '0') return false;
    // 화면 옆으로 밀어 둔 메뉴(햄버거 메뉴를 열어야 들어오는 것): 옆으로 스크롤할 수 없는 화면에서 화면 밖에 있으면 볼 수 없다
    if ((r.left >= window.innerWidth - 1 || r.right <= 1) && document.documentElement.scrollWidth <= window.innerWidth + 1) return false;
    // 자리는 차지하지만 보이지 않는 경우: 마우스를 올려야 나타나는 메뉴는 감싼 요소를 투명하게 하거나(opacity:0) 높이를 0으로 잘라 둔다
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    for (let n = el.parentElement, d = 0; n && n !== document.body && d < 14; n = n.parentElement, d++) {
      const ps = getComputedStyle(n);
      if (ps.overflowY === 'visible' && ps.overflowX === 'visible') continue;
      const pr = n.getBoundingClientRect();
      const scrolls = (ps.overflowY === 'auto' || ps.overflowY === 'scroll') && n.scrollHeight > n.clientHeight + 1 || (ps.overflowX === 'auto' || ps.overflowX === 'scroll') && n.scrollWidth > n.clientWidth + 1;
      if (scrolls) continue;   // 스크롤하면 보이는 것은 숨은 것이 아니다
      if (r.bottom <= pr.top + 1 || r.top >= pr.bottom - 1 || r.right <= pr.left + 1 || r.left >= pr.right - 1) return false;   // 잘려서 안 보임
    }
    if (coveredOk) return true;
    // 화면 안에 있는데 그 자리에 다른 것이 그려져 있으면(다른 요소에 덮였거나 잘림) 사용자는 볼 수도 누를 수도 없다
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx >= 0 && cy >= 0 && cx < window.innerWidth && cy < window.innerHeight) {
      const at = document.elementFromPoint(cx, cy);
      if (at && at !== host && !el.contains(at) && !at.contains(el)) {
        const lb = at.closest && at.closest('label');
        if (!(lb && (lb === el || lb.contains(el)))) return false;
      }
    }
    return true;
  }

  // 상위 메뉴 이름들(바깥 → 안). 조상 li·메뉴 묶음마다 그 묶음의 제목 구실을 하는 첫 링크·버튼·제목의 글자를 읽는다.
  // model/exp/collect_sites.js 와 같은 방식이다(모델을 재는 데 쓴 것과 같아야 한다). 요소마다 한 번만 계산해 둔다.
  const parentMemo = new WeakMap();
  const headText = (e) => String(e.textContent || e.getAttribute('aria-label') || e.title || '').replace(/\s+/g, ' ').trim().slice(0, 50);
  function parentsOf(el, label) {
    const hit = parentMemo.get(el);
    if (hit && hit.label === label) return hit.parents;
    const parents = [];
    for (let a = el.parentElement, hops = 0; a && a !== document.body && hops < 14; a = a.parentElement, hops++) {
      if (!/^(LI|DL|SECTION|NAV|DIV|ARTICLE|UL)$/.test(a.tagName)) continue;
      let head = null;
      const kids = a.children;
      if (kids.length > 60) continue;
      if (a.tagName === 'LI' || a.tagName === 'DL') { for (const c of kids) if (c !== el && !c.contains(el) && /^(A|BUTTON|SPAN|STRONG|DT|P|H[1-6])$/.test(c.tagName)) { head = c; break; } }
      else { for (const c of kids) if (/^H[1-6]$/.test(c.tagName) || (c.tagName === 'STRONG' && !c.contains(el))) { head = c; break; } }
      const t = head ? headText(head) : '';
      if (t && t !== label && t.length <= 30 && parents[parents.length - 1] !== t && !t.includes(label + ' ')) parents.push(t);
      if (parents.length >= 3) break;
    }
    parents.reverse();
    parentMemo.set(el, { label, parents });
    return parents;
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
      if (label.length >= 1 && label.length <= 40) out.push({ el, label, parents: parentsOf(el, label) });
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
    const op = n && n !== document.body && n !== document.documentElement ? n : null;
    // 보이는 조상이 머리말처럼 여러 버튼을 품은 큰 덩어리이거나 아예 없으면(화면 밖으로 밀어 둔 메뉴), 그 메뉴를 여는 버튼(햄버거)을 찾아 가리킨다
    if (op && (op.matches(SEL) || [...op.querySelectorAll(SEL)].filter(isVisible).length < 2)) return op;
    return menuToggle(el) || op;
  }
  // 지금 펼쳐져 있거나 선택된 메뉴·탭인가 (자기 자신이나 감싼 li 의 표시로 판단)
  function isOpenNow(el) {
    const mark = (n) => !!n && !!n.getAttribute && (n.getAttribute('aria-expanded') === 'true' || n.getAttribute('aria-selected') === 'true' || !!n.getAttribute('aria-current') || /(^|\s)(on|active|current|selected|open|opened)(\s|$)/.test(typeof n.className === 'string' ? n.className : ''));
    return mark(el) || (!!el.parentElement && el.parentElement.tagName === 'LI' && mark(el.parentElement));
  }
  function menuToggle(el) {
    const all = [...document.querySelectorAll(SEL + ',[aria-controls]')].filter(isVisible);
    const ctl = all.find((b) => { const id = b.getAttribute('aria-controls'); const box = id && document.getElementById(id.split(/\s+/)[0]); return !!box && box.contains(el); });
    if (ctl) return ctl;
    const name = /^(전체\s*)?메뉴(\s*(열기|보기|펼치기|접힘|닫힘))?$|^(all\s*)?menu(\s*open)?$|^전체\s*메뉴|^사이트맵$/i;
    const cls = /(^|[\s_-])(ham(burger)?|all[_-]?menu|btn[_-]?(all)?[_-]?menu|menu[_-]?(open|btn|toggle|all)|gnb[_-]?(open|btn)|nav[_-]?(open|toggle|btn))([\s_-]|$)/i;
    const byName = all.filter((b) => name.test(labelOf(b)));
    const byClass = all.filter((b) => cls.test((typeof b.className === 'string' ? b.className : '') + ' ' + (b.id || '')));
    const c = byName.concat(byClass);
    return c.find((b) => b.closest('header,[role=banner],#header,.header')) || c[0] || null;
  }

  // ---------- 로그인이 끝날 때까지 기다리기 ----------
  // 로그인 단계를 지났는데 아직 로그인 전이면, 로그인이 끝날 때까지 아무것도 가리키지 않는다(단계 건너뛰기·AI 질문·길 벗어남도 멈춘다).
  // 로그인 전이라는 뚜렷한 표시(비밀번호 칸, 눈에 보이는 '로그인', 로그인 주소)가 있을 때만 기다린다. 비밀번호 칸은 있는지만 보고 값은 읽지 않는다.
  const OUTRE = /^(?:.{0,8}\s)?(?:로그아웃|log\s*out|sign\s*out)(?:\s*버튼)?$/i;
  const NEEDRE = /^(?:통합\s*)?(?:로그인|로그온|log\s*in|sign\s*in)(?:\s*하러\s*가기|하기)?(?:\s*[/·|]\s*회원\s*가입)?$/i;
  let waiting = false;                                  // 지금 로그인을 기다리는 중인가
  let remote = { step: -1, need: false, out: false };   // 다른 프레임·로그인 창까지 모아 본 결과 (background가 알려 준다)
  let mine = { need: false, out: false };
  const isLoginStep = (s) => !!s && (s.kind === 'click' ? /^(?:.{0,12}\s)?(?:로그인|로그온|log\s*in|sign\s*in)(?:하기|\s*버튼)?$/i.test(String(s.target || '').trim()) : /로그인(?:\s*하기|한다|합니다|하세요)?[.\s]*$/.test(String(s.text || '')));
  const hasPassword = () => [...document.querySelectorAll('input[type=password]')].some((p) => isVisible(p, true));
  const loginUrl = () => /(?:log[-_]?in|sign[-_]?in|log[-_]?on)(?!\w*(?:ok|success|complete))/i.test(location.pathname);
  // 화면의 '로그아웃'들. 숨은 안내창(자동 로그아웃 알림 등)에 든 것은 로그인 전에도 늘 들어 있어서 세지 않는다
  const logouts = (cands) => cands.filter((c) => OUTRE.test(c.label.trim()) && (!c.el.closest('dialog,[role=dialog],[role=alertdialog],[class*=modal],[class*=popup],[id*=session],[id*=popup]') || isVisible(c.el, true)));
  function loginCheck(step, cands) {
    const passed = state.steps.slice(0, state.current).some(isLoginStep);
    if (state.loginOk || isLoginStep(step)) return { need: false, out: false };
    const pw = hasPassword();
    const outs = logouts(cands);
    // 작은 프레임(광고·배너) 안의 '로그인' 링크는 이 사이트의 것이 아닐 수 있다
    const wide = window.top === window || (window.innerWidth >= 600 && window.innerHeight >= 400);
    const link = wide && cands.some((c) => NEEDRE.test(c.label.trim()) && isVisible(c.el, true));
    const out = outs.some((c) => isVisible(c.el, true)) || (outs.length > 0 && !link && !pw);
    // 좁은 화면에서는 '로그인'이 접힌 메뉴 안에 숨는다: '로그아웃'이 어디에도 없으면 숨은 '로그인'도 로그인 전이라는 표시로 본다
    const folded = wide && !outs.length && cands.some((c) => NEEDRE.test(c.label.trim()));
    // 안내문에 로그인 단계가 없었어도, 사이트가 로그인 화면으로 보냈으면 기다린다
    return { need: !out && (passed ? pw || link || folded || (wide && loginUrl()) : pw && loginUrl()), out };
  }

  // ---------- 모를 때 Claude에게 묻기 ----------
  // 자체 모델이 확신하지 못할 때(후보 여러 개이거나 못 찾음)만 Waylo 서버(/v1/pick)에 묻는다.
  // 보내는 것은 단계 문구와 화면의 버튼·메뉴 이름(상위 메뉴 포함)뿐이다. 입력값·본문은 보내지 않고, 이름·번호가 든 항목은 뺀다.
  // 답은 화면(주소)과 단계마다 한 번만 받고 기억한다. 답이 늦거나 없으면 지금까지 하던 대로 간다.
  const aiMemo = new Map();   // 주소|단계 -> { state: 'wait'|'hit'|'none', n: 물었을 때 후보 수, tries, label, parents, sure }
  let aiTimer = null;
  // 개발용 주소(localhost)에서는 묻지 않는다(자동 시험이 서버 답에 따라 달라지지 않도록). 시험에서 켜려면 저장소에 waylo_ai_force 를 둔다.
  let aiForce = false;
  try { chrome.storage.local.get('waylo_ai_force', (r) => { aiForce = !!(r && r.waylo_ai_force); }); } catch (e) { /* ignore */ }
  const aiKeyOf = (step) => location.hostname + location.pathname + location.search + '|' + state.current + '|' + M.norm(step.target);
  // 사람 이름, 메일 주소, 전화·주민·학번 같은 번호가 든 항목은 서버로 보내지 않는다.
  const PRIVATE_RE = /@|\d{5,}|\d{2,4}\s*[-.]\s*\d{3,4}\s*[-.]\s*\d{4}|[가-힣][*○Ｏ]{1,3}[가-힣]?(?![가-힣])/;
  const NAME_RE = /([가-힣]{2,4})\s*님/g;
  const NOT_NAME = /^(?:고객|회원|손님|사용자|이용자|가입자|신청자|민원인|선생|교수|학부모|부모|보호자|담당자|관리자|여러분|귀하|어르신|환자|수험자|응시자|납세자|국민|주민|구독자|방문자|당신)$/;
  // 화면 어딘가에 "홍길동님"처럼 적힌 이름을 모아 둔다. 같은 이름이 "님" 없이 버튼에 나와도 걸러 낸다.
  function pageNames() {
    const names = new Set();
    const text = String((document.body && document.body.innerText) || '').slice(0, 60000);
    for (const m of text.matchAll(NAME_RE)) if (!NOT_NAME.test(m[1])) names.add(m[1]);
    return [...names].slice(0, 20);
  }
  function privateTest(names) {
    return (s) => {
      s = String(s || '');
      if (PRIVATE_RE.test(s)) return true;
      for (const m of s.matchAll(NAME_RE)) if (!NOT_NAME.test(m[1])) return true;
      return names.some((n) => s.includes(n));
    };
  }
  function aiList(step, cands) {
    const seen = new Set(), out = [];
    const PRIVATE = { test: privateTest(pageNames()) };
    const add = (c) => {
      const label = c.label.trim();
      if (label.length < 2 || /^[\d\s.,:/-]+$/.test(label) || PRIVATE.test(label)) return;
      const parents = (c.parents || []).filter((x) => !PRIVATE.test(x)).slice(-3);
      const k = M.norm(label) + '|' + parents.join('>');
      if (seen.has(k) || out.length >= 200) return;
      seen.add(k); out.push({ label: label.slice(0, 60), parents: parents.map((x) => x.slice(0, 40)) });
    };
    M.rank(step.target, cands).forEach(add);   // 자체 모델이 높게 본 것을 앞에
    cands.forEach(add);
    return out;
  }
  // 기억해 둔 답에 해당하는 화면의 항목 (없으면 null)
  function aiHint(step, cands) {
    const m = aiMemo.get(aiKeyOf(step));
    if (!m || !(m.state === 'hit' || m.alt)) return null;
    const same = cands.filter((c) => M.norm(c.label) === M.norm(m.label));
    if (!same.length) return null;
    const c = same.find((x) => (x.parents || []).slice(-3).join('>') === m.parents.join('>')) || same.find((x) => isVisible(x.el)) || same[0];
    return { c, sure: m.sure };
  }
  function askAI(step, cands) {
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !aiForce) return;
    const key = aiKeyOf(step), m = aiMemo.get(key);
    // 한 화면·한 단계에 한 번. 메뉴가 펼쳐져 후보가 크게 늘었으면 한 번 더 묻는다.
    if (m && (m.state === 'wait' || m.tries >= 2 || cands.length <= m.n * 1.3)) return;
    const at = state.current;
    clearTimeout(aiTimer);
    aiTimer = setTimeout(() => {   // 화면이 가라앉은 뒤에 묻는다
      if (!state || !state.active || state.done || waiting || state.current !== at) return;
      const now = collect(), list = aiList(step, now);
      if (list.length < 2) return;
      const entry = { state: 'wait', n: now.length, tries: (m ? m.tries : 0) + 1 };
      aiMemo.set(key, entry);
      const prev = state.steps.slice(0, at).filter((x) => x.kind === 'click' && x.target).map((x) => x.target).slice(-4);
      const goal = (state.info && state.info.title) || (state.found && state.found.q) || '';
      const text = step.text && M.norm(step.text) !== M.norm(step.target) ? step.target + ' (' + String(step.text).slice(0, 140) + ')' : step.target;
      const done = (res) => {
        if (res && typeof res.index === 'number' && res.index >= 0 && list[res.index]) Object.assign(entry, { state: 'hit', label: list[res.index].label, parents: list[res.index].parents, sure: !!res.sure, note: typeof res.note === 'string' ? res.note.replace(/\s+/g, ' ').trim().slice(0, 200) : '' });
        else {   // 못 찾음: 왜 없는지의 설명(note)과, 있으면 대신 쓸 만한 항목(alt)을 받아 둔다
          entry.state = 'none';
          if (res && typeof res.note === 'string') entry.note = res.note.replace(/\s+/g, ' ').trim().slice(0, 200);
          if (res && typeof res.alt === 'number' && res.alt >= 0 && list[res.alt]) Object.assign(entry, { alt: true, label: list[res.alt].label, parents: list[res.alt].parents, sure: false });
        }
        log('ai_pick', { step: at, target: step.target, got: entry.state === 'hit' ? entry.label : null, sure: !!entry.sure, sent: list.length });
        schedule(0);
      };
      try { chrome.runtime.sendMessage({ type: 'waylo_pick', body: { step: text, goal: String(goal).slice(0, 200), prev, host: location.hostname, cands: list } }, (res) => { void chrome.runtime.lastError; done(res); }); } catch (e) { entry.state = 'none'; }
    }, 700);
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
    const i = state.steps.indexOf(step);
    const prev = i > 0 && state.steps[i - 1].kind === 'click' ? state.steps[i - 1].target : null;
    return pick(step.target, no.length ? cands.filter((c) => !no.includes(M.norm(c.label))) : cands, prev);
  }

  // 같은 이름의 메뉴가 여러 묶음에 있을 때(묶음마다 "현재 모집중인 프로그램"이 있는 옆 메뉴 등) 쓰는 거리:
  // 이 요소에서 몇 칸 위로 올라가야 앞 단계의 메뉴 이름이 같은 묶음 안에 들어오는가. 작을수록 그 메뉴의 하위 항목이다.
  function hopsTo(el, prevNorm) {
    let n = el.parentElement;
    for (let d = 1; n && n !== document.body && d <= 6; d++, n = n.parentElement) {
      const inside = n.querySelectorAll(SEL);
      if (inside.length > 80) break;
      for (const x of inside) if (x !== el && M.norm(labelOf(x)) === prevNorm) return d;
    }
    return 99;
  }

  // 방금 누른 바로 그 메뉴인가. 트리 메뉴는 펼칠 때 요소를 새로 만들기도 해서, 이름과 깊이가 같으면 같은 것으로 본다.
  function isLastHit(c) {
    if (c.el === lastHit.el) return true;
    if (!lastHit.level || M.norm(c.label) !== M.norm(lastHit.label)) return false;
    return c.el.getAttribute('aria-level') === lastHit.level;
  }

  function pick(target, cands, prevTarget) {
    const seen = M.rank(target, cands).map((c) => ({ ...c, visible: isVisible(c.el) }));
    // 지금 화면에 보이는 것 중에 충분히 맞는 것이 있으면, 접힌 메뉴 안의 것보다 그쪽을 먼저 본다 (사용자가 바로 누를 수 있다)
    const hidden = seen.some((c) => c.visible && c.score >= 0.75) ? 0.9 : 0.98;
    // 같은 화면 안에서 아래로 내려가기만 하는 링크(href="#id")는 실제로 들어가는 버튼보다 뒤로 둔다
    const jump = (el) => { const link = el.closest ? el.closest('a') : null; const h = link ? link.getAttribute('href') || '' : ''; return h.length > 1 && h[0] === '#' && !!document.getElementById(h.slice(1)); };   // 링크 안에 든 버튼(<a href="#x"><button>)도 같다
    const ranked = seen.map((c) => ({ ...c, score: c.score * (c.visible ? 1 : hidden) * (jump(c.el) ? 0.9 : 1) })).sort((a, b) => b.score - a.score);
    // 점수가 같은 같은 이름이 여럿이면, 앞 단계에서 지난 메뉴에 가까운 것을 앞에 둔다
    if (prevTarget && ranked.length > 1) {
      const top = ranked[0], pn = M.norm(prevTarget);
      const tie = ranked.filter((c) => top.score - c.score < 0.005 && c.visible === top.visible && M.sameCore(c.label, top.label));
      if (tie.length > 1) {
        const near = tie.map((c) => [hopsTo(c.el, pn), c]).sort((a, b) => a[0] - b[0]);
        if (near[0][0] < near[1][0]) { ranked.splice(ranked.indexOf(near[0][1]), 1); ranked.unshift(near[0][1]); }
      }
    }
    return M.decide(ranked);
  }

  // ---------- 목록 화면: 줄마다 같은 이름의 버튼("발급하기")이 달린 화면 ----------
  // 버튼 이름만으로는 어느 줄인지 알 수 없으므로, 하려는 일(질문·안내문 제목)과 줄 제목을 맞춰 그 줄의 버튼을 고른다.
  const ACT = /발급|신청|접수|예약|조회|출력|등록|납부|열람|apply|issue|print/i;
  // 사이트 이름은 어느 줄에나 들어갈 수 있어 줄을 구별하는 데 쓰지 않는다
  function siteWords() {
    const src = [];
    document.querySelectorAll('meta[property="og:site_name"],meta[name="application-name"]').forEach((m) => src.push(m.content || ''));
    [...document.querySelectorAll('header h1, h1 a, [class*=logo]')].slice(0, 6).forEach((n) => { const im = n.tagName === 'IMG' ? n : n.querySelector('img[alt]'); src.push((n.innerText || '').slice(0, 30), im ? im.alt || '' : ''); });
    const out = new Set();
    src.join(' ').split(/[^\p{L}\p{N}]+/u).forEach((w) => { if (w.length < 2) return; out.add(w); const st = w.replace(/(공단|공사|재단|진흥원|관리원|위원회|센터)$/, ''); if (st.length >= 2) out.add(st); });
    return [...out].sort((a, b) => b.length - a.length);
  }
  const grams = (t) => { const out = new Set(); String(t).split(/\s+/).forEach((w) => { const n = M.norm(w); for (let i = 0; i + 2 <= n.length; i++) out.add(n.slice(i, i + 2)); }); return out; };
  function rowOf(el, same) {
    let row = null;
    for (let n = el.parentElement, d = 0; n && n !== document.body && d < 7; n = n.parentElement, d++) { if (same.some((o) => o !== el && n.contains(o))) break; row = n; }
    return row;
  }
  function rowTitle(row, labels) {
    const h = row.querySelector('h1,h2,h3,h4,h5,h6,strong,b,dt,th,[class*=tit],[class*=name],[class*=subject]');
    let t = h ? h.innerText || h.textContent || '' : '';
    if (!t.trim()) t = (row.innerText || '').split('\n').map((x) => x.trim()).find((x) => x && !labels.has(M.norm(x))) || '';
    return t.replace(/\s+/g, ' ').trim().slice(0, 60);
  }
  function rowPick(cands, only) {
    let goal = [(state.found && state.found.q) || '', (state.info && state.info.title) || ''].join(' ');
    for (const w of siteWords()) goal = goal.split(w).join(' ');
    const g = grams(goal);
    if (g.size < 2) return null;
    const by = new Map();
    cands.forEach((c) => { const k = M.norm(c.label); if (!by.has(k)) by.set(k, []); by.get(k).push(c); });
    const groups = [...by.entries()].filter(([k, v]) => v.length >= 3 && v.length <= 200 && (!only || k === only))
      .map(([k, v]) => [k, v.filter((c) => isVisible(c.el))]).filter(([, v]) => v.length >= 3);
    if (!groups.length) return null;
    // 한 줄에 버튼이 여럿이면(상세보기·발급하기·미리보기) 하려는 일의 말이 든 버튼을 고른다
    const rate = ([k, v]) => ([...grams(v[0].label)].some((b) => g.has(b)) ? 2 : 0) + (ACT.test(v[0].label) ? 1 : 0);
    groups.sort((a, b) => rate(b) - rate(a));
    if (!only && rate(groups[0]) === 0) return null;
    const list = groups[0][1], els = list.map((c) => c.el), labels = new Set(by.keys());
    const rows = list.map((c) => { const row = rowOf(c.el, els); const title = row ? rowTitle(row, labels) : ''; return title ? { c, title, g: grams(title) } : null; }).filter(Boolean);
    if (rows.length < 3) return null;
    // 여러 줄·여러 메뉴에 두루 나오는 말(증명, 발급)은 가볍게, 한 줄에만 나오는 말은 무겁게 센다
    const df = new Map(), docs = rows.map((r) => r.g).concat([...by.keys()].slice(0, 600).map((k) => grams(k)));
    docs.forEach((d) => d.forEach((b) => df.set(b, (df.get(b) || 0) + 1)));
    const scored = rows.map((r) => { let sc = 0, n = 0; g.forEach((b) => { if (r.g.has(b)) { n++; sc += Math.log(1 + docs.length / df.get(b)); } }); return { ...r, sc, n }; }).sort((a, b) => b.sc - a.sc);
    const top = scored[0];
    if (top.n < 2) return null;
    // 뚜렷하게 앞서는 줄이 하나면 그 줄, 비슷한 줄이 두세 개면 모두 보여 주고, 더 많으면 고르지 않는다
    const near = scored.filter((r) => r.n >= 2 && r.sc * 1.3 > top.sc);
    if (near.length > 3) return null;
    return { list: near.map((r) => ({ c: r.c, title: r.title })), score: Math.min(0.95, 0.65 + 0.1 * top.n) };
  }

  // 신청서의 칸: 칸 이름(th·label·dt)이 목표와 같고, 같은 줄에 고르거나 쓰는 칸이 보이면 그 칸을 돌려준다
  function fieldOf(target) {
    const tn = M.norm(target);
    if (tn.length < 2) return null;
    const CTL = 'select,textarea,input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=image])';
    for (const lab of document.querySelectorAll('th,label,dt')) {
      const ln = M.norm(lab.innerText || '');
      if (ln !== tn && !(ln.length >= 3 && ln.length <= 20 && tn.includes(ln) && tn.length <= ln.length + 4)) continue;   // "확인서종류 선택"처럼 칸 이름에 말이 조금 붙은 것까지
      let ctl = lab.tagName === 'LABEL' && lab.control ? lab.control : null;
      if (!ctl) { const row = lab.tagName === 'DT' ? lab.nextElementSibling : lab.closest('tr') || lab.parentElement; ctl = row ? [...row.querySelectorAll(CTL)].find(isVisible) : null; }
      if (ctl && isVisible(ctl)) return ctl;
    }
    return null;
  }

  // "직접 진행" 단계인데 아직 신청서 화면이 아닐 때: 방금 지난 '신청' 같은 들어가기 단계의 버튼이 이 화면에도 있으면 그것을 알려 준다.
  // 실제 사이트는 "신청하러 가기"를 두세 번 눌러야 신청서가 나오는 경우가 있다 (사업 소개 -> 사업정보 -> 신청서).
  // 입력칸이 여럿 보이면 이미 신청서 화면이므로 아무것도 가리키지 않는다 (맨 아래 제출 버튼을 가리키면 안 된다).
  function entryHint() {
    if (modelState !== 'ready') return [];
    let k = state.current - 1;
    while (k >= 0 && state.steps[k].kind === 'click' && M.norm(state.steps[k].target) === M.norm('로그인')) k--;
    const prev = state.steps[k];
    if (!prev || prev.kind !== 'click') return [];
    // 찾아볼 이름: 방금 지난 들어가기 단계의 이름. 메뉴 경로만 지나온 첫 "직접 진행" 단계라면 흔한 들어가기 버튼도 본다.
    // (안내문은 "프로그램 선택 -> 기본사항 작성"이라고만 적지만, 실제로는 그 사이에 "자세히 보기"와 "신청"을 눌러야 하는 경우)
    const names = /신청|접수|지원|작성|등록/.test(prev.target) && !/완료|제출|최종/.test(prev.target) ? [prev.target] : [];
    if (state.steps.slice(0, state.current).every((s) => s.kind === 'click')) names.push('신청', '지원하기', '접수하기', '자세히 보기');
    if (!names.length) return [];
    const inputs = [...document.querySelectorAll('input:not([type=hidden]):not([type=search]):not([type=button]):not([type=submit]),textarea,select')].filter(isVisible);   // 선택 상자(select)만 있는 신청서도 신청서다
    if (inputs.length >= 3) return [];
    // 지금 열려 있는 탭·메뉴(자기 자신이나 감싼 li 에 on/active 표시)는 들어가기 버튼이 아니다
    const mark = (n) => !!n && !!n.getAttribute && (!!n.getAttribute('aria-current') || n.getAttribute('aria-selected') === 'true' || /(^|\s)(on|active|current|selected)(\s|$)/.test(typeof n.className === 'string' ? n.className : ''));
    const here = (el) => mark(el) || (el.parentElement && el.parentElement.tagName === 'LI' && mark(el.parentElement));
    // 옆 메뉴·머리말·꼬리말은 들어가기 버튼이 아니다 (본문에 있는 것만)
    const chrome_ = (el) => !!el.closest('nav,header,footer,aside,[role=navigation],#gnb,#lnb,#snb,.gnb,.lnb,.snb');
    const cands = collect().filter((c) => !here(c.el) && !chrome_(c.el));
    for (const name of [...new Set(names)]) {
      const d = pick(name, cands);
      const top = d.tier === 'high' ? d.picks[0] : null;
      if (!top || !top.visible || top.score < 0.9) continue;
      // "자세히 보기"는 화면에 하나뿐일 때만 (목록에 항목이 여럿이면 어느 것인지 알 수 없다)
      if (name === '자세히 보기' && cands.filter((c) => isVisible(c.el) && M.sameCore(c.label, top.label)).length !== 1) continue;
      return [{ el: top.el, target: top.el, label: top.label, score: top.score, opener: false, passive: true, entry: true, rank: 0 }];
    }
    return [];
  }

  let entryScrolled = '';
  // ---------- 판단 ----------
  function evaluate() {
    timer = null;
    if (!state || !state.active || state.done) { waiting = false; tier = 'none'; myScore = 0; setShown([]); return; }
    if (modelState === 'idle') loadModel();
    if (modelState === 'loading') return;
    const step = state.steps[state.current];
    let cands = collect();
    mine = step ? loginCheck(step, cands) : { need: false, out: false };
    const far = remote.step === state.current ? remote : { need: false, out: false };
    waiting = !!step && !state.loginOk && !isLoginStep(step) && !mine.out && ((mine.need && !far.out) || far.need);
    if (waiting) { tier = 'login'; myScore = 0; arrived = false; setShown([]); report([], null); return; }
    if (!step || step.kind !== 'click' || !step.target) {
      tier = 'manual'; myScore = 0;
      const hint = step ? entryHint() : [];
      arrived = !!step && arrivedNow(cands);
      setShown(hint);
      // 들어가기 버튼이 화면 아래에 있으면 한 번만 보이는 곳으로 옮긴다 (화면마다 한 번)
      const mark = state.current + '|' + location.pathname + location.search + '|' + (hint[0] ? hint[0].label : '');
      if (hint[0] && entryScrolled !== mark) {
        entryScrolled = mark;
        const r = hint[0].el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > window.innerHeight) hint[0].el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      report([], null); return;
    }
    // 이미 로그인한 상태면 '로그인' 단계는 건너뛴다. ('로그인 연장' 같은 엉뚱한 버튼을 가리키지 않도록)
    // 로그인했다는 표시: '로그아웃'이 화면이나 접힌 메뉴 어딘가에 있고, 눈에 보이는 '로그인'은 없다.
    // (로그인한 뒤에도 접힌 전체메뉴나 숨은 안내창에 '로그인', '로그인하러 가기'를 남겨 두는 사이트가 있어, 숨은 것은 세지 않는다)
    const INRE = /^(?:통합\s*)?로그인(?:\s*하러\s*가기|하기)?$/;
    if (M.norm(step.target) === M.norm('로그인') && window.top === window && logouts(cands).length && !cands.some((c) => INRE.test(c.label.trim()) && isVisible(c.el))) {   // 접힌 전체메뉴 안에 숨어 있는 '로그인'은 세지 않는다
      log('auto_skip', { step: state.current, target: step.target });
      setCurrent(state.current + 1);
      return;
    }
    const prev = lastHit && lastHit.step === state.current - 1 ? lastHit : null;
    // 안내문에 같은 이름이 연달아 나오면("장학관리 > 장학관리") 방금 누른 것은 빼고 그 아래 것을 찾는다.
    if (prev && M.norm(prev.target) === M.norm(step.target)) cands = cands.filter((c) => !isLastHit(c));
    let d = pickStep(step, cands);
    // 자체 모델이 확신하지 못했고 Claude에게 받아 둔 답이 있으면: 둘이 같으면 그것 하나를, 다르면 둘 다 후보로 보여 준다(한쪽으로 덮지 않는다).
    const hint = d.tier !== 'high' ? aiHint(step, cands) : null;
    if (hint) {
      const top = d.picks[0];
      const c = { ...hint.c, visible: isVisible(hint.c.el), score: top ? Math.max(top.score, 0.8) : 0.8, ai: true };
      if (!top) d = { tier: hint.sure ? 'high' : 'mid', picks: [c] };
      else if (top.el === c.el || M.norm(top.label) === M.norm(c.label)) d = { tier: 'high', picks: [c] };
      else d = { tier: 'mid', picks: [c, top] };
    }
    // 단계의 목표가 메뉴가 아니라 신청서의 칸 이름("확인서종류")이면: 비슷한 이름의 접힌 메뉴를 찾아다니지 않고 그 칸을 알려 준다.
    // 그 칸에서 값을 고르거나 쓰면 다음 단계로 넘어간다.
    if (!(d.picks.length && d.picks[0].visible && d.picks[0].score >= 0.95)) {
      const fld = fieldOf(step.target);
      if (fld) {
        tier = 'high'; myScore = 0.9; arrived = false;
        setShown([{ el: fld, target: fld, label: step.target, score: 0.9, opener: false, passive: true, field: true, rank: 0 }]);
        if (scrolledStep !== state.current) { scrolledStep = state.current; const r = fld.getBoundingClientRect(); if (r.bottom < 0 || r.top > window.innerHeight) fld.scrollIntoView({ block: 'center' }); }
        report([{ label: step.target, score: 0.9, opener: false }], null, null);
        return;
      }
    }
    // 목표가 안 보이는데 방금 누른 메뉴와 이름이 같은 하위 메뉴가 생겼으면, 그걸 열어 보라고 안내한다.
    let via = null;
    // (후보가 전부 방금 누른 것과 같은 이름일 때도 마찬가지다. 그건 목표가 아니라 지나가는 길이다.)
    const onlyPrevName = prev && d.tier === 'mid' && d.picks.every((p) => M.norm(p.label) === M.norm(prev.label));
    if (prev && (d.tier === 'none' || onlyPrevName)) {
      via = cands.find((c) => M.norm(c.label) === M.norm(prev.label) && !isLastHit(c) && isVisible(c.el)) || null;
    }
    // 이 단계의 메뉴가 이미 열려 있고(선택 표시) 다음 단계의 목표가 바로 보이면, 다시 누르게 하지 않고 넘어간다.
    // (이미 펼쳐진 메뉴를 한 번 더 누르면 도로 접히는 사이트가 있다.)
    const nxt = state.steps[state.current + 1];
    if (d.tier === 'high' && d.picks[0].visible && nxt && nxt.kind === 'click' && nxt.target && M.norm(nxt.target) !== M.norm(step.target) && isOpenNow(d.picks[0].el)) {
      const dn = pick(nxt.target, cands.filter((c) => c.el !== d.picks[0].el), step.target);
      if (dn.tier === 'high' && dn.picks[0].visible && dn.picks[0].score >= 0.9) {
        log('auto_skip', { step: state.current, target: step.target, why: 'open' });
        lastHit = { step: state.current, target: step.target, label: d.picks[0].label, el: d.picks[0].el, level: d.picks[0].el.getAttribute('aria-level') };
        setCurrent(state.current + 1);
        return;
      }
    }
    // 고른 버튼과 같은 이름이 줄마다 있으면(목록의 "발급하기"), 하려는 일과 맞는 줄의 것으로 바꾼다
    if (!via && d.picks.length && cands.filter((c) => M.norm(c.label) === M.norm(d.picks[0].label)).length >= 3) {
      const r = rowPick(cands, M.norm(d.picks[0].label));
      if (r && r.list.length === 1) d = { tier: 'high', picks: [{ ...r.list[0].c, visible: true, score: Math.max(r.score, d.picks[0].score), rowTitle: r.list[0].title }] };
    }
    // 맞는 것이 접힌 메뉴 안에만 있고(이름이 꼭 같지도 않고), 지금 화면의 목록에 하려는 일과 맞는 줄이 보이면:
    // 메뉴를 열라고 하지 않고 그 줄의 버튼을 알려 준다 (안내문 단계가 화면과 어긋난 경우)
    let rowPre = null;
    if (!via && d.picks.length && !d.picks[0].visible && d.picks[0].score < 0.95) {
      rowPre = rowPick(cands);
      if (rowPre) d = { tier: 'none', picks: [] };
    }
    tier = d.tier;
    myScore = d.picks.length ? d.picks[0].score : 0;
    arrived = tier !== 'high' && arrivedNow(cands);

    // 현재 단계 목표가 없는데 뒤 단계 목표가 뚜렷이 보이면 알린다 (단계 보정은 background가 프레임 전체를 보고 결정).
    let ahead = null;
    if (tier === 'none') {
      // 안내문 분석이 화면에 없는 단계를 끼워 넣었을 수 있다: 사용자가 '다음'을 누르지 않아도 되도록 네 단계 뒤까지 본다 (가까운 것부터)
      for (let j = state.current + 1; j < Math.min(state.steps.length, state.current + 5); j++) {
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

    // 이 단계의 목표도, 뒤 단계의 목표도 화면에 없는데 목록 화면이면: 하려는 일과 맞는 줄의 버튼을 알려 준다.
    // (안내문에 "어느 증명서의 발급하기"라는 단계가 빠져 있을 때. 눌러도 단계는 그대로 두고 다음 화면에서 다시 찾는다.)
    if (rowPre) ahead = null;
    const rowItem = rowPre || (tier === 'none' && ahead == null && resume == null && !via ? rowPick(cands) : null);

    let items = d.picks.map((p, i) => {
      if (p.visible) return { el: p.el, target: p.el, label: p.label, score: p.score, opener: false, rank: i, row: !!p.rowTitle, title: p.rowTitle, ai: !!p.ai };
      const op = openerOf(p.el);
      return op ? { el: op, target: p.el, label: p.label, score: p.score, opener: true, rank: i, ai: !!p.ai } : null;
    }).filter(Boolean);
    if (d.picks.length && !items.length) tier = 'hidden';
    if (!via && onlyPrevName) { d = { tier: 'none', picks: [] }; tier = 'none'; myScore = 0; items = []; }   // 방금 누른 것만 남았으면 권하지 않는다
    if (via) {   // passive: 눌러도 단계는 그대로이고, 펼쳐진 뒤에 진짜 목표를 다시 찾는다
      tier = 'high'; myScore = 0.8; ahead = null;
      items = [{ el: via.el, target: via.el, label: step.target, score: 0.8, opener: true, passive: true, rank: 0 }];
      d = { tier, picks: [{ label: step.target, score: 0.8 }] };
    }

    if (rowItem && !items.length) {
      tier = 'high'; myScore = rowItem.score;
      items = rowItem.list.map((r, i) => ({ el: r.c.el, target: r.c.el, label: r.c.label, title: r.title, score: rowItem.score, opener: false, passive: true, row: true, rank: i }));
      d = { tier, picks: [{ label: rowItem.list.map((r) => r.title).join(' / ') + ' › ' + rowItem.list[0].c.label, score: rowItem.score }] };
    }

    if (!hint && (tier === 'none' || tier === 'mid') && !via && !rowItem && ahead == null && resume == null && (window.top === window || cands.length >= 8)) askAI(step, cands);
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

  // 결과를 받는 화면(프린터 발급·팩스 전송·전자증명서 발급 같은 버튼이 둘 이상)에 왔는가: 남은 단계가 있어도 사실상 끝난 것이다
  const OUT = /^(?:프린터\s*(?:발급|출력)|인쇄(?:하기)?|출력(?:하기)?|팩스\s*전송|전자\s*증명서\s*발급|PDF\s*(?:저장|다운로드|발급)|점자\s*보기|이메일\s*전송)$/i;
  function arrivedNow(cands) {
    const seen = new Set();
    for (const c of cands) if (OUT.test(c.label.trim()) && !seen.has(M.norm(c.label)) && isVisible(c.el)) seen.add(M.norm(c.label));
    return seen.size >= 2;
  }
  let arrived = false;
  function report(picks, ahead, resume) {
    const cur = state.steps[state.current], memo = cur && cur.target ? aiMemo.get(aiKeyOf(cur)) : null;
    send({ type: 'waylo_report', note: (memo && memo.note) || '', arrived, login: mine, docId, isTop: window.top === window, host: location.hostname, step: state.current, tier, score: myScore, picks, ahead, resume: resume == null ? null : resume, model: modelState });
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
    if (timer) { clearTimeout(timer); timer = null; }   // 단계가 바뀌면 기다리던 확인을 버리고 바로 다시 본다 (바로 이어 누르는 경우에도 따라가도록)
    schedule(0);
  }

  // ---------- 이벤트 ----------
  document.addEventListener('click', (e) => {
    if (!state || !state.active || state.done) return;
    if (waiting) { schedule(400); return; }   // 로그인하느라 누르는 것은 단계도 아니고 잘못 누른 것도 아니다
    // "직접 진행" 단계에서 입력을 마치고 다음 누르기 단계의 버튼을 누르면, 직접 단계를 끝난 것으로 보고 한 번에 따라간다.
    // 입력칸에 무엇을 썼는지는 보지 않는다. 다음 단계의 버튼이 화면에 보이고 확신 수준으로 맞을 때만 넘긴다.
    const curStep = state.steps[state.current];
    if (curStep && curStep.kind !== 'click') {
      let j = state.current + 1;
      while (j < state.steps.length && state.steps[j].kind !== 'click') j++;
      const nx = state.steps[j];
      const tt = e.target;
      if (nx && nx.target && modelState === 'ready' && tt.closest && (tt.closest(SEL) || tt.closest('label'))) {
        const dn = pickStep(nx, collect());
        const top = dn.tier === 'high' ? dn.picks[0] : null;
        if (top && top.visible && (top.el.contains(tt) || (tt.labels && [...tt.labels].includes(top.el)))) {
          log('hit', { step: j, tier: 'high', rank: 0, target: nx.target, label: top.label, score: +top.score.toFixed(2), skipped: j - state.current });
          lastHit = { step: j, target: nx.target, label: top.label, el: top.el, level: top.el.getAttribute('aria-level') };
          setCurrent(j + 1);
          return;
        }
      }
      schedule(400);   // 들어가기 버튼을 눌렀거나 화면이 바뀌었을 수 있다: 다시 본다
      return;
    }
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
    if (shown.some((it) => it.opener && it.el.matches(SEL) && !it.el.contains(it.target) && it.el.contains(t))) { schedule(200); return; }   // 안내한 "메뉴 열기" 버튼을 누른 것은 잘못 누른 게 아니다
    const c = t.closest && t.closest(SEL);
    if (c && c.tagName === 'INPUT' && (c.type === 'checkbox' || c.type === 'radio')) return;   // 항목을 체크하는 것은 길을 벗어난 게 아니다
    // 접힌 메뉴를 여는 동작은 잘못 누른 게 아니다: 누른 것이 목표를 품고 있거나, 목표가 든 하위 메뉴의 제목일 때.
    if (c && shown.some((it) => it.opener && (c.contains(it.target) || (c.parentElement && c.parentElement.contains(it.target))))) return;
    if (!c && shown.some((it) => it.opener && it.el.contains(t))) return;
    if (c) {
      const clicked = labelOf(c).slice(0, 40);
      if (isLoginStep(curStep) && (/로그인|로그온|인증|log\s*in|sign\s*in/i.test(clicked) || hasPassword())) { schedule(400); return; }   // 다른 방법으로 로그인하는 중이다
      log('miss', { step: state.current, tier, target: state.steps[state.current].target, clicked });
      send({ type: 'waylo_miss', step: state.current, clicked });   // 이 뒤에 화면이 바뀌면 길을 벗어난 것 (FR-10)
    }
  }, true);

  document.addEventListener('change', (e) => {
    if (!state || !state.active || state.done) return;
    const it = shown.find((x) => x.field && x.el === e.target);
    if (!it) return;
    log('hit', { step: state.current, tier: 'high', rank: 0, target: it.label, label: it.label, score: 0.9, field: true });
    setCurrent(state.current + 1);
  }, true);

  document.addEventListener('mouseover', () => {
    // CSS :hover 메뉴는 DOM 변화가 없어서 따로 본다. 마우스를 올려 열릴 때뿐 아니라, 마우스를 떼어 다시 닫힐 때도 봐야 한다
    // (닫힌 뒤에도 안 보이는 자리에 박스가 남으면 안 된다). 닫히는 움직임이 끝난 뒤 한 번 더 본다.
    if (!state || !state.active || !shown.length) return;
    const now = Date.now();
    if (now - lastHover > 250) { lastHover = now; schedule(150); setTimeout(() => schedule(0), 600); }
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
    if (waiting && !document.hidden) schedule(0);   // 로그인이 끝났는지 계속 본다. background는 최근에 온 보고만 믿는다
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

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'waylo_title') {   // 사이드패널이 지금 탭의 이름을 묻는다 (맨 위 프레임만 답한다)
      if (window.top === window) sendResponse({ title: document.title.trim().slice(0, 60), host: location.hostname.replace(/^www\./, '') });
      return;
    }
    if (msg.type === 'waylo_goto') {   // 사이드패널에서 단계를 눌렀다: 그 단계의 화면으로 이동 (맨 위 프레임만)
      if (window.top === window && /^https?:\/\//.test(msg.url || '') && msg.url !== location.href) location.assign(msg.url);
      return;
    }
    if (msg.type !== 'waylo_best' || !state) return;
    if (msg.login && (remote.step !== msg.step || remote.need !== msg.login.need || remote.out !== msg.login.out)) {
      remote = { step: msg.step, need: msg.login.need, out: msg.login.out };
      if (msg.step === state.current) schedule(0);
    }
    if (state.active && !state.done && !waiting && msg.step === state.current && msg.best >= 0.3) remember(msg.step);
    // 다른 프레임이 "확신" 수준으로 찾았을 때만 양보한다. 서로 애매하면 양쪽 후보를 모두 보여준다.
    suppressed = msg.step === state.current && msg.best >= 0.75 && msg.best > myScore + 0.05;
    elsewhere = msg.step === state.current && msg.best >= 0.3 && msg.best > myScore;
    host.style.display = suppressed ? 'none' : '';
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[UI]) { I.setLang('ko'); schedule(0); }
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
    I.setLang('ko');
    learned = r[LEARNED] || {};
    if (state && state.active && !state.done) send({ type: 'waylo_nav' });   // 새 화면이 열렸음을 알린다
    schedule(0);
  });
})();
