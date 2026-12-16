/**
 * OpenCode Database Poller
 * 
 * Reads events directly from OpenCode's SQLite database (~/.local/share/opencode/opencode.db)
 * and sends them to the Agent Office service via the existing API.
 * 
 * This replaces the unreliable plugin approach with direct database polling.
 */

import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

interface SessionPart {
  message_id: string;
  session_id: string;
  ordinal: number;
  type: string;
  call_id: string | null;
  time_created: number;
  time_updated: number;
  data: string;
  directory: string | null;
  parent_id: string | null;
  agent: string | null;
  model: string | null;
}

interface OpenCodeEvent {
  agent: 'opencode';
  sessionId: string;
  cwd?: string;
  parentId?: string;
  ts: number;
  kind: string;
  tool?: string;
  detail?: string;
  ok?: boolean;
}

interface ParsedPart {
  type: string;
  name?: string;
  state?: { status?: string; title?: string; input?: unknown } | null;
  role?: string;
  text?: string;
  synthetic?: boolean;
  reason?: string;
  // Allow additional properties for flexibility
  [key: string]: unknown;
}

const SQL = `
  SELECT 
    p.message_id,
    p.session_id,
    p.ordinal,
    p.type,
    p.call_id,
    p.time_created,
    p.time_updated,
    p.data,
    s.directory,
    s.parent_id,
    s.agent,
    s.model
  FROM session_part p
  JOIN session_v2 s ON s.id = p.session_id
  WHERE p.time_updated > ?
  ORDER BY p.time_updated
  LIMIT 2000
`;

function getOpenCodeDbPath(): string | null {
  const dbPath = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');
  if (existsSync(dbPath)) return dbPath;
  
  // Check for WSL paths
  const wslPath = '/mnt/c/Users/' + process.env.USERNAME + '/.local/share/opencode/opencode.db';
  if (existsSync(wslPath)) return wslPath;
  
  return null;
}

function createReader(dbPath: string) {
  const db = new Database(dbPath, { readonly: true });
  return (since: number) => db.prepare(SQL).all(since) as SessionPart[];
}

function parsePartData(data: string): ParsedPart | null {
  try {
    return JSON.parse(data) as ParsedPart;
  } catch {
    return null;
  }
}

function clip(text: string, max = 120): string {
  if (!text) return '';
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? cleaned.slice(0, max - 1) + '…' : cleaned;
}

function describeInput(input: Record<string, unknown> | string | null | undefined): string {
  if (!input) return '';
  if (typeof input === 'string') return clip(input);
  const obj = input as Record<string, unknown>;
  if (obj.command) return clip(`bash: ${String(obj.command)}`);
  if (obj.path || obj.file_path) return clip(`file: ${String(obj.path || obj.file_path)}`);
  if (obj.pattern) return clip(`grep: ${String(obj.pattern)}`);
  if (obj.description) return clip(String(obj.description));
  return JSON.stringify(input).slice(0, 120);
}

function mapPartToEvents(part: ParsedPart, base: { agent: 'opencode'; sessionId: string; cwd?: string; parentId?: string; ts: number }): OpenCodeEvent[] {
  const events: OpenCodeEvent[] = [];
  const status = part.state?.status;
  const detail = part.state?.title ? clip(String(part.state.title)) : describeInput(part.state?.input as Record<string, unknown> | string | null | undefined);

  if (part.type === 'tool') {
    const startEvent: OpenCodeEvent = {
      ...base,
      kind: 'tool_start',
      tool: part.name,
      detail,
    };
    
    if (status === 'pending' || status === 'running') {
      events.push(startEvent);
    } else if (status === 'completed' || status === 'error') {
      if (!events.length) events.push(startEvent); // emit start if we missed it
      events.push({
        ...base,
        kind: 'tool_end',
        tool: part.name,
        ok: status !== 'error',
      });
    }
  } else if (part.type === 'reasoning') {
    events.push({
      ...base,
      kind: 'thinking',
    });
  } else if (part.type === 'text' && part.text?.trim() && !part.synthetic) {
    const kind = part.role === 'user' ? 'prompt' : 'message';
    events.push({
      ...base,
      kind,
      detail: clip(part.text),
    });
  } else if (part.type === 'step-finish' && part.reason === 'stop') {
    events.push({
      ...base,
      kind: 'turn_end',
    });
  }

  return events;
}

