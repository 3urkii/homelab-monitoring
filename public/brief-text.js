/* Daily brief wording, shared by the page (window.BriefText) and the tests (require). Times
 * are shown in the viewer's zone. A calendar that isn't updating never reads as a free day,
 * and a stale forecast says so: no state the page can't vouch for.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BriefText = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const hm = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function greeting(now) {
    const h = new Date(now).getHours();
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  function daySentence(events, now) {
    const left = events.filter((e) => e.end > now);
    const next = events.find((e) => e.start > now);
    if (!events.length) return 'Clear day.';
    if (!left.length) return 'Nothing else today.';
    if (!events.some((e) => e.start <= now)) return `${plural(left.length, 'meeting')}, first at ${hm(next.start)}.`;
    if (!next) return `${plural(left.length, 'meeting')} left, on now.`;
    return `${plural(left.length, 'meeting')} left, next at ${hm(next.start)}.`;
  }

  function summarySentence(cal, now) {
    const g = greeting(now);
    if (!cal || cal.error) return `${g}.`;
    const events = cal.events || [];
    if (!cal.failed?.length) return `${g}. ${daySentence(events, now)}`;
    if (!events.length) return `${g}. Calendar not updating.`;
    const known = events.some((e) => e.end > now) ? `${daySentence(events, now)} ` : '';
    return `${g}. ${known}Some calendars aren't updating.`;
  }

  const weatherNote = (w) => (w?.stale ? 'cached forecast, not updating' : '');

  return { greeting, summarySentence, weatherNote, hm };
}));
