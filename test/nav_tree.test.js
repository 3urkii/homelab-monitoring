const test = require('node:test');
const assert = require('node:assert/strict');
const NavTree = require('../public/nav-tree.js');

const nav = {
  areas: [
    { id: 'me', label: 'me', items: [
      { id: 'oura', title: 'sleep', href: '/oura', external: false },
      { id: 'fitness', title: 'fitness', href: '/fitness', external: false },
    ] },
    { id: 'home', label: 'home', items: [
      { id: 'lights', title: 'lights', href: '/lights', external: false },
      { id: 'chat', title: 'chat', href: '/chat', external: false },
    ] },
    { id: 'learn', label: 'learn', items: [
      { id: 'espanol', title: 'español', href: '/espanol', external: false },
    ] },
    { id: 'lab', label: 'lab', items: [
      { id: 'network', title: 'network', href: 'https://net.example', external: true },
      { id: 'monitoring', title: 'machines', href: '/monitoring', external: false },
      { id: 'minecraft', title: 'survival', href: '/plan/survival', external: false },
      { id: 'minecraft', title: 'creative', href: '/plan/creative', external: false },
    ] },
  ],
};
const lab = nav.areas[3];

test('treeRows: today row first, not current off Today', () => {
  const rows = NavTree.treeRows(nav, '/lights');
  assert.equal(rows[0].kind, 'today');
  assert.equal(rows[0].current, false);
});

test('treeRows: area and page prefixes draw the tree', () => {
  const rows = NavTree.treeRows(nav, '/lights');
  const areas = rows.filter((r) => r.kind === 'area');
  assert.deepEqual(areas.map((r) => r.prefix), ['├─ ', '├─ ', '├─ ', '└─ ']);
  const me = rows.filter((r) => r.kind === 'page' && r.areaId === 'me');
  assert.deepEqual(me.map((r) => r.prefix), ['│  ├─ ', '│  └─ ']);
  const labRows = rows.filter((r) => r.kind === 'page' && r.areaId === 'lab');
  assert.deepEqual(labRows.map((r) => r.prefix), ['   ├─ ', '   ├─ ', '   ├─ ', '   └─ ']);
});

test('treeRows: exactly the current page is current', () => {
  const rows = NavTree.treeRows(nav, '/lights');
  const cur = rows.filter((r) => r.current);
  assert.equal(cur.length, 1);
  assert.equal(cur[0].title, 'lights');
});

test('treeRows: on Today only the today row is current', () => {
  const cur = NavTree.treeRows(nav, '/').filter((r) => r.current);
  assert.deepEqual(cur.map((r) => r.kind), ['today']);
});

test('treeRows: only the first row of a module takes its value', () => {
  const rows = NavTree.treeRows(nav, '/');
  assert.equal(rows.find((r) => r.title === 'survival').firstOfModule, true);
  assert.equal(rows.find((r) => r.title === 'creative').firstOfModule, false);
});

test('locate: nested routes, trailing slash, unknown path', () => {
  assert.equal(NavTree.locate(nav, '/plan/survival/console').item.title, 'survival');
  assert.equal(NavTree.locate(nav, '/lights/').item.title, 'lights');
  assert.equal(NavTree.locate(nav, '/nope'), null);
});

test('promptPath', () => {
  assert.equal(NavTree.promptPath(nav, '/lights'), '~/home/lights');
  assert.equal(NavTree.promptPath(nav, '/'), '~');
  assert.equal(NavTree.promptPath(nav, '/nope'), '~');
});

test('tabHref skips external pages', () => {
  assert.equal(NavTree.tabHref(lab), '/monitoring');
  assert.equal(NavTree.tabHref({ id: 'x', items: [{ href: 'https://a', external: true }] }), null);
});

test('siblings: only for areas with several pages', () => {
  assert.deepEqual(NavTree.siblings(nav, '/chat').items.map((i) => i.title), ['lights', 'chat']);
  assert.equal(NavTree.siblings(nav, '/espanol'), null);
  assert.equal(NavTree.siblings(nav, '/'), null);
});

test('glanceValues: hero value and status by module id', () => {
  const today = { areas: [{ id: 'home', cards: [
    { id: 'lights', status: 'active', hero: { value: 3 } },
    { id: 'ghost', status: 'up' },
  ] }] };
  assert.deepEqual(NavTree.glanceValues(today), {
    lights: { value: '3', status: 'active' },
    ghost: { value: null, status: 'up' },
  });
  assert.deepEqual(NavTree.glanceValues(null), {});
});

test('every page that loads shell.js loads nav-tree.js before it', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const pages = ['public', 'private'].flatMap((dir) => fs.readdirSync(path.join(root, dir))
    .filter((f) => f.endsWith('.html')).map((f) => path.join(dir, f)));
  const shellPages = pages.filter((p) => fs.readFileSync(path.join(root, p), 'utf8').includes('src="/shell.js"'));
  assert.ok(shellPages.length >= 9);
  const missing = shellPages.filter((p) => {
    const html = fs.readFileSync(path.join(root, p), 'utf8');
    const tree = html.indexOf('src="/nav-tree.js"');
    return tree < 0 || tree > html.indexOf('src="/shell.js"');
  });
  assert.deepEqual(missing, []);
});
