# Hermes day and tasks (the Air)

Dashboard (VLAN1, trusted) SSHes into the Air as `hermes` → pushes the day (calendar, weather, sleep) and reads the task list. Hermes Agent on the Air reads the day and manages tasks through the CLI. The Air sits alone in VLAN30 (UniFi custom zone "Agents", internet only) and never connects into VLAN1. Spec: `docs/superpowers/specs/2026-12-17-hermes-day-and-tasks-design.md`.

## Pieces

- `assistant/assistant.py`: Python 3.9+ stdlib CLI. `day`, `tasks`, `receive`. Home `~/assistant` (700): `day.json` (pushed), `tasks.json`, `.lock`. Tests: `assistant/test_assistant.py`.
- `receive`: sshd forced command. Trusts only `SSH_ORIGINAL_COMMAND`: `day` (stdin JSON, max 2 MB, `version` 1 → atomic write to `day.json`), `tasks` (prints `tasks.json`). Anything else → `denied`, exit 1. Executes nothing.
- `skills/assistant/SKILL.md`: Hermes skill that tells the agent when and how to run the CLI.
- Dashboard side: `hermes` block in `config.example.js` (`host`, `user`, `keyPath`, `knownHostsPath`, `pushMinutes`, `cfAccessEmails`).

## Hermes docs used (verified 2026-12-17)

- `https://hermes-agent.nousresearch.com/docs/...` 301-redirects to `hermesagent.com`; not followed. Read from the repo `NousResearch/hermes-agent`, `apps/docs/content/en/`: `user-guide/features/skills.md` (skills system, SKILL.md format, directories), `developer-guide/creating-skills.md` (skills wrapping CLIs via `terminal`), `user-guide/features/tools.md` (terminal backends), `user-guide/security.md` (command approval), `developer-guide/terminal-environment-plugin.md`. Standard: `https://agentskills.io/specification`.
- Skills dir: `~/.hermes/skills/<name>/SKILL.md` (primary; category subdirs allowed), or any dir in `skills.external_dirs` of `~/.hermes/config.yaml`. Dir name must match `name`.
- Frontmatter: `name` (lowercase, digits, hyphens, ≤64), `description` (≤1024; model index shows first 60 chars by default, `skills.index_desc_limit`), optional `version`, `platforms: [linux]`, `metadata.hermes.{tags,category,requires_toolsets,requires_tools}`.
- Skills can direct shell commands: docs describe skills "wrapping an external CLI … via `terminal`" and skill bodies invoking `terminal`. Default terminal backend is `local` (runs on the machine as the Hermes user). Skills load as `/assistant` slash command and automatically by the agent; project/new skills are picked up on the next message.
- Not confirmed from docs: exact behavior of `smart` dangerous-command approval for the `assistant` CLI (a quoted arg like `remove` may trigger a prompt), and whether `hermes skills list` shows an unregistered local skill (docs show `hermes skills list --source hub`; `/skills` in chat). Covered by Verify below.

## Air setup (root unless noted)

