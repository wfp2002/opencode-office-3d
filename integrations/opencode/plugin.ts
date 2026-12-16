import { Plugin } from "@opencode/plugin";

/**
 * Agent Office 3D — OpenCode plugin.
 *
 * Subscribes to OpenCode's event stream and plugin hooks, builds privacy-safe
 * envelopes, and POSTs them to the local Agent Office service.
 *
 * Config (via plugin options in opencode.jsonc):
 *   - port: number (default: 4317)
 *   - token: string (required, from ~/.agent-office-3d/config.json)
 *   - shareFileNames: boolean (default: false)
 *   - debug: boolean (default: false)
 */
export default Plugin.define({
  id: "agent-office-3d",
  async setup(ctx) {
    const options = ctx.options as OpencodePluginOptions | undefined;
    const port = options?.port ?? 4317;
    const token = options?.token ?? "";
    const shareFileNames = options?.shareFileNames === true;
    const debug = options?.debug === true;

    if (!token) {
      ctx.log.info("[agent-office-3d] No token configured. Plugin will not send events. Add 'token' to plugin options in opencode.jsonc.");
      return;
    }

    const baseUrl = `http://127.0.0.1:${port}`;
    const endpoint = `${baseUrl}/api/events/opencode`;

    function logDebug(msg: string) {
      if (debug) ctx.log.info(`[agent-office-3d] ${msg}`);
    }

    // eslint-disable-next-line no-control-regex
    const RE_UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u202A-\u202E\u2066-\u2069]/g;

    function cleanString(v: unknown, max: number): string | undefined {
      if (typeof v !== "string") return undefined;
      const s = v.replace(RE_UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
      if (!s) return undefined;
      const chars = Array.from(s);
      return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : s;
    }

    function _fileBasename(p: unknown): string | undefined {
      if (typeof p !== "string") return undefined;
      const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
      return cleanString(parts[parts.length - 1], 120);
    }

    async function post(envelope: IngestEnvelope) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-agent-office-token": token,
          },
          body: JSON.stringify(envelope),
          signal: AbortSignal.timeout(1500),
        });
        if (!res.ok) logDebug(`POST ${res.status}`);
        else logDebug("POST ok");
      } catch (err) {
        logDebug(`service unreachable: ${err instanceof Error ? err.name : String(err)}`);
      }
    }

    // Build envelope from a sanitized payload
    function buildEnvelope(payload: Record<string, unknown>) {
      return { v: 1, source: "hook" as const, ts: Date.now(), payload };
    }

    /* --------------------------- Event stream --------------------------- */

    const controller = new AbortController();
    void (async () => {
      try {
        for await (const _event of ctx.event.subscribe({ signal: controller.signal })) {
          handleEventStream(_event);
        }
      } catch (err) {
        if (err instanceof Error && err.name !== "AbortError") {
          ctx.log.error(`[agent-office-3d] event stream error: ${err.message}`);
        }
      }
    })();

    function handleEventStream(event: OpenCodeEvent) {
      const sessionId = event.sessionID;
      if (!sessionId) return;

      switch (event.type) {
        case "session.created": {
          const isSubagent = !!event.info?.parentID;
          post(buildEnvelope({
            hook_event_name: isSubagent ? "SubagentStart" : "SessionStart",
            session_id: sessionId,
            agent_id: isSubagent ? event.info?.id : undefined,
            agent_type: isSubagent ? event.info?.agent : undefined,
            cwd: event.info?.directory,
            source: isSubagent ? "subagent" : "startup",
            session_title: event.info?.title,
            model: event.info?.model,
          }));
          break;
        }
        case "session.execution.started": {
          post(buildEnvelope({
            hook_event_name: "UserPromptSubmit",
            session_id: sessionId,
          }));
          break;
        }
        case "session.tool.input.started": {
          post(buildEnvelope({
            hook_event_name: "PreToolUse",
            session_id: sessionId,
            tool_name: event.name,
            tool_use_id: event.id,
          }));
          break;
        }
        case "session.tool.success": {
          post(buildEnvelope({
            hook_event_name: "PostToolUse",
            session_id: sessionId,
            tool_name: event.tool,
            tool_use_id: event.id,
          }));
          break;
        }
        case "session.tool.failed": {
          post(buildEnvelope({
            hook_event_name: "PostToolUseFailure",
            session_id: sessionId,
            tool_name: event.tool,
            tool_use_id: event.id,
            error: event.error?.message ?? "tool failed",
            is_interrupt: false,
          }));
          break;
        }
        case "session.step.ended": {
          const isSubagent = event.assistantMessageID?.includes("subagent") ?? false;
          post(buildEnvelope({
            hook_event_name: isSubagent ? "SubagentStop" : "Stop",
            session_id: sessionId,
            agent_id: isSubagent ? sessionId : undefined,
          }));
          break;
        }
        case "session.execution.succeeded":
        case "session.execution.interrupted": {
          post(buildEnvelope({
            hook_event_name: "Stop",
            session_id: sessionId,
            is_interrupt: event.type === "session.execution.interrupted",
          }));
          break;
        }
        case "session.execution.failed": {
          post(buildEnvelope({
            hook_event_name: "StopFailure",
            session_id: sessionId,
            error: event.error?.message ?? "execution failed",
          }));
          break;
        }
        case "session.idle": {
          post(buildEnvelope({
            hook_event_name: "Stop",
            session_id: sessionId,
          }));
          break;
        }
        case "session.status": {
          if (event.status?.type === "idle") {
            post(buildEnvelope({
              hook_event_name: "Stop",
              session_id: sessionId,
            }));
          }
          break;
        }
        case "session.compacted": {
          post(buildEnvelope({
            hook_event_name: "PreCompact",
            session_id: sessionId,
          }));
          break;
        }
        case "session.deleted": {
          post(buildEnvelope({
            hook_event_name: "SessionEnd",
            session_id: sessionId,
            reason: "deleted",
          }));
          break;
        }
        case "permission.updated":
        case "permission.replied": {
          post(buildEnvelope({
            hook_event_name: "Notification",
            session_id: sessionId,
            notification_type: "permission",
          }));
          break;
        }
      }
    }

    /* --------------------------- Plugin hooks --------------------------- */

    // Prompt admission hook
    await ctx.session.hook("prompt", (event) => {
      const sessionId = event.sessionID;
      if (!sessionId) return;
      post(buildEnvelope({
        hook_event_name: "UserPromptSubmit",
        session_id: sessionId,
        cwd: event.metadata?.cwd,
        model: event.metadata?.model,
      }));
    });

    // Tool hooks
    await ctx.tool.hook("execute.before", (event) => {
      const sessionId = event.sessionID;
      if (!sessionId) return;
      post(buildEnvelope({
        hook_event_name: "PreToolUse",
        session_id: sessionId,
        tool_name: event.tool,
        tool_use_id: event.callID,
        tool_input: shareFileNames ? sanitizeToolInput(event.tool, event.input) : undefined,
      }));
    });

    await ctx.tool.hook("execute.after", (event) => {
      const sessionId = event.sessionID;
      if (!sessionId) return;
      if (event.status === "completed") {
        post(buildEnvelope({
          hook_event_name: "PostToolUse",
          session_id: sessionId,
          tool_name: event.tool,
          tool_use_id: event.callID,
          tool_input: shareFileNames ? sanitizeToolInput(event.tool, event.input) : undefined,
        }));
      } else if (event.status === "error") {
        post(buildEnvelope({
          hook_event_name: "PostToolUseFailure",
          session_id: sessionId,
          tool_name: event.tool,
          tool_use_id: event.callID,
          error: event.error?.message ?? "tool error",
          is_interrupt: false,
        }));
      }
    });

    // Permission hook
    await ctx.permission.hook("evaluate", (event) => {
      post(buildEnvelope({
        hook_event_name: "PermissionRequest",
        session_id: event.sessionID,
        tool_name: event.source?.type === "tool" ? event.action : undefined,
        permission_mode: event.effect,
      }));
    });

    // Shell hook
    await ctx.shell.hook("create.before", () => {
      // Not mapped to a specific event, but could be used for debugging
    });

    // Cleanup
    return () => {
      controller.abort();
    };
  },
});

