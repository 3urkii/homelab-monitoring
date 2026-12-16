/* Navigation as a tree, shared by the shell (window.NavTree) and the tests (require).
 * Pure functions over the /api/modules answer ({ areas: [{ id, label, items }] }) and the
 * /api/today answer: which page is current, the tree rows with their ├─ │ └─ prefixes, the
 * prompt path (~/home/lights), where an area's tab goes, an area's sibling pages, and each
 * module's glance value.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NavTree = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const trim = (p) => String(p).replace(/\/+$/, '') || '/';

  function isCurrent(href, pathname) {
    if (/^https?:/.test(href)) return false;
    const here = trim(pathname);
    const target = trim(href);
    return here === target || (target !== '/' && here.startsWith(target + '/'));
  }

  function locate(nav, pathname) {
    for (const area of nav?.areas || []) {
      const item = area.items.find((i) => isCurrent(i.href, pathname));
      if (item) return { area, item };
    }
    return null;
  }

  function treeRows(nav, pathname) {
    const rows = [{ kind: 'today', prefix: '', title: 'today', href: '/', current: isCurrent('/', pathname) }];
    const areas = nav?.areas || [];
    const seen = new Set();
    areas.forEach((area, ai) => {
      const lastArea = ai === areas.length - 1;
      rows.push({ kind: 'area', prefix: lastArea ? '└─ ' : '├─ ', title: area.label, areaId: area.id, current: false });
      const stem = lastArea ? '   ' : '│  ';
      area.items.forEach((item, ii) => {
        const firstOfModule = !seen.has(item.id);
        seen.add(item.id);
        rows.push({
          kind: 'page',
          prefix: stem + (ii === area.items.length - 1 ? '└─ ' : '├─ '),
          title: item.title,
          href: item.href,
          external: !!item.external,
          current: isCurrent(item.href, pathname),
          areaId: area.id,
          moduleId: item.id,
          firstOfModule,
        });
      });
    });
    return rows;
  }

  function promptPath(nav, pathname) {
    const at = locate(nav, pathname);
    return at ? `~/${at.area.id}/${at.item.title.replace(/\s+/g, '-')}` : '~';
  }

  const tabHref = (area) => area?.items?.find((i) => !i.external)?.href ?? null;

  function siblings(nav, pathname) {
    const at = locate(nav, pathname);
    return at && at.area.items.length > 1 ? { area: at.area, items: at.area.items } : null;
  }

  function glanceValues(today) {
    const out = {};
    for (const area of today?.areas || []) {
      for (const c of area.cards || []) {
        out[c.id] = { value: c.hero?.value != null ? String(c.hero.value) : null, status: c.status };
      }
    }
    return out;
  }

  return { isCurrent, locate, treeRows, promptPath, tabHref, siblings, glanceValues };
}));
