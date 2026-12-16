const test = require('node:test');
const assert = require('node:assert/strict');
const { makeInstance, setupModules, buildNav, buildToday, buildBrief } = require('../lib/registry.js');
const { isAllowed } = require('../lib/access.js');
const MODULES = require('../lib/modules/index.js');

function req({ email, query = {} } = {}) {
  return { query, get: (h) => (h.toLowerCase() === 'cf-access-authenticated-user-email' ? email : undefined) };
}

const def = (id, area, extra = {}) => ({ id, title: id, area, enabled: () => true, setup: () => ({}), ...extra });

test('isAllowed: LAN requests pass, Cloudflare Access users only if listed', () => {
  assert.equal(isAllowed(req(), []), true);
  assert.equal(isAllowed(req({ email: 'me@example.com' }), ['Me@Example.com']), true);
  assert.equal(isAllowed(req({ email: 'other@example.com' }), ['me@example.com']), false);
});

test('makeInstance rejects unknown areas and fills nav labels from the title', () => {
  assert.throws(() => makeInstance(def('x', 'garage')), /unknown area/);
  const m = makeInstance(def('lights', 'home'), { nav: [{ href: '/lights' }] });
  assert.deepEqual(m.nav, [{ href: '/lights', label: 'lights', external: false }]);
});

test('setupModules skips disabled modules and passes ctx to setup', () => {
  const seen = [];
  const defs = [
    def('a', 'home', { setup: (ctx) => { seen.push(ctx.config.x); return {}; } }),
    def('b', 'lab', { enabled: () => false, setup: () => { throw new Error('must not run'); } }),
  ];
  const out = setupModules(defs, { config: { x: 1 } });
  assert.deepEqual(out.map((m) => m.id), ['a']);
  assert.deepEqual(seen, [1]);
});

test('buildNav groups by area in area order and hides personal modules from other users', () => {
  const instances = [
    makeInstance(def('monitoring', 'lab'), { nav: [{ href: '/monitoring' }] }),
    makeInstance(def('lights', 'home'), { nav: [{ href: '/lights' }] }),
    makeInstance(def('oura', 'me'), { nav: [{ href: '/oura' }], access: ['me@example.com'] }),
    makeInstance(def('tv', 'home')), // no page: not in the nav
  ];
  const lan = buildNav(instances, req());
  assert.deepEqual(lan.areas.map((a) => a.id), ['me', 'home', 'lab']);
  assert.deepEqual(lan.areas[1].items.map((i) => i.id), ['lights']);
  const stranger = buildNav(instances, req({ email: 'other@example.com' }));
  assert.deepEqual(stranger.areas.map((a) => a.id), ['home', 'lab']);
});

test('buildToday runs glances, survives failures and slow modules, and gates personal cards', async () => {
  const instances = [
    makeInstance(def('ok', 'home'), { nav: [{ href: '/ok' }], glance: () => ({ status: 'up', lines: [['fine']] }) }),
    makeInstance(def('boom', 'home'), { glance: () => { throw new Error('kaput'); } }),
    makeInstance(def('slow', 'lab'), { glance: () => new Promise((r) => setTimeout(() => r({ status: 'up' }), 200)) }),
    makeInstance(def('none', 'lab'), { glance: () => null }),
    makeInstance(def('weird', 'learn'), { glance: async () => ({ status: 'sparkly' }) }),
    makeInstance(def('mine', 'me'), { glance: () => ({ status: 'up' }), access: ['me@example.com'] }),
  ];
  const today = await buildToday(instances, req(), { timeoutMs: 50 });
  const cards = Object.fromEntries(today.areas.flatMap((a) => a.cards).map((c) => [c.id, c]));
  assert.equal(cards.ok.href, '/ok');
  assert.equal(cards.ok.status, 'up');
  assert.equal(cards.boom.status, 'down');
  assert.equal(cards.boom.foot, 'kaput');
  assert.equal(cards.slow.status, 'down');
  assert.equal(cards.slow.foot, 'timed out');
  assert.equal(cards.none, undefined);
  assert.equal(cards.weird.status, 'idle');
  assert.deepEqual(cards.weird.lines, []);
  assert.ok(cards.mine);
  const stranger = await buildToday(instances, req({ email: 'x@example.com' }), { timeoutMs: 50 });
  assert.equal(stranger.areas.find((a) => a.id === 'me'), undefined);
});

test('buildBrief runs briefs, survives failures and slow modules, and gates personal data', async () => {
  const instances = [
    makeInstance(def('ok', 'home'), { brief: () => ({ n: 1 }) }),
    makeInstance(def('boom', 'home'), { brief: () => { throw new Error('kaput'); } }),
    makeInstance(def('slow', 'lab'), { brief: () => new Promise((r) => setTimeout(() => r({ late: true }), 200)) }),
    makeInstance(def('none', 'lab'), { brief: () => null }),
    makeInstance(def('noBrief', 'lab'), { glance: () => ({ status: 'up' }) }),
    makeInstance(def('mine', 'me'), { brief: () => ({ x: 1 }), access: ['me@example.com'] }),
  ];
  const brief = await buildBrief(instances, req(), { timeoutMs: 50 });
  assert.equal(typeof brief.generatedAt, 'number');
  assert.deepEqual(brief.modules.ok, { n: 1 });
  assert.deepEqual(brief.modules.boom, { error: 'kaput' });
  assert.deepEqual(brief.modules.slow, { error: 'timed out' });
  assert.equal('none' in brief.modules, false);
  assert.equal('noBrief' in brief.modules, false);
  assert.deepEqual(brief.modules.mine, { x: 1 });
  const stranger = await buildBrief(instances, req({ email: 'x@example.com' }), { timeoutMs: 50 });
  assert.equal('mine' in stranger.modules, false);
});

test('buildBrief carries the owner name, trimmed, or null', async () => {
  const instances = [makeInstance(def('ok', 'home'), { brief: () => ({ n: 1 }) })];
  assert.equal((await buildBrief(instances, req(), { ownerName: ' burkii ' })).owner, 'burkii');
  assert.equal((await buildBrief(instances, req())).owner, null);
  assert.equal((await buildBrief(instances, req(), { ownerName: '  ' })).owner, null);
});

test('buildBrief greets only viewers allowed to see personal data by name', async () => {
  const instances = [
    makeInstance(def('ok', 'home'), { brief: () => ({ n: 1 }) }),
    makeInstance(def('mine', 'me'), { brief: () => ({ x: 1 }), access: ['me@example.com'] }),
  ];
  assert.equal((await buildBrief(instances, req({ email: 'me@example.com' }), { ownerName: 'burkii' })).owner, 'burkii');
  assert.equal((await buildBrief(instances, req({ email: 'x@example.com' }), { ownerName: 'burkii' })).owner, null);
});

test('every module has a unique id, a known area and a title', () => {
  const ids = new Set();
  for (const m of MODULES) {
    assert.ok(!ids.has(m.id), `duplicate module id ${m.id}`);
    ids.add(m.id);
    assert.doesNotThrow(() => makeInstance(m), m.id);
    assert.equal(typeof m.enabled, 'function');
    assert.equal(typeof m.setup, 'function');
  }
});
