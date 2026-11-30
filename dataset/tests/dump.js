// node tests/dump.js — tests/sites.json의 사이트 첫 화면에서 클릭 요소 라벨을 모아 data/labels/에 저장한다.
// 로그인하지 않고, 사이트당 한 번만 연다. 이미 받은 사이트는 건너뛴다(--force로 다시 받기).
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'data', 'labels');
const SEL = 'a[href],button,input[type=button],input[type=submit],input[type=image],[role=button],[role=link],[role=menuitem],[role=tab],[onclick],summary,area[href]';
const { sites } = JSON.parse(fs.readFileSync(path.join(__dirname, 'sites.json'), 'utf8'));
const force = process.argv.includes('--force');

async function one(browser, site) {
  const page = await browser.newPage();
  await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
  let labels = [];
  try {
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 5000));
    for (const f of page.frames()) {
      try {
        labels.push(...await f.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => {
          const t = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim();
          const r = el.getBoundingClientRect();
          return { label: t, visible: r.width > 0 && r.height > 0 };
        }).filter((x) => x.label.length >= 1 && x.label.length <= 40), SEL));
      } catch (e) { /* 접근 불가 프레임 */ }
    }
  } catch (e) { /* 열기 실패 */ }
  await page.close().catch(() => {});
  fs.writeFileSync(path.join(DIR, site.name + '.json'), JSON.stringify({ url: site.url, split: site.split, labels }, null, 1));
  console.log(`${site.name} [${site.split}]: ${labels.length}`);
}

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const todo = sites.filter((s) => force || !fs.existsSync(path.join(DIR, s.name + '.json')) || s.split !== 'dev');
  const browser = await puppeteer.launch({ headless: true, defaultViewport: { width: 1280, height: 800 } });
  let i = 0;
  const workers = Array.from({ length: 4 }, async () => { while (i < todo.length) await one(browser, todo[i++]); });
  await Promise.all(workers);
  await browser.close();
})();
