// Personal pages (Oura, fitness) are reachable on the LAN/Tailscale and through Cloudflare Access.
// Requests that came through Cloudflare Access carry the authenticated user's email; only the
// listed emails may see personal data that way. LAN/Tailscale requests carry no such header.

const CF_EMAIL_HEADER = 'cf-access-authenticated-user-email';

function isAllowed(req, allowedEmails = []) {
  const email = req.get(CF_EMAIL_HEADER);
  if (!email) return true;
  return allowedEmails.some((e) => e.toLowerCase() === email.toLowerCase());
}

function accessGate(allowedEmails = []) {
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!isAllowed(req, allowedEmails)) return res.status(403).json({ error: 'forbidden' });
    next();
  };
}

module.exports = { accessGate, isAllowed, CF_EMAIL_HEADER };