function sanitizeToolInput(tool: string, input: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!input) return undefined;
  const detail: Record<string, unknown> = {};
  if (tool === "read" || tool === "write" || tool === "edit" || tool === "notebook_edit") {
    const file = _fileBasename(input.file_path ?? input.path ?? input.notebook_path);
    if (file) detail.file = file;
  } else if (tool === "bash") {
    const cmd = cleanString(input.command, 100);
    if (cmd) detail.command = cmd;
  } else if (tool === "grep" || tool === "glob") {
    const pattern = cleanString(input.pattern, 100);
    if (pattern) detail.pattern = pattern;
  } else if (tool === "task" || tool === "agent") {
    const description = cleanString(input.description, 100);
    const subagentType = cleanString(input.subagent_type, 64);
    if (description) detail.description = description;
    if (subagentType) detail.subagent_type = subagentType;
  }
  return Object.keys(detail).length > 0 ? detail : undefined;
}

/* --------------------------- Types --------------------------- */

interface OpencodePluginOptions {
  port?: number;
  token?: string;
  shareFileNames?: boolean;
  debug?: boolean;
}

interface IngestEnvelope {
  v: 1;
  source: "hook" | "simulator";
  ts: number;
  payload: Record<string, unknown>;
}

interface OpenCodeEvent {
  type: string;
  timestamp?: number;
  sessionID?: string;
  info?: {
    id?: string;
    parentID?: string;
    projectID?: string;
    directory?: string;
    title?: string;
    agent?: string;
    model?: string;
  };
  name?: string;
  id?: string;
  tool?: string;
  error?: { message?: string };
  assistantMessageID?: string;
  status?: { type: "idle" | "busy" | "retry" };
}