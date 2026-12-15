// 프레임(iframe 포함)들이 보낸 보고를 탭 단위로 모아서
// 1) 가장 잘 찾은 프레임만 박스를 띄우게 하고  2) 길을 앞질러 갔으면 단계를 보정한다.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

const KEY = 'waylo_state';
const tabs = new Map(); // tabId -> { topDoc, frames: Map(frameId -> report), timer }

// 길 벗어남 감지 (FR-10): 안내한 곳이 아닌 것을 누른 직후에 화면이 바뀌면 벗어난 것으로 본다.
// 메뉴만 펼친 경우처럼 화면이 그대로면 벗어난 게 아니다.
const OFF_WINDOW = 6000;
async function onNav(t) {
  const miss = t.miss;
  if (!miss || Date.now() - miss.at > OFF_WINDOW) return;
  t.miss = null;
  const { [KEY]: state } = await chrome.storage.local.get(KEY);
  if (!state || !state.active || state.done || state.current !== miss.step || state.off) return;
  await chrome.storage.local.set({ [KEY]: { ...state, off: { step: miss.step, clicked: miss.clicked, at: Date.now() } } });
}

// 사이드패널에서 단계를 눌렀을 때: 안내 중인 탭을 그 단계의 화면으로 보낸다.
async function jump(url, from) {
  let id = null, last = 0;
  for (const [tabId, t] of tabs) if (tabId !== from && (t.last || 0) > last) { last = t.last; id = tabId; }
  if (id === null) {   // 백그라운드가 다시 시작돼 기억이 없으면 지금 보고 있는 탭으로
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;
    id = tab.id;
  }
  chrome.tabs.sendMessage(id, { type: 'waylo_goto', url }, { frameId: 0 }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === 'waylo_jump') { jump(msg.url, sender.tab ? sender.tab.id : null); return; }
  if (!sender.tab) return;
  const id = sender.tab.id;
  const t = tabs.get(id) || { frames: new Map() };
  tabs.set(id, t);
  t.last = Date.now();
  if (msg.type === 'waylo_miss') { t.miss = { step: msg.step, clicked: msg.clicked, at: Date.now() }; return; }
  if (msg.type === 'waylo_nav') { onNav(t); return; }
  if (msg.type !== 'waylo_report') return;
  if (msg.isTop && t.topDoc !== msg.docId) { t.topDoc = msg.docId; t.frames.clear(); }
  t.frames.set(sender.frameId, msg);

  const cur = [...t.frames.values()].filter((r) => r.step === msg.step);
  const best = Math.max(0, ...cur.map((r) => r.score));
  chrome.tabs.sendMessage(id, { type: 'waylo_best', step: msg.step, best }).catch(() => {});

  clearTimeout(t.timer);
  t.timer = setTimeout(async () => {
    const now = [...t.frames.values()].filter((r) => r.step === msg.step);
    if (now.some((r) => r.tier !== 'none')) return;
    const aheads = now.map((r) => r.ahead).filter((a) => a != null);
    if (!aheads.length) return;
    const { [KEY]: state } = await chrome.storage.local.get(KEY);
    if (!state || !state.active || state.current !== msg.step) return;
    const next = { ...state, current: Math.min(...aheads) };
    delete next.off;
    await chrome.storage.local.set({ [KEY]: next });
  }, 500);
});

// 화면에서 확신하지 못한 단계를 Waylo 서버(/v1/pick)에 묻는다. 화면(콘텐츠 스크립트)은 https 사이트 안이라 서버를 직접 부를 수 없어 여기서 부른다.
importScripts('config.js');
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'waylo_pick') return;
  (async () => {
    const { waylo_server: last } = await chrome.storage.local.get('waylo_server');
    for (const base of [...new Set([last, Waylo.config.server].filter(Boolean))]) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch(String(base).replace(/\/+$/, '') + '/v1/pick', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg.body) });
        if (r.ok) { sendResponse(await r.json()); return; }
        if (r.status === 429 || r.status === 400) break;
      } catch (e) { /* 다음 주소로 */ } finally { clearTimeout(timer); }
    }
    sendResponse(null);
  })().catch(() => sendResponse(null));
  return true;   // 답을 나중에 보낸다
});

chrome.tabs.onRemoved.addListener((id) => tabs.delete(id));

