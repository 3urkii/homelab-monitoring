// SSH link to the Air (isolated VLAN). Only two verbs, enforced by a forced command on the Air:
// `day` (JSON on stdin) and `tasks` (JSON on stdout). Errors never carry stdout/stderr (task text).
const { spawn } = require('node:child_process');

const MAX_OUT = 1024 * 1024;
const SEND_TIMEOUT_MS = 15000;

function validateHermesConfig(h) {
  if (!h || typeof h !== 'object') return ['hermes must be an object'];
  const errors = [];
  for (const f of ['host', 'user']) {
    if (typeof h[f] !== 'string' || !h[f].trim()) errors.push(`hermes.${f} must be a non-empty string`);
    else if (h[f].trim().startsWith('-')) errors.push(`hermes.${f} must not start with '-'`); // would parse as an ssh option
  }
  for (const f of ['keyPath', 'knownHostsPath']) {
    if (typeof h[f] !== 'string' || !h[f].startsWith('/')) errors.push(`hermes.${f} must be an absolute path`);
  }
  if (h.pushMinutes !== undefined && (typeof h.pushMinutes !== 'number' || !(h.pushMinutes >= 1))) {
    errors.push('hermes.pushMinutes must be a number ≥ 1');
  }
  if (h.cfAccessEmails !== undefined) {
    if (!Array.isArray(h.cfAccessEmails) || h.cfAccessEmails.some((e) => typeof e !== 'string' || !e.includes('@'))) {
      errors.push('hermes.cfAccessEmails must be an array of email addresses if set');
    }
  }
  return errors;
}

class HermesLink {
  constructor({ host, user, keyPath, knownHostsPath }, { spawnImpl = spawn, timeoutMs = 3000, sendTimeoutMs = SEND_TIMEOUT_MS } = {}) {
    this.cfg = { host, user, keyPath, knownHostsPath };
    this.spawnImpl = spawnImpl;
    this.timeoutMs = timeoutMs;
    this.sendTimeoutMs = sendTimeoutMs;
  }

  // Pushes include the connect (ConnectTimeout=5), so the 3 s default would defeat it.
  sendDay(json) {
    return this._run('day', json, this.sendTimeoutMs).then(() => undefined);
  }

  fetchTasks() {
    return this._run('tasks', null);
  }

  // timeoutMs spans spawn to exit; settles once; SIGKILL on timeout/overflow.
  _run(verb, input, timeoutMs = this.timeoutMs) {
    const { host, user, keyPath, knownHostsPath } = this.cfg;
    const args = ['-i', keyPath, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=5',
      '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHostsPath}`, `${user}@${host}`, verb];
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnImpl('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        reject(new Error(`spawn ${e.code || 'failed'}`));
        return;
      }
      const chunks = [];
      let size = 0;
      let done = false;
      const finish = (err, val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          reject(err);
        } else resolve(val);
      };
      const timer = setTimeout(() => finish(new Error('timed out')), timeoutMs);
      child.stdout.on('data', (d) => {
        size += d.length;
        if (size > MAX_OUT) { finish(new Error('output too large')); return; }
        chunks.push(d);
      });
      child.stderr.on('data', () => {}); // drain only; never surfaced
      child.stdin.on('error', () => {}); // EPIPE: remote closed early, exit code decides
      child.on('error', (e) => finish(new Error(`spawn ${e.code || 'failed'}`)));
      child.on('close', (code) => {
        if (code === 0) finish(null, Buffer.concat(chunks).toString('utf8'));
        else finish(new Error(`ssh exit ${code}`));
      });
      if (input !== null) child.stdin.end(input);
      else child.stdin.end();
    });
  }
}

module.exports = { HermesLink, validateHermesConfig };
