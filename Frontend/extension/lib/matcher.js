// 안내문의 목표 문구 <-> 화면의 버튼/메뉴 라벨 매칭.
// 지금은 글자 겹침 + 개념 사전으로 점수를 낸다. setScorer()로 학습한 모델을 끼워 넣을 수 있다.
(function (root) {
  // [가중치, 같은 뜻으로 보는 표현들]. 주제어는 1, 동작어는 0.5.
  const CONCEPTS = [
    [1, ['장학', 'scholarship']],
    [1, ['학사', '학적']],
    [1, ['로그인', '로그온', 'login', 'signin', 'logon']],
    [1, ['증명', '제증명', 'certificate']],
    [1, ['수강', '수업', '강의']],
    [1, ['등록금', '납부', '고지서']],
    [1, ['휴학', '복학', '학적변동']],
    [1, ['성적', '학점']],
    [1, ['졸업']],
    [1, ['학생지원', '학생서비스', '학생생활', '학생복지']],
    [1, ['생활관', '기숙사']],
    [1, ['민원', '증명발급', '제증명']],
    [1, ['회원가입', '가입', 'signup', 'join']],
    [0.5, ['신청', '접수', '지원', 'apply']],
    [0.5, ['조회', '확인', '열람', '내역']],
    [0.5, ['발급', '출력', '인쇄']],
    [0.5, ['제출', 'submit']],
    [0.5, ['저장', 'save']],
  ];

  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

  // 이름의 알맹이: 목록 번호("1. "), 연도("2026", "2026년"), 끝의 동작 말("하기", "하러 가기", "바로가기")을 뗀 것.
  // 사업 목록의 "[경기도]2026 청년 기본소득 4분기"와 안내문의 "경기도 청년기본소득 4분기"를 같은 것으로 보기 위해서다.
  // dropTag 면 "[경기도]" 같은 꼬리표도 통째로 뗀다. 연도는 목표 문구에 연도가 없을 때만 뗀다(keepYear).
  function core(s, dropTag, keepYear) {
    let t = String(s || '').normalize('NFKC');
    if (dropTag) t = t.replace(/^\s*(?:\d{1,2}\s*[.)]\s*)?(?:[\[【(][^\]】)]{1,12}[\]】)]\s*)+/, ' ');
    t = t.replace(/^\s*\d{1,2}\s*[.)]\s+/, '');
    if (!keepYear) t = t.replace(/(?:19|20)\d{2}\s*(?:년도|학년도|년)?/g, ' ');
    t = t.replace(/\s*(?:버튼\s*아이콘|아이콘|버튼|이미지)\s*$/, '');   // 그림 버튼의 설명글("신청하러가기버튼 아이콘")에 붙는 말
    const cut = t.replace(/\s*(?:하러\s*가기|바로\s*가기|하기|가기)\s*$/, '');
    const out = norm(cut);
    return out.length >= 2 ? out : norm(t);
  }
  const hasYear = (s) => /(?:19|20)\d{2}/.test(String(s || ''));
  // 알맹이가 같은가 (같으면 사실상 같은 이름이다)
  function sameCore(a, b) {
    if (norm(a) === norm(b)) return true;
    const ky = hasYear(a) && hasYear(b);
    const x = core(a, false, ky);
    return x.length >= 2 && (x === core(b, false, ky) || x === core(b, true, ky) || core(a, true, ky) === core(b, true, ky));
  }

  function bigrams(s) {
    const out = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) || 0) + 1);
    }
    return out;
  }

  function dice(a, b) {
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
    const A = bigrams(a), B = bigrams(b);
    let hit = 0;
    for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0);
    return (2 * hit) / (a.length - 1 + (b.length - 1));
  }

  function concepts(s) {
    const set = new Set();
    CONCEPTS.forEach(([, words], i) => {
      if (words.some((w) => s.includes(w))) set.add(i);
    });
    return set;
  }

  const weight = (set) => [...set].reduce((sum, i) => sum + CONCEPTS[i][0], 0);

  function lexicalScore(target, label) {
    const a = norm(target), b = norm(label);
    if (!a || !b) return 0;
    if (a === b) return 1;
    // 알맹이가 같으면 거의 같은 이름이다. "[교직원]" 같은 꼬리표를 떼야만 같아지는 경우는 대상이 다를 수 있어 조금 낮게 본다.
    if (sameCore(target, label)) { const ky = hasYear(target) && hasYear(label); return core(target, false, ky) === core(label, false, ky) ? 0.97 : 0.9; }
    let best = dice(a, b);
    if (b.includes(a)) best = Math.max(best, 0.9 * (0.6 + (0.4 * a.length) / b.length));
    else if (a.includes(b) && b.length >= 2) best = Math.max(best, 0.8 * (0.5 + (0.5 * b.length) / a.length));
    const ca = concepts(a), cb = concepts(b);
    if (ca.size && cb.size) {
      const shared = new Set([...ca].filter((i) => cb.has(i)));
      // '신청', '조회' 같은 동작어만 겹치는 것은 근거가 못 된다. 주제어가 하나는 겹쳐야 한다.
      if ([...shared].some((i) => CONCEPTS[i][0] >= 1)) {
        const cover = weight(shared) / weight(ca);
        const purity = weight(shared) / weight(cb);
        best = Math.max(best, 0.8 * cover * (0.75 + 0.25 * purity));
      }
    }
    // 목표보다 훨씬 긴 라벨, 공지글 제목처럼 보이는 라벨은 메뉴일 가능성이 낮다.
    if (b.length > 2 * a.length) best *= 0.6 + 0.4 * ((2 * a.length) / b.length);
    if (b.length > 12 && /(안내|공지|모집|학년도|\d{4})/.test(b)) best *= 0.7;
    return best;
  }

  let scorer = lexicalScore;

  // cands: [{label, parents?, ...}] -> 점수 높은 순 상위 8개
  // 상위 메뉴(parents)가 단계 문구와 맞으면 점수를 올린다. "최초 발급 > 18세 미만"처럼 이름만으로는 뜻이 안 정해지는 항목과,
  // 여러 메뉴에 똑같은 이름으로 들어 있는 항목을 가려내기 위해서다. 이름이 이미 잘 맞으면(1에 가까우면) 거의 더해지지 않는다.
  const PARENT_W = 0.6;
  function rank(target, cands) {
    const memo = new Map();
    const ps = (p) => { let v = memo.get(p); if (v === undefined) { v = scorer(target, p); memo.set(p, v); } return v; };
    return cands
      .map((c) => {
        let s = scorer(target, c.label);
        if (c.parents && c.parents.length) {
          let best = 0;
          for (let i = Math.max(0, c.parents.length - 2); i < c.parents.length; i++) best = Math.max(best, ps(c.parents[i]));
          if (best > 0) s += PARENT_W * best * (1 - Math.min(1, Math.max(0, s)));
        }
        return { ...c, score: s };
      })
      .filter((c) => c.score >= 0.2)
      .sort((x, y) => y.score - x.score)
      .slice(0, 8);
  }

  // high: 하나를 확신 / mid: 후보 여러 개 제시 / none: 이 화면에 없음
  // 이 점수 아래면 "이 화면에 없음"으로 본다. 모델마다 점수 눈금이 달라, 모델 파일(model.json의 none)이 정해 준다.
  let noneBelow = 0.3;
  function decide(ranked) {
    const top = ranked[0];
    if (!top || top.score < noneBelow) return { tier: 'none', picks: [] };
    const second = ranked.find((r) => !sameCore(r.label, top.label));
    const margin = top.score - (second ? second.score : 0);
    if (top.score >= 0.75 && margin >= 0.1) return { tier: 'high', picks: [top] };
    const floor = Math.max(noneBelow, top.score - 0.15);
    return { tier: 'mid', picks: ranked.filter((r) => r.score >= floor).slice(0, 3) };
  }

  const api = { norm, core, sameCore, lexical: lexicalScore, score: (t, l) => scorer(t, l), rank, decide, setScorer: (fn) => { scorer = fn || lexicalScore; }, setFloor: (v) => { noneBelow = v > 0 ? v : 0.3; } };
  root.Waylo = Object.assign(root.Waylo || {}, { matcher: api });
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
