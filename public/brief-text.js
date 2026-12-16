/* Daily brief wording, shared by the page (window.BriefText), the G2 glasses text
 * (lib/g2_brief.js) and the tests (require). Times are shown in the viewer's zone, or in
 * `zone` (an IANA name) when one is given. A calendar that isn't updating never reads as a free day,
 * and a stale forecast says so: no state the page can't vouch for.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BriefText = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const hm = (ms, zone) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone });
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function greeting(now, zone) {
    const h = Number(hm(now, zone).slice(0, 2));
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  function daySentence(events, now, zone) {
    const left = events.filter((e) => e.end > now);
    const next = events.find((e) => e.start > now);
    if (!events.length) return 'Clear day.';
    if (!left.length) return 'Nothing else today.';
    if (!events.some((e) => e.start <= now)) return `${plural(left.length, 'meeting')}, first at ${hm(next.start, zone)}.`;
    if (!next) return `${plural(left.length, 'meeting')} left, on now.`;
    return `${plural(left.length, 'meeting')} left, next at ${hm(next.start, zone)}.`;
  }

  // name: the owner's name for the greeting ("Good evening, burkii."); none → plain greeting.
  function summarySentence(cal, now, zone, name) {
    const g = name ? `${greeting(now, zone)}, ${name}` : greeting(now, zone);
    if (!cal || cal.error) return `${g}.`;
    const events = cal.events || [];
    if (!cal.failed?.length) return `${g}. ${daySentence(events, now, zone)}`;
    if (!events.length) return `${g}. Calendar not updating.`;
    const known = events.some((e) => e.end > now) ? `${daySentence(events, now, zone)} ` : '';
    return `${g}. ${known}Some calendars aren't updating.`;
  }

  const weatherNote = (w) => (w?.stale ? 'cached forecast, not updating' : '');

  // The summary as HTML for the page: escaped, with the first "N meeting(s)" in <span class="hl">.
  const escHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const highlightCount = (text) => escHtml(text).replace(/\d+ meetings?/, (m) => `<span class="hl">${m}</span>`);

  return { greeting, summarySentence, weatherNote, highlightCount, hm };
}));
