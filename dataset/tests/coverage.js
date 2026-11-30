// 실제 사이트에서 "안내문 문구 -> 화면의 메뉴"가 얼마나 맞는지 잰다. 로그인 없이 첫 화면만 연다.
//   node tests/coverage.js --dump   사이트별 클릭 요소 라벨을 data/labels/에 저장 (과제 정의·학습 데이터용)
//   node tests/coverage.js          tests/tasks.json의 과제를 돌려 결과표를 data/coverage.json에 저장
const fs = require('fs');
const path = require('path');
const { launch, sleep, ROOT } = require('./harness.js');

const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, 'tasks.json'), 'utf8'));
const dump = process.argv.includes('--dump');
const SEL = 'a[href],button,input[type=button],input[type=submit],input[type=image],[role=button],[role=link],[role=menuitem],[role=tab],[onclick],summary,area[href]';

async function labelsOf(page) {
  const all = [];
  for (const f of page.frames()) {
    try {
      all.push(...await f.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => {
        const t = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim();
        const r = el.getBoundingClientRect();
        return { label: t, visible: r.width > 0 && r.height > 0 };
      }).filter((x) => x.label.length >= 1 && x.label.length <= 40), SEL));
    } catch (e) { /* 접근 불가 프레임 */ }
  }
  return all;
}

(async () => {
  const w = await launch();
  const rows = [];
  try {
    for (const site of tasks) {
      const page = await w.browser.newPage();
      await page.setUserAgent((await w.browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
      await w.setState({ active: false });
      let loaded = true;
      try {
        await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(7000);
      } catch (e) { loaded = false; }
      if (dump) {
        const labels = loaded ? await labelsOf(page) : [];
        const dir = path.join(ROOT, 'data', 'labels');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, site.name + '.json'), JSON.stringify({ url: site.url, frames: page.frames().length, labels }, null, 1));
        console.log(`${site.name}: ${loaded ? labels.length + '개 라벨, 프레임 ' + page.frames().length + '개' : '열기 실패'}`);
      } else {
        for (const t of site.tasks) {
          let r = null;
          if (loaded) {
            await w.setState({ active: true, done: false, current: 0, steps: [{ id: 0, kind: 'click', target: t.target, text: t.target }], startedAt: Date.now() });
            await sleep(1500);
            r = await w.bestReport(0);
            await w.setState({ active: false });
            await sleep(200);
          }
          const got = r && r.picks.length ? r.picks.map((p) => p.label) : [];
          const want = new RegExp(t.expect);
          const top1 = got.length > 0 && want.test(got[0]);
          const inPicks = got.some((g) => want.test(g));
          const outcome = !loaded ? '열기 실패' : top1 && r.tier === 'high' ? '정답(확신)' : top1 ? '정답(후보 1순위)' : inPicks ? '후보 안에 있음' : r && r.tier === 'high' ? '오안내' : got.length ? '틀린 후보' : '못 찾음';
          rows.push({ site: site.name, target: t.target, expect: t.expect, tier: r ? r.tier : null, score: r ? +r.score.toFixed(2) : 0, picks: got, outcome, model: r ? r.model : null });
          console.log(`${site.name} | ${t.target} -> ${got[0] || '(없음)'} [${r ? r.tier : '-'} ${r ? r.score.toFixed(2) : ''}] ${outcome}`);
        }
      }
      await page.close();
    }
  } finally {
    await w.browser.close();
  }
  if (!dump) {
    const count = (o) => rows.filter((r) => r.outcome === o).length;
    const summary = { total: rows.length };
    for (const o of ['정답(확신)', '정답(후보 1순위)', '후보 안에 있음', '틀린 후보', '못 찾음', '오안내', '열기 실패']) summary[o] = count(o);
    fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'data', 'coverage.json'), JSON.stringify({ at: new Date().toISOString(), summary, rows }, null, 1));
    console.log('\n' + JSON.stringify(summary));
  }
})();
