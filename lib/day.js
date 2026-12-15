// The Today page sends its own local date (?day=YYYY-MM-DD) so "today" means the viewer's day,
// not the server's. Falls back to the server's local date.
function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function requestDay(req) {
  const q = req?.query?.day;
  return typeof q === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : localDay();
}

function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

module.exports = { localDay, requestDay, addDays };
