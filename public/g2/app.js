// Even Realities G2 plugin: shows the dashboard's daily brief and homelab pages
// on the glasses.
//
// Runs inside the Even app's WebView on the phone. The phone fetches
// /api/g2/brief (today: weather, sleep, agenda, in the phone's own day and time
// zone) and /api/g2/pages (homelab machines and alerts) from the dashboard, and
// pushes each page to the glasses as a title, a subtitle and a four-column
// table (see LAYOUT). Brief pages come first. Either source can fail on its own:
// its last pages stay, marked STALE.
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
import { API_BASE } from './api-base.js';

window.__g2Started = true;

const REFRESH_MS = 15_000;
const $ = (id) => document.getElementById(id);

// Glasses layout on the 576x288 display. Each table column is its own text
// container, so columns line up whatever the font. textColor is brightness 0-4.
// The title captures touchpad events (exactly one container may).
const TABLE_Y = 74;
const LAYOUT = [
  { key: 'title', x: 8,   y: 2,       w: 400, h: 34, color: 4, capture: 1 },
  { key: 'meta',  x: 412, y: 2,       w: 160, h: 34, color: 2 },
  { key: 'sub',   x: 8,   y: 36,      w: 560, h: 34, color: 2 },
  { key: 'col0',  x: 8,   y: TABLE_Y, w: 220, h: 288 - TABLE_Y, color: 4 },
  { key: 'col1',  x: 236, y: TABLE_Y, w: 106, h: 288 - TABLE_Y, color: 4 },
  { key: 'col2',  x: 350, y: TABLE_Y, w: 106, h: 288 - TABLE_Y, color: 4 },
  { key: 'col3',  x: 464, y: TABLE_Y, w: 108, h: 288 - TABLE_Y, color: 4 },
].map((c, i) => ({ ...c, id: i + 1, name: `hl-${c.key}` }));

let bridge = null;
// Last good response per source, and its latest error (null when the last fetch worked).
const sources = {
  brief: { pages: null, at: null, error: null },   // /api/g2/brief
  lab: { pages: null, at: null, error: null },     // /api/g2/pages; `at` is the last poll
};
let pageIndex = 0;
let shown = {};        // container key -> text last sent to the glasses
let timer = null;
let pushChain = Promise.resolve();
let upgradeLogs = 0;

// On-phone diagnostics: the glasses give no feedback when a call is rejected.
const log = (msg) => window.g2log(msg);

function ago(iso) {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

const clock = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Every page in order, each tagged with the source it came from.
function allPages() {
  return ['brief', 'lab'].flatMap((src) => (sources[src].pages ?? []).map((page) => ({ ...page, src })));
}

// The current page as { containerKey: text }. Empty text is sent as a space,
// which is how a text container is cleared.
function compose() {
  const out = { title: 'Today', meta: '', sub: '', col0: '', col1: '', col2: '', col3: '' };
  const pages = allPages();
  if (!pages.length) {
    const err = sources.brief.error ?? sources.lab.error;
    out.sub = err ? `cannot reach dashboard: ${err}` : 'loading...';
  } else {
    pageIndex = Math.min(pageIndex, pages.length - 1);
    const page = pages[pageIndex];
    const src = sources[page.src];
    out.title = page.title;
    out.meta = `${pageIndex + 1}/${pages.length}  ${src.error ? 'STALE' : page.src === 'brief' ? clock() : ago(src.at)}`;
    out.sub = page.subtitle ?? '';
    // A page with no column headers is a table without a header line.
    const n = page.columns.length || Math.max(0, ...page.rows.map((r) => r.length));
    for (let i = 0; i < Math.min(n, 4); i++) {
      const head = page.columns.length ? [page.columns[i] ?? ''] : [];
      out[`col${i}`] = [...head, ...page.rows.map((r) => r[i] ?? '')].join('\n');
    }
  }
  for (const k of Object.keys(out)) out[k] = out[k] || ' ';
  return out;
}

// Phone-side preview: the same boxes, scaled to the mirror's width.
function renderMirror(content) {
  const el = $('mirror');
  if (!el.childElementCount) {
    for (const c of LAYOUT) {
      const box = document.createElement('div');
      box.className = 'box';
      box.dataset.key = c.key;
      Object.assign(box.style, {
        left: `${(c.x / 576) * 100}%`, top: `${(c.y / 288) * 100}%`,
        width: `${(c.w / 576) * 100}%`, height: `${(c.h / 288) * 100}%`,
        opacity: String(0.35 + 0.65 * (c.color / 4)),
      });
      el.appendChild(box);
    }
  }
  for (const box of el.children) box.textContent = content[box.dataset.key];
}

function render() {
  const content = compose();
  renderMirror(content);
  if (!bridge) return;
  for (const c of LAYOUT) {
    const text = content[c.key];
    if (shown[c.key] === text) continue;
    shown[c.key] = text;
    // Serialize bridge calls so a fast swipe can't reorder updates.
    pushChain = pushChain
      .then(() => bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: c.id, containerName: c.name, content: text })))
      .then((ok) => {
        if (!ok || upgradeLogs < 3) { upgradeLogs++; log(`text update ${c.key}: ${ok ? 'ok' : 'REJECTED'}`); }
      })
      .catch((err) => log(`text update error: ${err.message}`));
  }
}

async function load(src, url, read) {
  const s = sources[src];
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    Object.assign(s, read(await res.json()), { error: null });
  } catch (err) {
    if (s.error !== err.message) log(`${src} fetch failed: ${err.message}`);
    s.error = err.message;
  }
}

async function refresh() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  await Promise.all([
    load('brief', `${API_BASE}/api/g2/brief?day=${localDay()}&tz=${encodeURIComponent(tz)}`,
      (d) => ({ pages: d.pages, at: d.generatedAt })),
    load('lab', `${API_BASE}/api/g2/pages`, (d) => ({ pages: d.pages, at: d.lastPoll })),
  ]);
  const errs = ['brief', 'lab'].filter((k) => sources[k].error).map((k) => `${k}: ${sources[k].error}`);
  $('status').textContent = errs.length ? `error: ${errs.join('; ')}` : `updated ${new Date().toLocaleTimeString()}`;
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
  const n = allPages().length;
  if (!n) return;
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

  // The origin to list in g2.briefCorsOrigin for an installed (.ehpk) build.
  log(`origin: ${location.origin}`);
  log('app.js started; waiting for Even app bridge...');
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
  const textObject = LAYOUT.map((c) => new TextContainerProperty({
    containerID: c.id,
    containerName: c.name,
    xPosition: c.x,
    yPosition: c.y,
    width: c.w,
    height: c.h,
    borderWidth: 0,
    paddingLength: 0,
    textColor: c.color,
    isEventCapture: c.capture ?? 0,
    content: content[c.key],
  }));
  const page = { containerTotalNum: textObject.length, textObject };
  const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page));
  const names = ['success', 'invalid', 'oversize', 'outOfMemory'];
  log(`create page: ${names[result] ?? result}`);
  let ok = result === StartUpPageCreateResult.success;
  if (!ok) {
    // Already created (e.g. the WebView reloaded): rebuild instead.
    ok = await bridge.rebuildPageContainer(new RebuildPageContainer(page));
    log(`rebuild page: ${ok ? 'ok' : 'FAILED'}`);
  }
  shown = { ...content };
  $('bridge').textContent = ok ? 'glasses page created' : 'glasses page FAILED (see log)';
  render();
}

main().catch((err) => {
  $('bridge').textContent = `glasses bridge unavailable: ${err.message}`;
  log(`error: ${err.message}`);
});
