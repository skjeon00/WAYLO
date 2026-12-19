// 안내문 텍스트 -> 단계 목록. 규칙 기반이라 LLM 호출이 없다.
// 브라우저(사이드패널)와 Node(테스트) 양쪽에서 쓴다.
(function (root) {
  const BULLET = /^\s*(?:STEP\s*\d+\s*[.:)]?|\d{1,2}\s*[.)]|\(\d{1,2}\)|[①-⑳]|[가-하]\s*[.)]|[-•·▶▷◦*○●■□◾▮▪◆◇☞※☑✔])\s*/i;
  const SEP = /\s*(?:->|=>|[>→▶▷›»⇒])\s*/;
  const CLICK = /(클릭|선택|누르|눌러|누름|이동|들어가|로그인|로그온)/;
  const NAV = /(접속|방문)/;
  const MANUAL = /(작성|입력|기재|첨부|업로드|체크|동의)/;
  const BUTTONISH = /(신청|조회|발급|제출|저장|출력|확인|검색)/;
  const CAUTION = /(제출|최종|결제|납부|삭제|취소|전자서명|신청완료)/;
  const META = /(기간|대상|문의|일시|금액|유의|자격|서류|방법|안내|일정|결과)/;
  const DATE = /\d{4}\s*[.\-/년]\s*\d{1,2}/;
  const QUOTED = /['‘"“「『\[〈]([^'’"”」』\]〉]{1,30})['’"”」』\]〉]/g;

  function clean(s) {
    s = s.replace(/\([^)]*\)/g, ' ').replace(/[.。:;!]+$/, '').trim();
    if (/로그인|로그온/.test(s)) return '로그인';
    s = s.replace(/\s*(?:을|를|으로|에서)?\s*(?:클릭|선택|누르|눌러|누름|이동|들어가)\S*.*$/, '');
    s = s.replace(/(?:\s+(?:메뉴|버튼|탭|항목|페이지|화면|링크|아이콘)|버튼)(?:을|를|에|로|으로|에서|의)?\s*$/, '');
    s = s.replace(/^(?:상단|좌측|왼쪽|우측|오른쪽|하단|메인|홈페이지|포털)\s*(?:메뉴)?(?:의|에서)?\s+/, '');
    s = s.replace(/(?:을|를|에서|으로)$/, '');
    return s.trim();
  }

  function mk(kind, target, text) {
    return { kind, target, text: text.trim(), caution: CAUTION.test(target || text) };
  }

  function clauseToSteps(c) {
    const segs = c.split(SEP).map((s) => s.trim()).filter(Boolean);
    if (segs.length >= 2) {
      return segs.map((seg) => mk('click', clean(seg), seg)).filter((s) => s.target);
    }
    const quoted = [...c.matchAll(QUOTED)].map((m) => m[1].trim()).filter(Boolean);
    if (quoted.length) {
      // 따옴표 안이 경로일 때: '장학금(❶) - 장학금신청' -> 장학금, 장학금신청. 그림 번호(❶, ①)는 버린다.
      const out = [];
      for (const q of quoted) {
        const parts = q.replace(/[①-⑳❶-➓]/g, ' ').split(/\s+[-–—]\s+|\s*(?:->|=>|[>→▶▷›»⇒])\s*/);
        for (const part of parts) { const t = clean(part); if (t) out.push(mk('click', t, c)); }
      }
      if (MANUAL.test(c.replace(QUOTED, ''))) out.push(mk('manual', '', c.replace(QUOTED, '').replace(/^\s*(?:탭|메뉴|화면|페이지)?(?:에서|의)?\s*/, '')));
      return out;
    }
    if (CLICK.test(c)) {
      const t = clean(c);
      return t ? [mk('click', t, c)] : [];
    }
    if (NAV.test(c) || MANUAL.test(c)) return [mk('manual', '', c)];
    if (BUTTONISH.test(c)) {
      const t = clean(c);
      return t ? [mk('click', t, c)] : [];
    }
    return [];
  }

  // 안내문에 적힌 신청 사이트 주소. "https://"가 없는 주소(apply.example.net)도 찾고, 여러 개면 '신청' 가까이에 적힌 것을 고른다.
  function siteUrl(text) {
    const re = /(https?:\/\/)?((?:[a-z0-9-]+\.)+(?:go\.kr|or\.kr|ac\.kr|co\.kr|re\.kr|kr|net|com|org|io))(\/[^\s)>\]」'"]*)?/gi;
    let best = null, m;
    while ((m = re.exec(text))) {
      if (/@$/.test(text.slice(Math.max(0, m.index - 1), m.index))) continue;   // 이메일 주소
      const around = text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 6);
      const score = (/신청|접수/.test(around) ? 2 : 0) + (/신청\s*(?:방법|사이트|페이지)|온라인\s*신청/.test(around) ? 2 : 0) + (m[1] ? 0.5 : 0) - (/사용처|온라인몰|문의/.test(around) ? 2 : 0);
      if (!best || score > best.score) best = { score, url: (m[1] || 'https://') + m[2] + (m[3] || '').replace(/[.,;]+$/, '') };
    }
    return best ? best.url : null;
  }

  // "【 경로 : 고용24 - 마이페이지 바로가기 - 참여신청 - 운영대학: ○○ 검색 - 신청하기 】"처럼 한 줄에 적힌 메뉴 경로.
  // 괄호 안이면 줄이 바뀌어도 닫는 괄호까지 한 경로로 본다.
  const ROUTE = /【\s*경로\s*[:：]\s*([^】]*)】|\[\s*경로\s*[:：]\s*([^\]]*)\]|(?:^|\n)[^\n【\[]{0,12}경로\s*[:：]\s*([^\n]+)/g;
  const ROUTE_SEP = /\s+[-–—]\s+|\s*(?:->|=>|[>→▶▷›»⇒])\s*/;
  const SITE_NAME = /(?:홈페이지|누리집|사이트|포털|24|택스)$|^(?:복지로|큐넷|워크넷|나이스|국민연금|건강보험|한국장학재단|네이버)$/;
  function routeSteps(body) {
    const segs = body.replace(/\s+/g, ' ').split(ROUTE_SEP).map((x) => x.trim()).filter(Boolean);
    if (segs.length < 2) return null;
    return segs.map((seg, i) => {
      if (i === 0 && SITE_NAME.test(seg)) return mk('manual', '', seg + ' 접속');
      if (/[:：]/.test(seg) || /검색|입력|작성|첨부|업로드/.test(seg)) return mk('manual', '', seg);
      const t = clean(seg.replace(/\s*바로\s*가기$/, ''));
      return t ? mk('click', t, seg) : null;
    }).filter(Boolean);
  }

  function parse(text) {
    const url = siteUrl(text);
    text = text.replace(ROUTE, (m, a, b, c) => (routeSteps(a || b || c || '') ? '\n\u0001' + (a || b || c).replace(/\s+/g, ' ') + '\n' : m));
    const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const steps = [];
    for (const line of lines) {
      if (line[0] === '\u0001') { steps.push(...routeSteps(line.slice(1))); continue; }
      const bulleted = BULLET.test(line);
      const body = line.replace(BULLET, '').replace(/https?:\/\/\S+/g, '').trim();
      if (!body) continue;
      const segs = body.split(SEP);
      const isPath = segs.length >= 2 && segs.every((s) => s.length > 0 && s.length <= 40);
      const clicky = CLICK.test(body) || isPath;
      if (!clicky) {
        if (!bulleted) continue;
        if (META.test(body.slice(0, 10)) || DATE.test(body)) continue;
        if (!(MANUAL.test(body) || NAV.test(body) || (BUTTONISH.test(body) && body.length <= 30))) continue;
      }
      const clauses = body.split(/\s+(?:한\s+)?(?:후|뒤|다음)(?:에)?,?\s+|,\s+/);
      for (const c of clauses) steps.push(...clauseToSteps(c));
    }
    return { url, steps: steps.map((s, i) => ({ id: i, ...s })) };
  }

  // ---------- 요약과 조건 (FR-09, FR-14) ----------
  // 안내문의 "기간: …", "대상: …" 같은 줄에서 값을 뽑는다. 문장을 새로 지어내지 않고 안내문에 적힌 글자만 쓴다.
  const FIELD = [
    ['period', /^(?:[가-힣]{1,6}\s*)?(?:기간|기한|일시|마감일?)\s*[:：]\s*(.+)$/],
    ['who', /^(?:[가-힣]{1,6}\s*)?(?:대상|자격|요건|조건)(?:자)?\s*[:：]\s*(.+)$/],
    ['docs', /^(?:[가-힣]{1,6}\s*)?(?:서류|준비물)\s*[:：]\s*(.+)$/],
    ['contact', /^(?:문의|문의처|담당)\s*[:：]\s*(.+)$/],
    // "(지원 기간) 2026년 11월 9일 ~ 12월 11일" 처럼 괄호로 적는 서식
    ['period', /^\((?:[가-힣]{1,6}\s*)?(?:기간|기한|마감일?)\)\s*[:：]?\s*(.+)$/],
  ];

  function dates(str, defaultYear) {
    const out = [];
    let year = defaultYear || null;   // 안내문에 연도가 없으면("11월 2일 ~ 12월 1일") 올해로 본다
    const re = /(?:(\d{4})\s*[.\-/년]\s*)?(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*(?:일|\.)?/g;
    let m;
    while ((m = re.exec(str))) {
      if (m[1]) year = +m[1];
      const mo = +m[2], d = +m[3];
      if (!year || mo < 1 || mo > 12 || d < 1 || d > 31) continue;
      out.push(new Date(year, mo - 1, d));
    }
    return out;
  }

  // 조건 한 줄을 확인할 항목 여러 개로 나눈다: "재학생 (휴학생 제외), 직전 학기 12학점 이상" -> 3개
  function conditions(who) {
    const out = [];
    const rest = who.replace(/\(([^)]{1,40})\)/g, (m, inner) => { out.push(inner.trim()); return ' '; });
    const main = rest.split(/\s*(?:,|;|·|\/|\s및\s|이면서|이고\s|으로서)\s*/).map((x) => x.trim()).filter((x) => x.length >= 2);
    return [...main, ...out].slice(0, 8);
  }

  function info(text, today) {
    const lines = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    // "신청 방법", "확인 방법", "제출 서류" 같은 소제목: 안내문의 제목으로 삼지 않는다
    const SECTION = /^[\[<【(]?\s*(?:\d+\s*[.)]\s*)?(?:(?:신청|확인|발급|접수|이용|제출|조회|참여|지원|준비)\s*)?(?:방법|절차|순서|기간|일정|대상|자격|서류|준비물|문의|문의처|유의\s*사항|안내\s*사항)\s*[\]>】)]?$/;
    const r = { title: null, period: null, who: null, docs: [], contact: null, conditions: [], start: null, end: null, deadline: null };
    for (const line of lines) {
      const body = line.replace(BULLET, '').trim();
      if (!r.title && !BULLET.test(line) && !/[:：]/.test(line) && line.length <= 60 && !/^https?:/.test(line) && !SECTION.test(line)) r.title = line;
      for (const [key, re] of FIELD) {
        const m = body.match(re);
        if (!m) continue;
        const v = m[1].trim();
        if (key === 'docs') r.docs = v.split(/\s*(?:,|;|·|\/|\s및\s)\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 8);
        else if (!r[key]) r[key] = v;
        break;
      }
    }
    if (r.who) r.conditions = conditions(r.who);
    if (r.period) {
      const ds = dates(r.period, (today ? new Date(today) : new Date()).getFullYear());
      if (ds.length) {
        r.start = ds[0].getTime();
        r.end = ds[ds.length - 1].getTime();
        const now = today ? new Date(today) : new Date();
        const day = (d) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 864e5);
        const left = day(ds[ds.length - 1]) - day(now);
        r.deadline = ds.length > 1 && day(ds[0]) > day(now) ? { state: 'soon', days: day(ds[0]) - day(now) }
          : left < 0 ? { state: 'over', days: -left } : left === 0 ? { state: 'today', days: 0 } : { state: 'left', days: left };
      }
    }
    return r;
  }

  // ---------- 여러 절차가 든 긴 문서 (가이드북, 매뉴얼) ----------
  // "로그인 > 장학금 > 장학금신청 > 신청서작성"처럼 메뉴 경로가 적힌 줄을 절차 하나의 뼈대로 삼고,
  // 같은 쪽(\f로 구분)에 적힌 설명 줄을 그 절차의 세부 단계로 붙인다. 문서에 적힌 글자만 쓴다.
  const MOBILE = /^\s*[-•·▶▣*]?\s*\(\s*(?:모\s*바\s*일|출근부\s*앱|앱)\s*\)|^\s*앱\s*>|출근부\s*앱|모바일\s*앱/;
  const HOME = /^(?:한국장학재단|재단)?\s*(?:홈페이지|누리집)?(?:\s*\([^)]*\))?$/;
  const MARK = /\(?\s*[①-⑳❶-➓]\s*\)?/g;
  const key = (s) => s.replace(/[\s·ㆍ/()]/g, '');

  function pathOf(line) {
    const q = line.match(/[“"]([^”"]*>[^”"]*>[^”"]*)[”"]/);     // 따옴표 안에 적힌 경로
    if (q) line = q[1];
    if ((line.match(/>/g) || []).length < 2 || /[<≥≤→]|->/.test(line)) return null;
    let body = line.replace(/^[^>]*[:：]\s*(?=[^>]*>)/, '').replace(/[“”"‘’']/g, '').replace(/^\s*(?:⇒|[-•·▶▣*※])\s*/, '').replace(/^\(\s*홈페이지\s*\)\s*/, '').trim();
    let segs = body.split(/\s*>\s*/).map((x) => x.trim());
    while (segs.length && (!segs[0] || HOME.test(segs[0]) || /(?:홈페이지|누리집)(?:\s*\([^)]*\))?$/.test(segs[0]))) segs.shift();
    if (segs.length && /^(?:메뉴|전체메뉴|앱|MY)$/i.test(segs[0])) return null;   // 모바일 앱 경로
    if (segs.length && !segs[segs.length - 1]) return { segs: [], open: true };
    segs = segs.map((x) => clean(x.replace(MARK, ' ').replace(/\s*클릭\s*$/, ''))).filter(Boolean);
    if (segs.some((x) => x.length > 28)) return null;
    while (segs.length && segs[0] === '로그인') segs.shift();
    return segs.length >= 2 ? { segs } : null;
  }

  // 길이가 같고 글자가 두 개 이하로만 다르면 같은 경로로 본다 (그림에서 읽을 때 '지원'이 '지월'로 읽히는 경우)
  const near = (a, b) => { if (a.length !== b.length || a.length < 10) return false; let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++d > 2) return false; return true; };
  const isSub = (a, b) => { let i = 0; for (const x of b) if (i < a.length && key(a[i]) === key(x)) i++; return i === a.length; };

  function detailSteps(lines, path) {
    lines = lines.filter((l) => !/^\s*</.test(l) && !(/^\s*-\s/.test(l) && !/클릭|버튼|누르|눌러/.test(l)));
    const text = lines.map((l) => l.replace(/\s*>\s*(?=버튼|\(|을|를|$)/g, ' ').replace(MARK, ' ').replace(/\s+,/g, ',').replace(/,(?=\S)/g, ', ').replace(/\s{2,}/g, ' ')).join('\n');
    const seen = new Set(path.map(key).concat(['로그인']));
    const out = [];
    for (const st of parse(text).steps) {
      if (st.kind === 'click') {
        st.target = st.target.replace(/^[※*＊\s"'“”‘’\[\]]+|["'“”‘’\[\]]+$/g, '').replace(/^.*(?:은|는|에서)\s+(?=\S+$)/, '').replace(/^및\s+/, '');
        if (!st.target || seen.has(key(st.target))) continue;
        if (hangulRatio(st.target) < 0.7 && !/^[A-Za-z ]+$/.test(st.target)) { st.kind = 'manual'; st.target = ''; }
        // 버튼 그림이 글자로 잘못 읽힌 것("를웰 버든", "6왜")과 "…완료" 같은 상태 설명은 누를 곳이 아니다
        else if (/버[든는]|[ㄱ-ㅎㅏ-ㅣ]|\d[가-힣]|[가-힣]\d/.test(st.target) || /완료$/.test(st.target) || /^(?:반드시|또는|그리고|단)$/.test(st.target)) { st.kind = 'manual'; st.target = ''; }
        // 메뉴나 버튼 이름으로 보기 어려운 긴 구절은 누를 곳이 아니라 직접 할 일로 둔다
        if (/(?:여부|방법|정보|기간)$/.test(st.target) && !/클릭|버튼|누르|눌러/.test(st.text)) { st.kind = 'manual'; st.target = ''; }   // 항목을 고르는 일: 누를 메뉴가 아니다
        else if (st.target.length > 16 || st.target.split(/\s+/).length > 3 || /(?:된|하는|한|할|인|을|를)\s/.test(st.target)) { st.kind = 'manual'; st.target = ''; }
      }
      if (st.kind === 'click') {
        if (out.length && out[out.length - 1].kind === 'click' && key(out[out.length - 1].target) === key(st.target)) continue;
      }
      if (st.kind !== 'click') {
        if (/[ㄱ-ㅎㅏ-ㅣ]\s*[ㄱ-ㅎㅏ-ㅣ\]]/.test(st.text) || hangulRatio(st.text) < 0.6 || st.text.replace(/\s/g, '').length < 5) continue;
        st.text = st.text.replace(/\S{0,4}\s*(?=\(그림 속\))/, '').replace(/\[?[가-힣A-Za-z0-9]{0,6}(?:\d[가-힣]|[가-힣]\d|버[든는])[가-힣A-Za-z0-9]*\s*(?:버튼|버[든는])?(?=\s*(?:을|를)?\s*(?:클릭|눌러))/, '(그림 속) 버튼').replace(/하단의\s+\S{1,3}\s+클릭/, '하단의 (그림 속) 버튼 클릭').replace(/\[\S{1,4}\s+버튼/, '(그림 속) 버튼');
      }
      if (st.kind !== 'click') st.text = st.text.replace(/(?:^|\s)\S{1,4}\s+(?=\(그림 속\))/, ' ').replace(/버튼(?=클릭)/, '버튼 ').trim();
      if (st.kind === 'click') { /* 위에서 처리 */ } else if (/접속/.test(st.text) || (out.length && (out[out.length - 1].text === st.text || out[out.length - 1].text.slice(0, 8) === st.text.slice(0, 8)))) continue;
      out.push({ kind: st.kind, target: st.target, text: st.text, caution: st.caution });
    }
    return out;
  }

  function procedures(text) {
    const pages = text.split('\f');
    const procs = [];
    let cur = null;
    const TITLE = /^<[^>]{2,24}>/;
    pages.forEach((pg, pi) => {
      const raw = pg.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const lines = [];
      for (let i = 0; i < raw.length; i++) {      // 줄이 넘어간 경로를 잇는다: ">"로 끝나거나 괄호가 열린 채 끝난 줄
        let l = raw[i];
        while (i + 1 < raw.length && /^[^<]*>/.test(l) && (/>\s*$/.test(l) || (l.match(/\(/g) || []).length > (l.match(/\)/g) || []).length || (l.match(/“/g) || []).length > (l.match(/”/g) || []).length)) l += ' ' + raw[++i];
        lines.push(l);
      }
      const here = [];
      const rest = [];
      let titled = false;
      for (const l of lines) {
        const p = MOBILE.test(l) ? null : pathOf(l);
        if (p && p.segs && p.segs.length) here.push(p.segs); else if (TITLE.test(l)) titled = true; else if (!MOBILE.test(l)) rest.push(l);
      }
      // 경로는 없고 '<신청서 작성> - ② …' 같은 제목만 있는 쪽: 앞 쪽 절차의 다음 화면이다
      if (!here.length && titled && cur && rest.join('').length <= 600) { cur.detailLines.push(...rest); cur.detailPages.push(pi + 1); }
      const uniq = here.filter((p, i) => here.findIndex((q) => q.map(key).join('>') === p.map(key).join('>')) === i);
      for (const segs of uniq) {
        let g = procs.find((x) => key(x.path[x.path.length - 1]) === key(segs[segs.length - 1]) && (isSub(x.path, segs) || isSub(segs, x.path)));
        if (!g) g = procs.find((x) => near(x.path.map(key).join('>'), segs.map(key).join('>')));
        if (!g) { g = { path: segs, count: 0, pages: [], detailLines: [], detailPages: [] }; procs.push(g); }
        else if (segs.length > g.path.length && key(g.path[g.path.length - 1]) === key(segs[segs.length - 1])) g.path = segs;
        g.count++;
        g.pages.push(pi + 1);
        cur = uniq.length === 1 ? g : null;
        if (uniq.length === 1 && pages.length > 1 && rest.join('').length <= 600) {   // 화면 설명 쪽만. 글이 빽빽한 쪽은 설명이 아니다
          g.detailLines.push(...rest); g.detailPages.push(pi + 1); }
      }
    });
    // 한 단계 더 긴 경로가, 세부 설명이 있는 짧은 경로의 설명 속 단계와 같으면 같은 절차다
    for (const a of procs) {
      if (!a.detailPages.length) continue;
      const clicks = detailSteps(a.detailLines, a.path).filter((x) => x.kind === 'click').map((x) => key(x.target));
      for (const b of procs) {
        if (b === a || b.dead || b.path.length !== a.path.length + 1 || !isSub(a.path, b.path.slice(0, -1))) continue;
        if (clicks.includes(key(b.path[b.path.length - 1]))) { b.dead = true; a.count += b.count; a.pages = a.pages.concat(b.pages).sort((x, y) => x - y); }
      }
    }
    return procs.filter((g) => !g.dead).map((g) => {
      const base = g.path.map((t) => ({ kind: 'click', target: t, text: g.path.join(' > '), caution: false }));
      const steps = [{ kind: 'click', target: '로그인', text: '로그인', caution: false }, ...base, ...detailSteps(g.detailLines, g.path)];
      return { title: g.path[g.path.length - 1], path: g.path, page: g.pages[0], count: g.count, steps: steps.map((st, i) => ({ id: i, ...st })) };
    });
  }

  // ---------- 그림에서 읽은 글자 정리 ----------
  // 화면 캡처 속 글자는 깨져서 읽히므로 버리고, 매뉴얼이 사람에게 쓴 줄만 남긴다:
  // 쪽 제목(<신청서 작성> - …), 메뉴 경로(홈페이지 > 장학금 > …), 글머리표로 시작하는 설명 줄.
  const HANGUL = /[가-힣]/g;
  const hangulRatio = (s) => { const t = s.replace(/\s/g, ''); return t ? (t.match(HANGUL) || []).length / t.length : 0; };
  function cleanOcr(pages) {
    return pages.map((pg) => {
      const out = [];
      for (let l of pg.split(/\r?\n/)) {
        l = l.replace(/\s+/g, ' ').trim();
        if (!l) continue;
        if (/^[<《〈＜][^>》〉＞]{2,20}[>》〉＞]/.test(l)) { out.push(l.replace(/^[《〈＜]/, '<').replace(/[》〉＞]/, '>')); continue; }
        const segs = l.split('>').map((x) => x.trim());
        if (segs.length >= 3 && /(?:홈페이지|누리집)\)?\s*$/.test(segs[0]) && segs.every((x) => x.length >= 2 && x.length <= 28 && hangulRatio(x) >= 0.7)) { out.push(l.replace(/\(\s*[^)가-힣]{0,4}\s*\)/g, ' ').replace(/[()]\s*$/, '').trim()); continue; }
        const m = l.match(/^(?:[ㆍ·•*»▪■□◦○●]|-(?=\s))\s*(.+)$/);
        if (!m || hangulRatio(m[1]) < 0.5 || m[1].length < 6) continue;
        // 그림 번호 표시 (❶ 이 "(@)", "(08 )"처럼 읽힌다)는 지운다
        out.push((l[0] === '-' ? '- ' : '• ') + m[1].replace(/\(\s*[^)가-힣]{0,4}\s*\)/g, ' ').replace(/\s{2,}/g, ' ').trim());
      }
      return out.join('\n');
    });
  }

  const api = { parse, clean, info, procedures, cleanOcr, siteUrl };
  root.Waylo = Object.assign(root.Waylo || {}, { parser: api });
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