async function sendEventToAgentOffice(event: OpenCodeEvent, token: string, port: number): Promise<boolean> {
  // Convert internal event kind to OpenCode hook event name
  const hookEventMap: Record<string, string> = {
    'session_start': 'SessionStart',
    'tool_start': 'PreToolUse',
    'tool_end': 'PostToolUse',
    'thinking': 'Notification',
    'prompt': 'UserPromptSubmit',
    'message': 'Notification',
    'turn_end': 'Stop',
  };

  const hookEventName = hookEventMap[event.kind];
  if (!hookEventName) {
    console.warn(`[opencode-poller] Unknown event kind: ${event.kind}`);
    return false;
  }

  // Build raw hook payload (what the adapter expects)
  const payload: Record<string, unknown> = {
    hook_event_name: hookEventName,
    session_id: event.sessionId,
    cwd: event.cwd,
    ts: event.ts,
  };

  if (event.parentId) {
    payload.agent_id = event.parentId;
    payload.agent_type = 'subagent';
  }

  if (event.tool) {
    payload.tool_name = event.tool;
    payload.tool_use_id = `${event.sessionId}-${event.ts}-${event.tool}`;
  }

  if (event.detail && event.tool) {
    const tool = event.tool.toLowerCase();
    const detail: Record<string, string> = {};
    
    // Map tool types to the fields the adapter expects
    if (tool === 'read' || tool === 'write' || tool === 'edit' || tool === 'notebook_edit') {
      detail.file = event.detail;
    } else if (tool === 'bash' || tool === 'shell') {
      detail.command = event.detail;
    } else if (tool === 'grep' || tool === 'glob') {
      detail.pattern = event.detail;
    } else if (tool === 'task' || tool === 'agent') {
      detail.description = event.detail;
    } else {
      detail.description = event.detail;
    }
    
    if (Object.keys(detail).length > 0) {
      payload.tool_detail = detail;
    }
  }

  if (event.kind === 'tool_end' && event.ok === false) {
    payload.hook_event_name = 'PostToolUseFailure';
    payload.error_kind = 'other';
    payload.is_interrupt = false;
  }

  if (hookEventName === 'Notification') {
    payload.notification_type = event.kind === 'thinking' ? 'thinking' : 'permission';
  }

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/events/opencode`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-agent-office-token': token,
      },
      body: JSON.stringify({
        v: 1,
        source: 'hook',
        ts: event.ts,
        payload,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      const text = await response.text();
      console.error(`[opencode-poller] POST failed: ${response.status} ${text}`);
    }
    return response.ok;
  } catch (err) {
    console.error('[opencode-poller] Failed to send event:', err);
    return false;
  }
}

interface PollerOptions {
  token: string;
  port: number;
  recentMs?: number;
  pollMs?: number;
}

export async function startOpenCodePoller(options: PollerOptions) {
  const dbPath = getOpenCodeDbPath();
  if (!dbPath) {
    console.warn('[opencode-poller] OpenCode database not found at ~/.local/share/opencode/opencode.db');
    return;
  }

  console.log(`[opencode-poller] Following OpenCode database: ${dbPath}`);

  const read = createReader(dbPath);
  const emitted = new Map<string, string>(); // part id -> last emitted phase
  const seenSessions = new Set<string>(); // session_id -> seen
  let cursor = Date.now() - (options.recentMs ?? 60_000);

  const tick = async () => {
    let rows: SessionPart[];
    try {
      rows = read(cursor);
    } catch (err) {
      console.warn('[opencode-poller] Query failed:', err);
      return;
    }

    for (const row of rows) {
      cursor = Math.max(cursor, row.time_updated);
      
      // Emit session.start for new sessions
      if (!seenSessions.has(row.session_id)) {
        seenSessions.add(row.session_id);
        await sendEventToAgentOffice({
          agent: 'opencode',
          sessionId: row.session_id,
          cwd: row.directory ?? undefined,
          parentId: row.parent_id ?? undefined,
          ts: row.time_updated,
          kind: 'session_start',
        }, options.token, options.port);
      }
      
      const part = parsePartData(row.data);
      if (!part) continue;

      const base = {
        agent: 'opencode' as const,
        sessionId: row.session_id,
        cwd: row.directory ?? undefined,
        parentId: row.parent_id ?? undefined,
        ts: row.time_updated,
      };

      const events = mapPartToEvents(part, base);
      
      for (const event of events) {
        const phaseKey = `${row.message_id}:${row.ordinal}:${event.kind}`;
        if (emitted.get(phaseKey) === 'sent') continue;
        emitted.set(phaseKey, 'sent');

        await sendEventToAgentOffice(event, options.token, options.port);
      }
    }

    // Cleanup old emitted keys periodically
    if (emitted.size > 10000) {
      const keysToDelete = Array.from(emitted.keys()).slice(0, 5000);
      for (const key of keysToDelete) emitted.delete(key);
    }
  };

  // Initial catch-up
  await tick();

  // Poll interval
  const interval = setInterval(() => {
    tick().catch(err => console.error('[opencode-poller] Tick error:', err));
  }, options.pollMs ?? 1500);
  interval.unref();

  console.log('[opencode-poller] Started polling OpenCode database');
  
  return {
    stop: () => clearInterval(interval),
  };
}

// Auto-start if run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const token = process.env.AGENT_OFFICE_TOKEN;
  const port = Number(process.env.AGENT_OFFICE_PORT ?? 4317);
  
  if (!token) {
    console.error('AGENT_OFFICE_TOKEN environment variable required');
    process.exit(1);
  }

  await startOpenCodePoller({ token, port });
  
  // Keep process alive
  setInterval(() => {}, 10000);
}