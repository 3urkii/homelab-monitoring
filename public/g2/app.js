// Even Realities G2 plugin: shows homelab dashboard pages on the glasses.
//
// Runs inside the Even app's WebView on the phone. The phone fetches
// /api/g2/pages from the dashboard and pushes text to one full-screen text
// container on the glasses.
//
// Glasses controls (temple touchpad or ring):
//   swipe forward / back  next / previous page
//   tap                   refresh now
//   double tap            close the plugin

import {
  waitForEvenAppBridge,
  OsEventTypeList,
  StartUpPageCreateResult,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
} from './even_hub_sdk.js';
import { API_BASE } from './config.js';

const REFRESH_MS = 15_000;
const CONTAINER = { containerID: 1, containerName: 'dash' };
const $ = (id) => document.getElementById(id);

let bridge = null;
let data = null;       // last /api/g2/pages response
let pageIndex = 0;
let lastError = null;
let shownText = '';
let timer = null;
let pushChain = Promise.resolve();
let upgradeLogs = 0;

// On-phone diagnostics: the glasses give no feedback when a call is rejected.
function log(msg) {
  const el = $('log');
  const line = document.createElement('div');
  line.textContent = `${new Date().toLocaleTimeString()} ${msg}`;
  el.prepend(line);
  while (el.childElementCount > 40) el.lastChild.remove();
}

function ago(iso) {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

function compose() {
  if (!data) return lastError ? `HOMELAB\n\ncannot reach dashboard\n${lastError}` : 'HOMELAB\n\nloading...';
  const pages = data.pages;
  pageIndex = Math.min(pageIndex, pages.length - 1);
  const page = pages[pageIndex];
  const footer = `${pageIndex + 1}/${pages.length}  ${lastError ? 'STALE ' : ''}${ago(data.lastPoll)}`;
  return [page.title, ...page.lines, footer].join('\n');
}

function render() {
  const text = compose();
  $('mirror').textContent = text;
  if (!bridge || text === shownText) return;
  shownText = text;
  // Serialize bridge calls so a fast swipe can't reorder updates.
  pushChain = pushChain
    .then(() => bridge.textContainerUpgrade(new TextContainerUpgrade({ ...CONTAINER, content: text })))
    .then((ok) => {
      if (!ok || upgradeLogs < 3) { upgradeLogs++; log(`text update: ${ok ? 'ok' : 'REJECTED'}`); }
    })
    .catch((err) => log(`text update error: ${err.message}`));
}

async function refresh() {
  try {
    const res = await fetch(`${API_BASE}/api/g2/pages`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    lastError = null;
  } catch (err) {
    lastError = err.message;
  }
  $('status').textContent = lastError ? `error: ${lastError}` : `updated ${new Date().toLocaleTimeString()}`;
  render();
}

function startTimer() {
  stopTimer();
  timer = setInterval(refresh, REFRESH_MS);
}

function stopTimer() {
  if (timer) { clearInterval(timer); timer = null; }
}

function step(delta) {
  if (!data) return;
  const n = data.pages.length;
  pageIndex = (pageIndex + delta + n) % n;
  render();
}

function onHubEvent(event) {
  const e = event.textEvent ?? event.sysEvent;
  if (!e) return;
  log(`event: ${event.textEvent ? 'text' : 'sys'} type=${e.eventType ?? 'none(click)'}`);
  // CLICK_EVENT is 0, and the host can omit a zero-valued field entirely.
  const type = e.eventType ?? OsEventTypeList.CLICK_EVENT;
  switch (type) {
    case OsEventTypeList.SCROLL_BOTTOM_EVENT: step(1); break;
    case OsEventTypeList.SCROLL_TOP_EVENT: step(-1); break;
    case OsEventTypeList.CLICK_EVENT: refresh(); break;
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      stopTimer();
      bridge.shutDownPageContainer(0);
      break;
    case OsEventTypeList.FOREGROUND_ENTER_EVENT: refresh(); startTimer(); break;
    case OsEventTypeList.FOREGROUND_EXIT_EVENT:
    case OsEventTypeList.SYSTEM_EXIT_EVENT:
    case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      stopTimer();
      break;
  }
}

async function main() {
  // Phone-side buttons mirror the glasses gestures (also handy in a desktop browser).
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('refresh').onclick = () => refresh();

  refresh();
  startTimer();

  log('waiting for Even app bridge...');
  bridge = await waitForEvenAppBridge();
  log('bridge ready');
  bridge.onEvenHubEvent(onHubEvent);
  bridge.onLaunchSource((src) => log(`launched from: ${src}`));
  bridge.onDeviceStatusChanged((st) => log(`glasses status: ${JSON.stringify(st)}`));
  try {
    const dev = await bridge.getDeviceInfo();
    log(`device: ${dev ? JSON.stringify(dev) : 'none (glasses not connected to the app?)'}`);
  } catch (err) {
    log(`device info error: ${err.message}`);
  }

  const content = compose();
  const textObject = [new TextContainerProperty({
    ...CONTAINER,
    xPosition: 0,
    yPosition: 0,
    width: 576,
    height: 288,
    borderWidth: 0,
    borderColor: 2,
    paddingLength: 4,
    isEventCapture: 1,
    content,
  })];
  const result = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer({ containerTotalNum: 1, textObject }));
  const names = ['success', 'invalid', 'oversize', 'outOfMemory'];
  log(`create page: ${names[result] ?? result}`);
  let shown = result === StartUpPageCreateResult.success;
  if (!shown) {
    // Already created (e.g. the WebView reloaded): rebuild instead.
    shown = await bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: 1, textObject }));
    log(`rebuild page: ${shown ? 'ok' : 'FAILED'}`);
  }
  shownText = content;
  $('bridge').textContent = shown ? 'glasses page created' : 'glasses page FAILED (see log)';
  render();
}

main().catch((err) => {
  $('bridge').textContent = `glasses bridge unavailable: ${err.message}`;
  log(`error: ${err.message}`);
});
