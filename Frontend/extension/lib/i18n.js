// 화면 문구 (FR-16 다국어). 사이드패널과 페이지 안 안내 박스가 같이 쓴다.
// 안내문과 사이트 메뉴 이름은 번역하지 않는다. 사이트에 적힌 글자 그대로 찾아야 하기 때문이다.
(function (root) {
  const D = {
    ko: {
      intro: '신청 안내문 PDF나 사진을 올리거나 내용을 붙여 넣으면, 순서대로 눌러야 할 곳을 알려드려요.',
      homeKick: '웹사이트 길잡이', homeTitle: '신청까지,\n한 걸음씩.', homeSub: '눌러야 할 곳만 짚어 드려요.', homeHint: '안내문이 없으면 하려는 일을 한 줄로 적어도 돼요.', noticeTitle: '신청 안내문', fromTab: '현재 열려 있는 탭에서 시작', footHome: '신청 정보 입력과 제출은 직접 해요.', footGuide: 'Waylo는 위치만 알려 줘요.', footDone: 'Waylo는 신청서를 대신 제출하지 않아요.', legFrom: '출발', legFromVal: '지금 열려 있는 화면', legTo: '도착', chipsTitle: '자주 찾는 길', chips: '종합소득세 신고|국가장학금 신청|주민등록등본 발급', how1: '방법 찾기', how2: '단계로 나누기', how3: '화면에서 짚기', finding: '신청 방법을 찾는 중이에요… (10~30초)', findFail: '신청 방법을 찾지 못했어요. 안내문을 직접 넣어 주세요.', findOff: '질문으로 찾으려면 아래에서 AI를 켜야 해요. 안내문을 넣으면 AI 없이도 됩니다.', foundWeb: '웹에서 찾은 내용을 AI가 정리한 안내예요. 실제 화면과 다르면 안내문을 직접 넣어 주세요.', foundAi: 'AI가 알고 있는 내용으로 정리한 안내예요. 웹에서 확인한 것이 아니라 메뉴 이름이나 기간이 실제와 다를 수 있어요.', sumAsk: '질문', foundSrc: '출처',
      pick: 'PDF·사진 올리기', placeholder: '신청 안내문을 여기에 붙여 넣으세요. 캡처한 사진을 붙여 넣어도 돼요.', start: '길 안내 시작', sample: '예시 안내문',
      privacy: '화면의 본문과 입력값은 이 브라우저 밖으로 나가지 않습니다. 쓴 질문과 넣은 안내문, 그리고 누를 곳을 못 찾았을 때 화면의 버튼·메뉴 이름은 AI 분석을 위해 Waylo 서버로 보냅니다.',
      prev: '이전 단계', next: '눌렀어요', nextManual: '마쳤어요', finish: '완료', diff: '화면이 달라요', reset: '처음부터', export: '기록 내보내기',
      editHint: '목표 문구가 잘못 뽑혔으면 굵은 글씨를 눌러 고칠 수 있어요. 누르기와 입력은 직접 하세요.',
      lang: '언어',
      sumTitle: '안내문 요약', sumPeriod: '기간', sumWho: '대상', sumDocs: '준비물', sumContact: '문의', sumSite: '신청 사이트', sumSteps: '단계',
      sumStepsVal: '{n}단계 (누르기 {c}, 직접 진행 {m})',
      condTitle: '내가 해당하는지 확인', condHint: '해당하는 항목에 체크하세요.',
      condAll: '조건을 모두 확인했어요.', condBadgeLeft: '{n}개 확인 필요', condBadgeAll: '확인 완료', condLeft: '아직 확인하지 않은 조건 {n}개. 해당하지 않으면 신청이 반려될 수 있어요.',
      dLeft: '마감까지 {n}일', dToday: '오늘 마감', dOver: '기간이 지났어요', dSoon: '아직 시작 전이에요',
      stDone: '모든 단계를 마쳤어요.', stManual: '직접 진행하세요: {text}', stManual2: '끝나면 ‘마쳤어요’를 눌러 주세요.', manualNote: '입력과 인증은 사이트에서 직접 해요. Waylo에는 아무것도 입력하지 마세요.',
      headLogin: '로그인을 먼저 마쳐 주세요.', loginSub: '로그인이 끝나면 이어서 안내할게요.', loginDone: '로그인했어요',
      stWait: '화면을 확인하는 중…',
      stOpen: "'{label}'은(는) 접힌 메뉴 안에 있어요. 점선으로 표시한 메뉴를 열어 보세요. (일치도 {pct})",
      stHigh: "‘{label}’에 파란 테두리로 표시했어요. (일치도 {pct})",
      stHidden: "'{label}'이(가) 화면에 숨겨져 있어요. 메뉴를 펼쳐 보세요.",
      stNone: "이 화면에서 '{target}'을(를) 찾지 못했어요. 메뉴를 열거나 페이지를 이동하면 다시 찾아볼게요.",
      askTitle: "'{target}'이(가) 어느 것인지 확실하지 않아요. 어느 것이 맞나요?",
      askNone: '이 중에 없어요', askSaved: "'{label}'(으)로 안내할게요. 이 사이트에서는 다음에도 기억해요.",
      offTitle: "길에서 벗어난 것 같아요. 안내한 곳이 아닌 '{clicked}'을(를) 눌렀어요.",
      offHere: '지금 화면에 표시한 곳을 누르면 그대로 이어갈 수 있어요.',
      offStep: "지금 화면에서는 {n}단계 '{target}'부터 다시 할 수 있어요.",
      offLost: '지금 화면에서는 이어갈 곳을 찾지 못했어요. 이전 화면으로 돌아가 보세요.',
      reroute: '현재 화면에서 다시 찾기', back: '이전 화면으로', dismiss: '계속 진행',
      histTitle: '지난 신청 기록', histEmpty: '아직 끝낸 신청이 없어요.', histAgain: '다시 안내', histClear: '기록 지우기',
      histItem: '{date} · {n}단계 · {min}분',
      procTitle: '이 문서에는 절차가 {n}개 있어요', procHint: '지금 하려는 것을 고르세요.', procMeta: '{n}단계 · {page}쪽', procDetail: ' · 화면 설명 포함',
      ocr: ' · 그림 속 글자 읽는 중 {p}/{n}쪽',
      llmReading: 'AI가 안내문을 읽는 중이에요… (길면 1분쯤 걸려요)', llmFail: 'AI 분석이 안 돼서 기본 분석으로 진행했어요.', llmImg: ' · 그림 PDF (시작을 누르면 AI가 읽어요)',
      kickClick: '지금 할 일', kickManual: '직접 해야 할 일', kickDone: '도착', kickOff: '경로를 다시 찾는 중',
      headClick: '‘{target}’{eul} 누르세요.', headAsk: '어느 메뉴인지 확인해 주세요.', headOff: '다른 화면으로 이동했어요.',
      askSub: '이 화면에 비슷한 메뉴가 {n}개 있어요.', askPickHint: '고르면 웹페이지에서 누를 위치를 보여 줘요.', askPct: '일치도 {pct}',
      offSub: '안내한 곳이 아닌 ‘{clicked}’을(를) 눌렀어요.', offWas: '찾고 있던 메뉴',
      destLabel: '안내 목적지', remain: '신청까지 남은 길', locLabel: '안내문에 적힌 길', nextUp: '그다음', nextEnd: '안내 끝',
      modeHome: '길 안내', modeGuide: '안내 중', modeAsk: '위치 확인', modeManual: '직접 진행', modeOff: '경로 복구', modeDone: '안내 완료',
      doneTitle: '안내를 마쳤어요.', doneSub: '접수됐는지는 사이트에서 직접 확인해 주세요.', doneSubT: '‘{title}’ 안내가 끝났어요.\n접수됐는지는 사이트에서 직접 확인해 주세요.', doneList: '함께 따라온 길', doneOpen: '신청 사이트 열기', doneNew: '새 길 찾기', doneChip: '길 안내 {n} / {n}',
      allSteps: '전체 단계', doneCount: '{k} / {n} 완료', routeLabel: '{n}단계 중 {k}단계',
      manual: '직접 진행', jump: '눌러서 이 단계로 이동', src: '안내문: ', caution: '누르기 전 확인',
      errNoSteps: '안내문에서 따라 할 단계를 찾지 못했어요. 번호가 붙은 절차 부분을 포함해 붙여 넣어 주세요.',
      errPhoto: '이 사진을 열지 못했어요. JPG나 PNG로 저장해서 다시 올려 주세요.', photo: '사진', photoN: '{name} 등 {n}장', llmPhoto: ' · 사진 (시작을 누르면 AI가 읽어요)',
      errScan: '이 파일에서 글자를 찾지 못했어요. 그림 속 글자도 읽어 봤지만 찾지 못했어요. 내용을 직접 붙여 넣어 주세요.',
      errPdf: '파일을 읽지 못했어요. 내용을 직접 붙여 넣어 주세요.', reading: ' 읽는 중…',
      tipOpen: "{n}단계: 이 메뉴를 열면 '{label}'이(가) 나와요 (마우스를 올리거나 눌러 보세요)",
      tipOpenHover: "{n}단계: 여기에 마우스를 올리세요 (클릭 X). '{label}'이(가) 나와요",
      tipOpenClick: "{n}단계: 이 메뉴를 클릭해서 펼치세요. '{label}'이(가) 나와요",
      tipCand: "{n}단계 후보 {r}: '{label}' 맞나요?",
      tipClick: "{n}단계: '{label}'을(를) 누르세요",
      tipShort: '이 메뉴를 누르세요', tipShortBtn: '이 버튼을 누르세요',
      tipClickAI: "{n}단계: '{label}'을(를) 누르세요",
      aiNote: 'AI 설명: {note}',
      tipCandAI: "{n}단계 후보 {r}: '{label}' 맞나요?",
      arrived: '결과를 받는 화면이에요.', arrived2: '남은 단계는 필요 없을 수 있어요. 여기서 받고 끝내도 됩니다.', finishNow: '여기서 마치기',
      tipField: "{n}단계: '{label}' 칸에서 고르거나 입력하세요",
      tipRow: "{n}단계: '{title}' 줄의 '{label}'을(를) 누르세요",
      tipEntry: "아직 신청 화면이 아니면 '{label}'을(를) 눌러 들어가세요",
      spClick: "{n}단계. {label}을 누르세요.", spOpen: '{n}단계. 표시한 메뉴를 열어 보세요.',
      spAsk: '{n}단계. 후보가 여러 개예요. 맞는 것을 골라 주세요.', spOff: '길에서 벗어난 것 같아요.',
    },
  };
  let lang = 'ko';
  function t(key, vars) {
    const s = (D[lang] && D[lang][key]) || D.ko[key] || key;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : vars[k])) : s;
  }
  const api = { t, setLang: (l) => { lang = D[l] ? l : 'ko'; }, lang: () => lang, langs: { ko: '한국어' } };
  root.Waylo = Object.assign(root.Waylo || {}, { i18n: api });
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
