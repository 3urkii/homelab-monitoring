// The dashboard has no login: it is only reachable on the LAN and over Tailscale. That still
// leaves the browser of anyone on it as a way in, so two checks run before every route:
// - Host must be a name a public website cannot claim (an IP, a single-label name, a LAN or
//   tailnet suffix, or one listed in config.server.allowedHosts). Stops DNS rebinding, where a
//   site points its own domain at the dashboard's IP and reads its API as same-origin.
// - A request that changes something (not GET/HEAD/OPTIONS) sent by a browser must come from
//   the dashboard's own pages: Origin equal to Host. Stops other sites POSTing to it (CSRF).
//   Requests without Origin or Sec-Fetch-Site (curl, scripts) are not browsers and pass.

const net = require('node:net');

const LOCAL_SUFFIXES = ['.local', '.lan', '.home.arpa', '.internal', '.ts.net'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// "host:port", "[::1]:port" or "host" → lowercase hostname without port or brackets.
function hostnameOf(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader) return null;
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(1, end) : null;
  }
  const colon = h.indexOf(':');
  return (colon === -1 ? h : h.slice(0, colon)) || null;
}

function isTrustedHostname(hostname, allowedHosts = []) {
  if (!hostname) return false;
  const name = hostname.replace(/\.$/, '');
  if (net.isIP(name)) return true;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (!name.includes('.')) return true; // single-label names only resolve on the local network
  if (LOCAL_SUFFIXES.some((s) => name.endsWith(s))) return true;
  return allowedHosts.some((a) => a.toLowerCase().replace(/\.$/, '') === name);
}

// null when the request may go on, otherwise the reason it is refused.
function checkRequest({ method, host, origin, secFetchSite }, allowedHosts = []) {
  if (!isTrustedHostname(hostnameOf(host), allowedHosts)) return 'untrusted Host';
  if (SAFE_METHODS.has(method)) return null;
  if (origin) {
    let originHost;
    try { originHost = new URL(origin).host; } catch { return 'cross-origin request'; } // includes "null"
    return originHost === host.trim().toLowerCase() ? null : 'cross-origin request';
  }
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') return 'cross-origin request';
  return null;
}

function originGuard({ allowedHosts = [] } = {}) {
  return (req, res, next) => {
    const reason = checkRequest({
      method: req.method,
      host: req.get('host'),
      origin: req.get('origin'),
      secFetchSite: req.get('sec-fetch-site'),
    }, allowedHosts);
    if (!reason) return next();
    res.status(403).json({ error: `forbidden: ${reason}` });
  };
}

function validateAllowedHosts(v) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((h) => typeof h === 'string' && h && !h.includes('/') && !h.includes(':'))) {
    return ['server.allowedHosts must be an array of hostnames (no scheme, port or path), e.g. ["dashboard.example.com"]'];
  }
  return [];
}

module.exports = { originGuard, checkRequest, isTrustedHostname, hostnameOf, validateAllowedHosts };
