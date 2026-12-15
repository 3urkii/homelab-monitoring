const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { originGuard, checkRequest, isTrustedHostname, hostnameOf, validateAllowedHosts } = require('../lib/origin_guard.js');

test('hostnameOf strips port and brackets', () => {
  assert.equal(hostnameOf('192.168.1.10:3000'), '192.168.1.10');
  assert.equal(hostnameOf('[::1]:3000'), '::1');
  assert.equal(hostnameOf('Dashboard.LAN'), 'dashboard.lan');
  assert.equal(hostnameOf(''), null);
  assert.equal(hostnameOf(undefined), null);
});

test('isTrustedHostname: LAN and tailnet names pass, public names do not', () => {
  for (const h of ['192.168.1.10', '100.64.0.5', '::1', 'localhost', 'dash.localhost', 'dashboard', 'dashboard.lan',
    'dashboard.local', 'dashboard.home.arpa', 'box.internal', 'box.tail1234.ts.net', 'dashboard.lan.']) {
    assert.equal(isTrustedHostname(h), true, h);
  }
  for (const h of ['evil.com', 'dashboard.lan.evil.com', 'ts.net.evil.com', 'localhost.evil.com', null]) {
    assert.equal(isTrustedHostname(h), false, String(h));
  }
  assert.equal(isTrustedHostname('dash.example.com', ['Dash.Example.com']), true);
});

test('checkRequest: Host checked on every method, Origin only on writes', () => {
  const lan = '192.168.1.10:3000';
  assert.equal(checkRequest({ method: 'GET', host: 'rebind.evil.com:3000' }), 'untrusted Host');
  assert.equal(checkRequest({ method: 'GET', host: lan, origin: 'https://evil.com' }), null); // G2 plugin reads cross-origin
  assert.equal(checkRequest({ method: 'POST', host: lan, origin: `http://${lan}` }), null);
  assert.equal(checkRequest({ method: 'POST', host: lan, origin: 'https://evil.com' }), 'cross-origin request');
  assert.equal(checkRequest({ method: 'POST', host: lan, origin: 'http://192.168.1.10:4000' }), 'cross-origin request');
  assert.equal(checkRequest({ method: 'POST', host: lan, origin: 'null' }), 'cross-origin request');
  assert.equal(checkRequest({ method: 'DELETE', host: lan, secFetchSite: 'cross-site' }), 'cross-origin request');
  assert.equal(checkRequest({ method: 'POST', host: lan, secFetchSite: 'same-origin' }), null);
  assert.equal(checkRequest({ method: 'POST', host: lan }), null); // curl, scripts
});

test('validateAllowedHosts', () => {
  assert.deepEqual(validateAllowedHosts(undefined), []);
  assert.deepEqual(validateAllowedHosts(['dash.example.com']), []);
  assert.equal(validateAllowedHosts('dash.example.com').length, 1);
  assert.equal(validateAllowedHosts(['http://dash.example.com']).length, 1);
  assert.equal(validateAllowedHosts(['dash.example.com:3000']).length, 1);
});

test('originGuard middleware refuses before the route runs', async () => {
  const app = express();
  app.use(originGuard());
  let hits = 0;
  app.post('/api/scenes/x/activate', (_req, res) => { hits++; res.json({ ok: true }); });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = server.address().port;
  const send = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, agent: false, method: 'POST', path: '/api/scenes/x/activate', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    assert.equal(await send({ Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` }), 200);
    assert.equal(await send({ Host: `127.0.0.1:${port}`, Origin: 'https://evil.com' }), 403);
    assert.equal(await send({ Host: `evil.com:${port}`, Origin: `http://evil.com:${port}` }), 403);
    assert.equal(hits, 1);
  } finally {
    server.close();
  }
});
