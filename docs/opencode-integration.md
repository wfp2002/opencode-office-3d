# OpenCode integration

Agent Office 3D shows your real OpenCode sessions as characters in a 3D office. It does this with an **OpenCode plugin**: a TypeScript module that subscribes to OpenCode's event stream and plugin hooks, turns each event into a tiny, privacy-safe message, and sends it to the Agent Office service running on your own computer.

- Works with **OpenCode 1.0.0 or newer** (plugin support).
- Windows (PowerShell, Git Bash), macOS and Linux.
- Nothing leaves your machine. No telemetry, no cloud.

## How it works

```
OpenCode ──(event stream + plugin hooks)──► @opencode/plugin agent-office-3d
                                                │  whitelists + sanitizes fields locally
                                                ▼
                              POST http://127.0.0.1:4317/api/events/opencode
                              header x-agent-office-token: <local token>
                              body { v: 1, source: "hook", ts, payload }
                                                │
                                                ▼
                         Agent Office service ── adapter (re-validates) ── OfficeEngine
                                                │
                                                ▼ WebSocket /ws
                                       3D office in your browser
```

1. `npm run hooks:opencode:install` copies
   [`integrations/opencode/plugin.ts`](../integrations/opencode/plugin.ts) to
   `~/.agent-office-3d/bin/opencode-plugin.ts` and adds the plugin entry to the
   OpenCode settings file you choose (user or project scope).
2. OpenCode loads the plugin on startup. It subscribes to the event stream
   (`ctx.event.subscribe()`) and registers plugin hooks for prompts, tools,
   permissions, and shell commands.
3. The plugin receives events, keeps only whitelisted fields, and POSTs them to
   the local service with a 1.5 s timeout. If the service is not running, the
   plugin silently does nothing.
4. The service's OpenCode adapter
   ([`server/adapters/opencode/normalize.ts`](../server/adapters/opencode/normalize.ts))
   validates everything again and feeds the `OfficeEngine`, which derives each
   character's state.

The plugin is a single TypeScript file. It uses `fetch` with timeouts and
swallows every error, so a problem on our side can never break or block OpenCode.

## Events and state mapping

| OpenCode source | Normalized event | Effect in the office |
| --- | --- | --- |
| `session.created` (no `parentID`) | `session.start` | A character appears at a free desk, state **available** |
| `session.execution.started` | `prompt.submit` | **working** (the prompt itself is never sent) |
| `session.tool.input.started` / `tool.execute.before` | `tool.start` | **working**, shows the tool name |
| `session.tool.success` / `tool.execute.after` (completed) | `tool.end` | back to **working** if it was waiting |
| `session.tool.failed` / `tool.execute.after` (error) | `tool.error` | short red "tool failed" badge + error count. User interrupts are shown as a warning, not an error |
| `permission.updated` / `permission.replied` | `notification` (`permission`) | **waiting** (needs you) |
| `session.step.ended` (main) / `session.execution.succeeded` / `session.execution.interrupted` / `session.idle` / `session.status` (idle) | `turn.stop` | **done** (short celebration), then **available** |
| `session.execution.failed` | `turn.error` | **error** with the category |
| `session.created` (with `parentID`) | `subagent.start` | A new character (subagent) joins, linked to its parent |
| `session.step.ended` (child) / `session.idle` / `session.status` (idle) on child session | `subagent.stop` | Subagent **done**, then leaves the office |
| `session.compacted` | `compact` | Logged in the activity feed |
| `session.deleted` | `session.end` | Session and all its subagents **disconnected** at once; subagents removed after a few seconds, the session after 10 minutes |

