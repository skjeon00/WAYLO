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

chrome.tabs.onRemoved.addListener((id) => tabs.delete(id));

// ---------- 기록 보내기 (사용자가 사이드패널에서 켰을 때만) ----------
// 보내는 항목은 아래 FIELDS가 전부다. 잘못 누른 요소의 글자(clicked)는 기기에만 남기고 보내지 않는다.
const CFG = 'waylo_cfg', LOG = 'waylo_log', SENT = 'waylo_sent', CLIENT = 'waylo_client';
const FIELDS = ['t', 'type', 'step', 'tier', 'rank', 'score', 'host', 'target', 'label'];
let sending = false;

async function flush() {
  if (sending) return;
  sending = true;
  try {
    const r = await chrome.storage.local.get([CFG, LOG, SENT, CLIENT]);
    const cfg = r[CFG];
    if (!cfg || !cfg.share || !/^https?:\/\//.test(cfg.server || '')) return;
    const sentT = r[SENT] || 0;
    const fresh = (r[LOG] || []).filter((e) => e.t > sentT).slice(0, 100);
    if (!fresh.length) return;
    let client = r[CLIENT];
    if (!client) { client = crypto.randomUUID(); await chrome.storage.local.set({ [CLIENT]: client }); }
    const events = fresh.map((e) => {
      const o = {};
      for (const k of FIELDS) if (e[k] !== undefined) o[k] = e[k];
      if (e.type === 'manual_move' || e.type === 'skip') o.extra = `${e.from}->${e.to}`;
      return o;
    });
    const res = await fetch(cfg.server.replace(/\/+$/, '') + '/v1/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Waylo-Key': cfg.key || '' },
      body: JSON.stringify({ client_id: client, events }),
    });
    if (res.ok) await chrome.storage.local.set({ [SENT]: fresh[fresh.length - 1].t });
  } catch (e) { /* 서버가 꺼져 있으면 다음 기회에 다시 보낸다 */ } finally {
    sending = false;
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes[LOG] || changes[CFG])) flush();
});
