// Me: Oura ring sleep and activity, pushed from the Mac. Personal data: gated (lib/access.js).
const path = require('node:path');
const { OuraStore, registerOuraRoutes } = require('../oura.js');
const { requestDay, addDays } = require('../day.js');

function hm(min) {
  if (typeof min !== 'number') return '—';
  const h = Math.floor(min / 60);
  return `${h}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;
}

// Today card: the night that ended this morning (or the latest one, marked as old), and steps.
function ouraGlance(nights, activity, day) {
  const night = nights[nights.length - 1] || null;
  if (!night) return { status: 'idle', lines: [[{ dim: 'no nights synced yet' }]] };
  const fresh = night.ymd === day || night.ymd === addDays(day, -1);
  const lines = [
    [{ strong: hm(night.asleepMin) }, ' asleep', night.efficiency != null ? ` · ${night.efficiency}% efficient` : ''],
    ['hrv ', { strong: night.hrv ?? '—' }, ' ms · rhr ', { strong: night.rhr ?? '—' }],
  ];
  const steps = activity.find((a) => a.ymd === day);
  if (steps?.steps != null) lines.push([{ strong: steps.steps.toLocaleString('en-US') }, ' steps today']);
  return {
    status: fresh ? 'up' : 'degraded',
    hero: { value: hm(night.asleepMin), label: 'asleep' },
    lines,
    foot: fresh ? `night of ${night.ymd}` : `last night synced ${night.ymd}`,
  };
}

// Daily brief: the latest night (with its Sleep Score / Readiness estimates), whether it is last night, and its HRV against the median of
// up to 7 nights before it (needs at least 3 of them).
function ouraBrief(nights, day) {
  const night = nights[nights.length - 1] || null;
  if (!night) return { night: null, fresh: false, hrvDelta: null };
  const prior = nights.slice(-8, -1).map((n) => n.hrv).filter((v) => typeof v === 'number').sort((a, b) => a - b);
  let hrvDelta = null;
  if (typeof night.hrv === 'number' && prior.length >= 3) {
    const mid = prior.length >> 1;
    const median = prior.length % 2 ? prior[mid] : (prior[mid - 1] + prior[mid]) / 2;
    hrvDelta = Math.round(night.hrv - median);
  }
  const { ymd, startUnix, endUnix, asleepMin, efficiency, hrv, rhr } = night;
  return {
    night: { ymd, startUnix, endUnix, asleepMin, efficiency, hrv, rhr, sleepScore: night.sleepScore ?? null, readiness: night.readiness ?? null },
    fresh: night.ymd === day || night.ymd === addDays(day, -1),
    hrvDelta,
  };
}

module.exports = {
  id: 'oura',
  title: 'sleep',
  area: 'me',
  enabled: (config) => !!config.oura,
  ouraGlance,
  ouraBrief,

  setup({ app, config, rootDir }) {
    // Page lives in private/, not public/, so it is only served through the gated route.
    const store = new OuraStore(config.oura);
    registerOuraRoutes(app, store, {
      cfAccessEmails: config.oura.cfAccessEmails,
      pagePath: path.join(rootDir, 'private', 'oura.html'),
    });
    return {
      nav: [{ href: '/oura', label: 'sleep' }],
      access: config.oura.cfAccessEmails || [],
      glance: (req) => {
        try {
          return ouraGlance(store.nights(), store.activity(), requestDay(req));
        } catch (err) {
          if (err.code === 'ENOENT') return { status: 'idle', lines: [[{ dim: 'no Oura data pushed yet' }]] };
          throw err;
        }
      },
      brief: (req) => {
        try {
          return ouraBrief(store.nights(), requestDay(req));
        } catch (err) {
          if (err.code === 'ENOENT') return ouraBrief([], requestDay(req));
          throw err;
        }
      },
    };
  },
};
