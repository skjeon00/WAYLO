// 실제 확장을 Chrome for Testing에 올려서 구동하는 공용 도구 (e2e.js, coverage.js가 쓴다).
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };

function serve(port) {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

async function launch() {
  const browser = await puppeteer.launch({ headless: true, pipe: true, enableExtensions: [EXT], defaultViewport: { width: 1280, height: 800 } });
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'), { timeout: 15000 });
  const worker = await target.worker();
  const extId = new URL(target.url()).host;
  await worker.evaluate(() => chrome.storage.local.set({ waylo_cfg: { llm: false } }));   // AI 분석은 기본 켜짐이라, 테스트에서는 꺼 두고 필요한 테스트만 켠다
  const api = {
    browser, extId,
    setState: (s) => worker.evaluate((v) => chrome.storage.local.set({ waylo_state: v }), s),
    setCfg: (c) => worker.evaluate((v) => chrome.storage.local.set({ waylo_cfg: v }), c),
    set: (k, v) => worker.evaluate((key, val) => chrome.storage.local.set({ [key]: val }), k, v),
    get: (k) => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], k),
    getState: () => worker.evaluate(async () => (await chrome.storage.local.get('waylo_state')).waylo_state),
    getLog: () => worker.evaluate(async () => (await chrome.storage.local.get('waylo_log')).waylo_log || []),
    // background가 모은 프레임별 보고 중, 주어진 단계에서 점수가 가장 높은 것
    bestReport: (step) => worker.evaluate((st) => {
      let best = null;
      for (const t of tabs.values()) for (const r of t.frames.values()) if (r.step === st && (!best || r.score > best.score)) best = r;
      return best;
    }, step),
  };
  return api;
}

// 페이지의 모든 프레임에서 지금 화면에 떠 있는 안내 박스의 문구를 모은다.
async function tips(page) {
  const out = [];
  for (const f of page.frames()) {
    try {
      out.push(...await f.evaluate(() => {
        const h = document.querySelector('waylo-overlay');
        if (!h || h.style.display === 'none') return [];
        return [...h.shadowRoot.querySelectorAll('.tip')].filter((t) => t.style.display !== 'none').map((t) => t.dataset.full || t.textContent);
      }));
    } catch (e) { /* 프레임이 사라짐 */ }
  }
  return out;
}

async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { serve, launch, tips, until, sleep, ROOT };