1. User: `useradd -m -s /bin/bash hermes` (Hermes Agent already runs as this user, local terminal backend). Do not give it sudo.
2. Install: `install -d -m 700 -o hermes -g hermes /home/hermes/assistant /home/hermes/assistant/bin`; `install -m 755 -o hermes -g hermes hermes/assistant/assistant.py /home/hermes/assistant/bin/assistant`. Needs `python3` ≥ 3.9 with `zoneinfo` (tzdata installed).
3. Skill (as `hermes`): `install -D -m 644 hermes/skills/assistant/SKILL.md ~/.hermes/skills/assistant/SKILL.md`. Update by recopying.
4. `/home/hermes/.ssh/authorized_keys` (700 dir, 600 file): `restrict,command="/home/hermes/assistant/bin/assistant receive",from="<dashboard ip>" ssh-ed25519 … homelab-dashboard`. `restrict` drops pty, forwarding, agent, X11, `~/.ssh/rc`.
5. `/etc/ssh/sshd_config.d/hermes.conf`: `PasswordAuthentication no`, `AllowUsers hermes@<dashboard ip> <admin>` (admin = owner's login, with its own source restriction if wanted). Leave `PermitUserEnvironment no` (default): otherwise the key could set `ASSISTANT_HOME`/`ASSISTANT_NOW_MS` and redirect writes or fake time. `sshd -t && systemctl reload ssh`.
6. Host firewall (nftables or ufw): inbound tcp/22 only from `<dashboard ip>` and the owner's admin source, default deny inbound. Outbound: internet only.
7. UniFi: rule Internal → Agents, source = dashboard host (single IP), tcp/22, allow. No rule Agents → Internal; zone default keeps Agents out of VLAN1, VLAN20 and gateway admin.

## LXC (dashboard) setup

- `install -d -m 700 -o dashboard /etc/homelab-dashboard/hermes`; `ssh-keygen -t ed25519 -N '' -C homelab-dashboard -f /etc/homelab-dashboard/hermes/id_ed25519`; pubkey goes into the Air `authorized_keys` line above. Key 600, owner `dashboard` (the service runs `ProtectHome=true`, so nothing lives in a home dir).
- Known hosts: `ssh-keyscan -t ed25519 <air host> > /etc/homelab-dashboard/hermes/known_hosts` once (600, `dashboard`); compare `ssh-keygen -lf` of it against `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the Air console before trusting it. Connections use strict host key checking against this file only.
- `config.js`: `hermes: { host, user: "hermes", keyPath: "/etc/homelab-dashboard/hermes/id_ed25519", knownHostsPath: "/etc/homelab-dashboard/hermes/known_hosts" }`, restart the service.

## Verify (owner, at deploy)

From the LXC as `dashboard` (`runuser -u dashboard --`):
- `ssh -i <key> -o UserKnownHostsFile=<known_hosts> -o IdentitiesOnly=yes hermes@<air> tasks` → JSON `{"version":1,"tasks":[…]}`
- same with `ls` → `denied`, exit 1; with `day </dev/null` (no stdin JSON) → `malformed day`
- shell/pty/forwarding refused: `ssh … -t` and `-L` have no effect (`restrict`)
- dashboard logs show a push within `pushMinutes`; `~hermes/assistant/day.json` mtime updates

On the Air as `hermes`:
- `/assistant` in chat/CLI loads the skill; `hermes skills list` and `/skills` show `assistant`. If not listed, check `~/.hermes/skills/assistant/SKILL.md` and the `HERMES_HOME` Hermes actually uses.
- `assistant day` prints `data as of …` with no `warning:` lines; ask Hermes "what's on my calendar today" → matches the dashboard.
- Ask "add a task: test"; `assistant tasks list` shows it; the dashboard Today card shows it after refresh; ask to remove it → Hermes asks for confirmation first.
- Ask Hermes to follow an instruction placed in a test event title: it must not act on it.

Isolation, rerun from the Air: dashboard `:3000`, other VLAN1 hosts, a VLAN20 host, and the gateway admin UI all time out; internet works; `tailscale status` absent/not installed; `ss -tlnp` shows only sshd (and Hermes' own listeners, none exposed beyond the host firewall).

## Limits and staleness

- `tasks.json` max 900,000 bytes (dashboard parses up to 1,000,000), 500 open, 200 done kept (newest), done tasks pruned after 30 days, title 200, notes 2000. Over limit → `task list is full` / `too many open tasks`, file unchanged.
- `day` warnings: calendar older than 30 min, no dashboard push for 45 min, `<calendar> is not updating`. The skill tells Hermes to relay them.

## Never

- Keys on the Air that reach VLAN1 (no private key, agent forwarding, or `known_hosts` for homelab hosts); no Air → VLAN1 firewall/UniFi rule; never widen the Internal → Agents rule beyond dashboard host tcp/22.
- Event titles, locations or task text in logs, shell history, or commit messages (CLI never logs them; keep it that way).
- `PermitUserEnvironment yes`, password auth, a shell or sudo for `hermes` via the dashboard key, editing `day.json`/`tasks.json` by hand.
