// WAYLO_SERVER=http://… WAYLO_KEY=… node tests/live_send.js
// 실제로 배포한 수집 서버로 확장이 기록을 보내는지 확인한다. 연습용 포털에서 두 번 맞게 누르고, 서버의 쌍 개수가 늘었는지 본다.
const parser = require('../extension/lib/parser.js');
const { serve, launch, tips, until } = require('./harness.js');

const SERVER = process.env.WAYLO_SERVER, KEY = process.env.WAYLO_KEY || '';
const health = () => fetch(SERVER + '/v1/health').then((r) => r.json());

(async () => {
  if (!SERVER) { console.log('WAYLO_SERVER가 필요합니다'); process.exit(2); }
  const before = (await health()).pairs;
  const server = await serve(8768);
  const w = await launch();
  let ok = false;
  try {
    const { steps } = parser.parse('① 통합포털 로그인\n② 학생지원 > 장학금 신청 메뉴 클릭');
    await w.setCfg({ share: true, server: SERVER, key: KEY });
    await w.setState({ active: true, done: false, current: 0, steps, startedAt: Date.now() });
    const page = await w.browser.newPage();
    await page.goto('http://127.0.0.1:8768/practice/index.html');
    await until(async () => (await tips(page)).length > 0, 8000);
    await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    await until(async () => (await w.getState()).current === 1);
    await until(async () => (await tips(page)).some((t) => t.includes('학생지원')), 8000);
    await page.evaluate(() => [...document.querySelectorAll('li.menu > a')].find((a) => a.textContent === '학생지원').click());
    await until(async () => (await w.getState()).current === 2);
    const after = await until(async () => { const n = (await health()).pairs; return n >= before + 2 ? n : null; }, 15000);
    ok = !!after;
    console.log(`서버의 쌍 개수: ${before} -> ${after == null ? (await health()).pairs : after}`);
  } finally {
    await w.browser.close();
    server.close();
  }
  console.log(ok ? '확장 -> 서버 -> DB 전송 확인' : '실패: 서버에 기록이 도착하지 않음');
  process.exit(ok ? 0 : 1);
})();
