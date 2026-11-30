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

  // cands: [{label, ...}] -> 점수 높은 순 상위 8개
  function rank(target, cands) {
    return cands
      .map((c) => ({ ...c, score: scorer(target, c.label) }))
      .filter((c) => c.score >= 0.2)
      .sort((x, y) => y.score - x.score)
      .slice(0, 8);
  }

  // high: 하나를 확신 / mid: 후보 여러 개 제시 / none: 이 화면에 없음
  function decide(ranked) {
    const top = ranked[0];
    if (!top || top.score < 0.3) return { tier: 'none', picks: [] };
    const second = ranked.find((r) => norm(r.label) !== norm(top.label));
    const margin = top.score - (second ? second.score : 0);
    if (top.score >= 0.75 && margin >= 0.1) return { tier: 'high', picks: [top] };
    const floor = Math.max(0.3, top.score - 0.15);
    return { tier: 'mid', picks: ranked.filter((r) => r.score >= floor).slice(0, 3) };
  }

  const api = { norm, lexical: lexicalScore, score: (t, l) => scorer(t, l), rank, decide, setScorer: (fn) => { scorer = fn || lexicalScore; } };
  root.Waylo = Object.assign(root.Waylo || {}, { matcher: api });
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
