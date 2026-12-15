// node tests/e2e_ai.js — 자체 모델이 못 찾을 때 서버(/v1/pick)에 물어 그 답을 쓰는지. 서버는 흉내 낸 것(mock)을 쓴다.
const http = require('http');
const { serve, launch, tips, until, sleep } = require('./harness.js');
const URL = 'http://127.0.0.1:8781/practice/aimenu.html';
let fail = 0;
const check = (name, ok, detail) => { if (!ok) fail++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); };
(async () => {
  const asked = []; let answer = (b) => ({ index: b.cands.findIndex((c) => c.label === '유실물 센터'), sure: true });
  const mock = http.createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => { const b = JSON.parse(s || '{}'); asked.push(b); res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ...answer(b), model: 'mock' })); });
  });
  await new Promise((r) => mock.listen(8782, '127.0.0.1', r));
  const server = await serve(8781); const w = await launch();
  try {
    await w.set('waylo_server', 'http://127.0.0.1:8782'); await w.set('waylo_ai_force', true);
    const page = await w.browser.newPage();
    await page.setViewport({ width: 1200, height: 800 });
    const mk = (kind, target, text) => ({ kind, target: target || null, text: text || target, caution: false });
    const base = { active: true, done: false, checks: [], startedAt: Date.now(), url: null, info: { title: '열차에 두고 내린 물건 찾기' } };
    // 1) 글자가 안 겹쳐 자체 모델이 못 찾는 단계: 서버의 답을 받아 그 메뉴를 가리킨다
    await w.setState({ ...base, current: 0, steps: [mk('click', '분실물 신고', '열차에 두고 내린 물건을 신고한다'), mk('manual', null, '끝')] });
    await page.goto(URL);
    const tip = await until(async () => (await tips(page)).find((t) => /유실물 센터/.test(t)), 6000);
    check('못 찾을 때: 서버가 고른 메뉴를 가리킴', !!tip && /AI가 고름/.test(tip), await tips(page));
    check('보낸 것: 단계 문구·하려는 일·상위 메뉴가 들어 있음', asked.length >= 1 && /분실물 신고/.test(asked[0].step) && /두고 내린/.test(asked[0].goal) && asked[0].cands.some((c) => c.label === '유실물 센터' && c.parents.includes('고객서비스')), asked[0]);
    check('보낸 것: 사람 이름이 든 항목은 빠짐', asked.length >= 1 && !asked[0].cands.some((c) => /홍길동/.test(c.label)), asked[0] && asked[0].cands.map((c) => c.label));
    await sleep(2500);
    check('같은 화면·같은 단계는 한 번만 물음', asked.length === 1, asked.length);
    await page.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.textContent === '유실물 센터').click());
    check('가리킨 메뉴를 누르면 다음 단계로', await until(async () => (await w.getState()).current === 1, 3000), (await w.getState()).current);
    // 2) 서버도 "없음"이라고 하면 아무것도 가리키지 않는다
    answer = () => ({ index: -1, sure: false });
    await w.setState({ ...base, startedAt: Date.now() + 1, info: { title: '주차 요금 정산' }, current: 0, steps: [mk('click', '주차 요금 정산'), mk('manual', null, '끝')] });
    await page.goto(URL + '?b');
    await until(() => asked.length >= 2, 5000); await sleep(800);
    check('서버도 없다고 하면 가리키지 않음', asked.length === 2 && !(await tips(page)).some((t) => /AI가 고름/.test(t)), await tips(page));
    // 2-1) 서버가 "없음"과 함께 설명과 대신 쓸 항목을 주면: 그 항목을 후보로 보여 주고 패널에 설명을 적는다
    const panel = await w.browser.newPage();
    await panel.goto(`chrome-extension://${w.extId}/sidepanel.html`);
    await page.bringToFront();
    answer = (b) => ({ index: -1, sure: false, alt: b.cands.findIndex((c) => c.label === '고객의 소리'), note: '주차 요금은 역 주차장 운영사에서 정산합니다. 문의는 고객의 소리로 할 수 있습니다.' });
    await w.setState({ ...base, startedAt: Date.now() + 5, info: { title: '주차 요금 환불' }, current: 0, steps: [mk('click', '주차 요금 환불'), mk('manual', null, '끝')] });
    await page.goto(URL + '?b2');
    const t21 = await until(async () => (await tips(page)).find((t) => /고객의 소리/.test(t) && /AI가 고름/.test(t)), 6000);
    check('없음 + 대신 쓸 항목: 후보로 보여 줌(확정하지 않음)', !!t21 && /후보/.test(t21), await tips(page));
    const note = await until(() => panel.evaluate(() => { const e = document.getElementById('ainote'); return e ? e.textContent : ''; }), 4000);
    check('없음: 패널에 AI 설명이 보임', /운영사에서 정산/.test(note || ''), note);
    await panel.close(); asked.length = 2;
    // 3) 자체 모델이 확신하는 단계는 묻지 않는다
    await w.setState({ ...base, startedAt: Date.now() + 2, current: 0, steps: [mk('click', '고객의 소리'), mk('manual', null, '끝')] });
    await page.goto(URL + '?c');
    const t3 = await until(async () => (await tips(page)).find((t) => /고객의 소리/.test(t)), 5000); await sleep(1500);
    check('확신하는 단계는 묻지 않음', !!t3 && asked.length === 2, { tips: await tips(page), asked: asked.length });
  } finally { await w.browser.close(); server.close(); mock.close(); }
  console.log(fail ? `실패 ${fail}건` : '모두 통과'); process.exit(fail ? 1 : 0);
})();