Time-based rules (in the engine): a **working** agent with no events for 5 minutes becomes
**unknown** (never "error"); "done" goes back to "available" after 8 s; finished subagents leave
after ~12 s; a session with **no events at all for 3 hours** (any state, e.g. its terminal was
killed without `SessionEnd`) is **removed** together with its subagents. Activity inside a
subagent keeps its session alive, and a removed session that sends another event simply comes
back. See [architecture.md](architecture.md#state-machine) for the full table.

## Privacy: exactly what is sent

Only these fields, after validation (anything else is dropped by the plugin **and** again by the
service):

| Field | Content |
| --- | --- |
| `hook_event_name` | e.g. `PreToolUse`, `PostToolUse` |
| `session_id` | OpenCode session id (`ses_...`) |
| `cwd` | Project folder path (stays on your machine; the UI shows only the folder name) |
| `agent_id`, `agent_type` | Present only for events inside a subagent |
| `tool_name`, `tool_use_id` | e.g. `bash`, `read`, `write`, `grep`, `task` |
| `source`, `reason` | Category words only; free text is dropped |
| `notification_type` | e.g. `permission` |
| `permission_mode`, `is_interrupt`, `model`, `session_title` | Short metadata (title cut at 80 chars) |
| `error_kind` | Coarse local classification (`not_found`, `permission`, `timeout`, `interrupted`, `invalid_input`, `other`) — the raw error text never leaves the plugin process |
| `tool_detail` | Only for specific tools: `file` (basename) for read/write/edit; `command` (truncated) for bash; `description` and `subagent_type` for task/agent. **Optionally** file/command/pattern basenames (see below) |

**Never sent:** prompts, tool inputs (commands, file contents, edits, search patterns, URLs…), tool
outputs, assistant messages, notification messages, transcript paths and raw error messages.

Optional: set `"shareFileNames": true` in `~/.agent-office-3d/config.json` to also send the **file
name only** (e.g. `app.ts`, never the folder) for `read`, `write`, `edit`, `bash` (command
truncated), and `task`/`agent` (description and subagent type). It is off by default.

The service listens on `127.0.0.1` only. Posting events requires the random token stored in
`~/.agent-office-3d/config.json` (created by setup, never printed); reads (`/api/state`, `/ws`) are
limited to loopback `Host` headers and allowed origins.

## Install, uninstall, status

Every command explains exactly which file changes and asks for confirmation. In non-interactive
terminals pass `--yes`. Nothing is ever installed into the user scope without you choosing it.

```bash
# Install for ONE project (recommended to start) -> <project>/.opencode.json
npm run hooks:opencode:install -- --scope project --project ../my-app

# Install for ALL projects -> ~/.opencode.json
npm run hooks:opencode:install -- --scope user

# Advanced: explicit settings file / preview without writing
npm run hooks:opencode:install -- --settings-file /path/to/.opencode.json
npm run hooks:opencode:install -- --scope user --dry-run

# Status: where plugins are installed, config path, whether the service is running
npm run hooks:opencode:status

# Remove our plugin everywhere it was installed (+ user settings if they contain ours)
npm run hooks:opencode:uninstall
npm run hooks:opencode:uninstall -- --scope project --project ../my-app
npm run hooks:opencode:uninstall -- --purge          # also delete the copied plugin
npm run hooks:opencode:uninstall -- --purge-data     # also delete ~/.agent-office-3d

# Remove everything Agent Office 3D installed (hooks, plugins, optionally data)
npm run uninstall
```

After installing, **start a new OpenCode session**: running sessions keep the plugins they loaded
at startup.

### What files change

| Scope | File |
| --- | --- |
| `--scope user` | `~/.opencode.json` — applies to **all** projects |
| `--scope project --project <dir>` | `<project>/.opencode.json` — project settings, normally committed to git |
| `--settings-file <path>` | exactly that file |

What is added: a plugin entry in the `plugins` array:

```json
{
  "plugins": [
    {
      "package": "/home/you/.agent-office-3d/bin/opencode-plugin.ts",
      "options": {
        "port": 4317,
        "token": "<from config.json>",
        "shareFileNames": false,
        "debug": false
      }
    }
  ]
}
```

The path uses forward slashes so it works on all platforms. The plugin `id` is `agent-office-3d`.

Safety rules of the installer:

- Your other settings (`model`, `permissions`, `env`, `theme`, …) and your own plugins keep their
  values, and key order is preserved. Installing twice does not duplicate anything.
- The file is rewritten as 2-space-indented JSON with LF line endings, so custom whitespace (tabs,
  4 spaces, CRLF) is normalized.
- Uninstall removes only plugins whose `id` is `agent-office-3d`, and only drops the `plugins`
  array if removing our plugin left it empty.
- If a settings file is not valid JSON, nothing is written and you get the file path to fix.
- Writes are atomic (temporary file + rename).
- Installed locations are tracked in `~/.agent-office-3d/installations.json` so uninstall finds them.

### Backups

Before any write, the current file is copied to `~/.agent-office-3d/backups/` as
`<ISO timestamp>-<original path with separators replaced>.json`. If the file did not exist yet, a
small `*.missing.json` marker records that (restoring means deleting the file). To restore, copy a
backup back over the settings file.

## Configuration and environment

`~/.agent-office-3d/config.json` (see [`examples/config.example.json`](../examples/config.example.json)):
`port` (default 4317), `token` (generated), optional `shareFileNames`.

| Variable | Effect |
| --- | --- |
| `AGENT_OFFICE_HOME` | Use another data folder instead of `~/.agent-office-3d` (keep it inside your user profile) |
| `AGENT_OFFICE_PORT` | Override the port (plugin, service and the `npm run dev` proxy) |
| `AGENT_OFFICE_DISABLED=1` | The plugin does nothing (temporary off switch without uninstalling) |
| `AGENT_OFFICE_DEBUG=1` | The plugin prints short diagnostics to console (never payload contents) |

Debug by hand:

```bash
# The plugin receives events from OpenCode internally; to test the POST endpoint:
curl -X POST http://127.0.0.1:4317/api/events/opencode \
  -H "x-agent-office-token: <your-token>" \
  -H "content-type: application/json" \
  -d '{"v":1,"source":"simulator","ts":1234567890,"payload":{"hook_event_name":"SessionStart","session_id":"ses_test","source":"startup"}}'
```

## Limitations (honest list)

- **No "thinking" hook.** OpenCode has no event for model reasoning, so a long stretch of
  thinking without tool calls is shown as **working** (from the prompt or last tool).
- **Idle detection** relies on `session.idle`, `session.status` (idle), `session.execution.succeeded`,
  and `session.step.ended`. A **working** agent that receives no events for 5 minutes becomes
  **unknown** — never **error**.
- **Killed terminals.** Ctrl+C, closing the terminal or a crash may not emit `session.deleted`,
  and nothing tells the service the process is gone. Such a session stays at its desk (a **working**
  one turns **unknown** after 5 minutes) and is **removed automatically after 3 hours without
  events**, together with its subagents. To clear it sooner, restart the service (`npm start`).
  The same 3-hour rule applies to a session left waiting on a permission prompt for that long; it
  reappears on its next event.
- **Ordering.** Events from the stream and hooks can arrive slightly out of order.
  The engine ignores state changes older than the current state, but the activity feed may show
  near-simultaneous events in a slightly different order.
- **Subagent task titles** come from the `task`/`agent` tool's `description`. They are matched to the
  `session.created` (with `parentID`) that follows by subagent type, then in launch order (FIFO).
  When several subagents of the same type start at once, two titles can occasionally be swapped.
- **Waiting for you** is detected via `permission.updated`/`permission.replied` events.
  Prompts that OpenCode does not report through hooks cannot be detected.
- **Errors are only real errors:** `session.execution.failed` and failed tools
  (`session.tool.failed` / `tool.execute.after` with error). The office never invents failures from silence.
- Plugins are loaded when an OpenCode session starts; install/uninstall affects new sessions.
- The plugin needs `node` available for TypeScript execution (OpenCode runs plugins via its own runtime).
- Sessions running before the service started appear on their next event (there is no backfill).

## Troubleshooting

- `npm run hooks:opencode:status` — shows where plugins are installed and whether the service answers.
- Nothing appears: make sure `npm start` is running, start a **new** OpenCode session, and check
  OpenCode's plugin list to see that `agent-office-3d` is loaded.
- Wrong port: the plugin, the service and the `npm run dev` proxy all read `config.json`;
  `AGENT_OFFICE_PORT` overrides it.
- If the plugin finds no valid `config.json`, or the service is down or answers with an error, the
  plugin silently does nothing — OpenCode is never affected.
- Temporarily disable without uninstalling: set `AGENT_OFFICE_DISABLED=1` in the environment that
  launches OpenCode.