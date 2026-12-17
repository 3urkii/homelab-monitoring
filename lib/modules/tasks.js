// Me: the Air's task list (read-only), fetched over SSH via lib/hermes_link.js. Personal data: gated via `access` (registry); no routes.
// Task text is untrusted and never logged; only the failure message is.
const { requestDay } = require('../day.js');
const { HermesLink } = require('../hermes_link.js');
const { parseTasks, tasksGlance, tasksBrief } = require('../tasks.js');

const TTL_MS = 60_000;
const LINK_TIMEOUT_MS = 2500; // under the registry's 3000 ms glance cut so error/last-good paths resolve

// Cached fetch+parse. After a failure the next attempt also waits ttlMs (last good, or the error, is served meanwhile).
class TasksSource {
  constructor({ link, now = () => Date.now(), ttlMs = TTL_MS }) {
    this.link = link;
    this.now = now;
    this.ttlMs = ttlMs;
    this.state = null; // { tasks, fetchedAt, error }
    this.nextAt = 0;
    this.inflight = null;
    this.lastLogged = null;
  }

  get() {
    if (this.state && this.now() < this.nextAt) return Promise.resolve(this.state);
    if (!this.inflight) {
      this.inflight = this.refresh().finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  async refresh() {
    try {
      const { tasks } = parseTasks(await this.link.fetchTasks(), { now: this.now() });
      this.state = { tasks, fetchedAt: this.now(), error: null };
      this.lastLogged = null;
    } catch (err) {
      const msg = err?.message || 'fetch failed';
      if (msg !== this.lastLogged) console.error(`[tasks] fetch failed: ${msg}`);
      this.lastLogged = msg;
      this.state = { tasks: this.state?.tasks || [], fetchedAt: this.state?.fetchedAt ?? null, error: msg };
    }
    this.nextAt = this.now() + this.ttlMs;
    return this.state;
  }
}

module.exports = {
  id: 'tasks',
  title: 'tasks',
  area: 'me',
  enabled: (config) => !!config.hermes,
  TasksSource,

  setup({ config }) {
    const source = new TasksSource({ link: new HermesLink(config.hermes, { timeoutMs: LINK_TIMEOUT_MS }) });
    return {
      access: config.hermes.cfAccessEmails || [],
      glance: async (req) => tasksGlance(await source.get(), { day: requestDay(req), now: Date.now() }),
      brief: async (req) => tasksBrief(await source.get(), { day: requestDay(req), now: Date.now() }),
    };
  },
};
