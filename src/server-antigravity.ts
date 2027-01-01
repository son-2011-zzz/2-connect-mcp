import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CodexAppServerClient } from "./codex-app-server.js";
import { ClaudeCodeManager } from "./claude-runner.js";
import {
  captureChatGptScreenshot,
  dispatchToChatGptApp,
  getGuiEngineInfo,
  interactWithChatGptApp,
  launchOrFocusChatGptApp,
  readChatGptUiTree,
  sendTextToChatGptApp,
} from "./chatgpt-gui.js";
import {
  getBridgeFilePath,
  postBridgeMessage,
  readBridgeMessages,
  waitForBridgeReply,
} from "./bridge-store.js";
import {
  deleteProjectMemory,
  getMemoryFilePath,
  getMetricsSummary,
  readProjectMemory,
  upsertProjectMemory,
} from "./live-state.js";
import {
  findOfficialSessionFile,
  getSessionCacheStats,
  listOfficialSessions,
  parseOfficialSessionFile,
  syncSessionOutputFiles,
  waitForOfficialCodexReply,
} from "./codex-session-watcher.js";

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

export function createAntigravityServer(): {
  server: McpServer;
  codex: CodexAppServerClient;
  claude: ClaudeCodeManager;
} {
  const server = new McpServer({
    name: "2-connect-mcp",
    version: "3.2.0",
  });

  const codex = new CodexAppServerClient();
  const claude = new ClaudeCodeManager(codex.liveState, () => codex.allocateEventSeq());
  claude.on("claude_event", (ev) => codex.ingestExternalEvent(ev));

  // =========================================================================
  // LAYER 1: DIRECT CODEX APP (OFFICIAL APP-SERVER RPC) + ORCHESTRATION
  // =========================================================================

  server.tool(
    "codex_dashboard",
    "Unified Dual-Agent Command Center (Codex App + Claude Code): returns connection state, active Smart Approval Policy, Codex App threads, Claude Code jobs, pending approvals, unread bridge messages, project memory, telemetry metrics, and recent audit/events.",
    {
      threadLimit: z.number().int().min(1).max(50).optional().describe("Max recent Codex App threads to list (default 15)."),
      recentEventsLimit: z.number().int().min(1).max(100).optional().describe("Max recent event-log entries to include (default 20)."),
    },
    async (args) => {
      try {
        const dash = await codex.getDashboard(args);
        const officialSessions = listOfficialSessions({ limit: Math.min(args.threadLimit ?? 8, 15) });
        return jsonResult({
          ...dash,
          guiEngine: getGuiEngineInfo(),
          officialCodex: {
            runningCount: officialSessions.filter((s) => s.status === "running").length,
            recentCount: officialSessions.length,
            cache: getSessionCacheStats(),
            sessions: officialSessions,
          },
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_metrics",
    "View performance telemetry across Codex App and Claude Code tasks (total runs, success rate, average duration, retry/auto-continue counts, auto-approvals vs escalations, and recent history).",
    {
      limit: z.number().int().min(1).max(200).optional().describe("Max recent task records to return (default 30)."),
    },
    async ({ limit }) => {
      try {
        return jsonResult(getMetricsSummary(limit ?? 30));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_status",
    "Check live connection status of the official Codex App server, signed-in ChatGPT/Codex account, available models, rate limits, approval policy, active threads, and pending requests.",
    {},
    async () => {
      try {
        const status = await codex.getStatus();
        return jsonResult(status);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_list_threads",
    "List Codex App threads stored on this machine (shared with the Windows Codex/ChatGPT Desktop App).",
    {
      limit: z.number().int().min(1).max(100).optional().describe("Max number of threads to return (default 20)."),
      cwd: z.string().optional().describe("Optional working directory filter."),
      searchTerm: z.string().optional().describe("Optional keyword search across thread titles/content."),
      archived: z.boolean().optional().describe("Include archived threads when true."),
      cursor: z.string().optional().describe("Pagination cursor from a previous call."),
    },
    async (args) => {
      try {
        const result = await codex.listThreads(args);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_read_thread",
    "Read full conversation history, turns, items, diffs, and latest reply from any Codex App thread.",
    {
      threadId: z.string().min(1).describe("The threadId from codex_list_threads or codex_start_thread."),
      includeTurns: z.boolean().optional().describe("Include full turns and messages (default true)."),
    },
    async ({ threadId, includeTurns }) => {
      try {
        const result = await codex.readThread(threadId, includeTurns ?? true);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_start_thread",
    "Start a new Codex App thread linked to a local workspace directory. Automatically injects two-way collaboration instructions for `antigravity-bridge` and saves the thread in project memory.",
    {
      cwd: z.string().optional().describe("Working directory for the thread (also registered as an allowed workspace for Smart Approval Policy)."),
      model: z.string().optional().describe("Optional model ID (e.g. 'gpt-6.3-astra'; leave unset to use account default)."),
      name: z.string().optional().describe("Optional display title for the thread."),
      goal: z.string().optional().describe("Short description of the thread's goal saved to project memory."),
      projectKey: z.string().optional().describe("Project memory key (defaults to workspace folder name)."),
      approvalPolicy: z
        .enum(["untrusted", "on-request", "never"])
        .optional()
        .describe("Codex approval policy: 'on-request' routes approvals through 2-connect-mcp Smart Approval Policy; 'never' auto-runs within sandbox."),
      sandbox: z
        .enum(["read-only", "workspace-write", "danger-full-access"])
        .optional()
        .describe("Sandbox mode for commands executed by Codex App."),
      developerInstructions: z
        .string()
        .optional()
        .describe("Optional extra developer instructions appended to this thread."),
      injectBridgeProtocol: z
        .boolean()
        .optional()
        .describe("Auto-inject two-way Antigravity collaboration instructions (default true)."),
    },
    async (args) => {
      try {
        const result = await codex.startThread(args);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_send_message",
    "Send a prompt/task to a Codex App thread (auto-resuming if needed). Safe anti-timeout cap: waits at most 120s per MCP call; if a long task is still running, returns a live progress snapshot + `suggestedTriggerCommand` (30-min zero-token background watcher) instead of timing out.",
    {
      threadId: z.string().min(1).describe("Target threadId."),
      text: z.string().min(1).describe("Instruction or prompt to send to Codex App."),
      cwd: z.string().optional().describe("Optional working directory override."),
      model: z.string().optional().describe("Optional model override for this turn."),
      effort: z.string().optional().describe("Optional reasoning effort (e.g. low, medium, high)."),
      approvalPolicy: z
        .enum(["untrusted", "on-request", "never"])
        .optional()
        .describe("Optional approval policy override for this turn."),
      wait: z
        .boolean()
        .optional()
        .describe("If true (default), wait up to timeoutSeconds (capped at 120s) for completion/approval. If false, return immediately with suggestedTriggerCommand."),
      timeoutSeconds: z
        .number()
        .int()
        .min(5)
        .max(120)
        .optional()
        .describe("Max seconds to wait safely within MCP call budget (default 90, max 120)."),
    },
    async ({ timeoutSeconds, ...rest }) => {
      try {
        const result = await codex.sendMessage({
          ...rest,
          timeoutMs: (timeoutSeconds ?? 90) * 1000,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_batch_dispatch",
    "Launch and dispatch multiple parallel tasks across separate Codex App threads in one call.",
    {
      tasks: z
        .array(
          z.object({
            name: z.string().min(1).describe("Short display title for this parallel worker thread."),
            prompt: z.string().min(1).describe("Task prompt to dispatch to this thread."),
            cwd: z.string().optional().describe("Workspace directory for this task."),
            model: z.string().optional().describe("Optional model override."),
            effort: z.string().optional().describe("Optional reasoning effort."),
            sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional(),
            approvalPolicy: z.enum(["untrusted", "on-request", "never"]).optional(),
            developerInstructions: z.string().optional(),
            injectBridgeProtocol: z.boolean().optional(),
            projectKey: z.string().optional(),
          }),
        )
        .min(1)
        .max(10)
        .describe("List of parallel tasks to dispatch to Codex App."),
      wait: z
        .boolean()
        .optional()
        .describe("If true, wait safely (up to 120s) for threads. Default false (returns threadIds immediately for live watching)."),
      timeoutSeconds: z
        .number()
        .int()
        .min(5)
        .max(120)
        .optional()
        .describe("Max seconds to wait when wait=true (default 90, max 120)."),
    },
    async ({ tasks, wait, timeoutSeconds }) => {
      try {
        const res = await codex.batchDispatch({
          tasks,
          wait: wait ?? false,
          timeoutMs: (timeoutSeconds ?? 90) * 1000,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_review_diff",
    "Tech-Lead review bundle: retrieves a Codex App thread's latest turn diff, plan, and agent summary alongside live `git status`, `git diff --stat`, `git diff`, AND automatic stray temp-file warnings (`*.tmp`, `*.bak`, `.journey*.tmp`).",
    {
      threadId: z.string().optional().describe("Target Codex App threadId."),
      cwd: z.string().optional().describe("Optional workspace path (auto-detected from threadId if omitted)."),
      maxDiffChars: z
        .number()
        .int()
        .min(1000)
        .max(120000)
        .optional()
        .describe("Max characters of git diff to include (default 25000)."),
    },
    async (args) => {
      try {
        const review = await codex.getReviewDiff(args);
        return jsonResult(review);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_watch_events",
    "Stream incremental events, output deltas, diffs, plans, auto-approvals, and pending approval requests from Codex App.",
    {
      threadId: z.string().optional().describe("Filter events to a specific threadId (omit for all threads)."),
      sinceSeq: z.number().int().min(0).optional().describe("Return only events with seq > sinceSeq."),
      limit: z.number().int().min(1).max(500).optional().describe("Max events to return (default 100)."),
      waitMs: z
        .number()
        .int()
        .min(0)
        .max(30000)
        .optional()
        .describe("Long-poll up to waitMs milliseconds if no new events are ready yet (default 0)."),
    },
    async (args) => {
      try {
        const result = await codex.watchEvents(args);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "watch_wait_event",
    "Unified continuous live watcher: long-polls Codex App events, Claude Code job events, escalated approvals, AND `antigravity-bridge` messages simultaneously, returning the instant ANY channel has an update (capped safely at 120s per call).",
    {
      threadId: z.string().optional().describe("Optional Codex threadId filter."),
      jobId: z.string().optional().describe("Optional Claude Code jobId filter."),
      sinceEventSeq: z.number().int().min(0).optional().describe("Event cursor from previous call."),
      sinceBridgeSeq: z.number().int().min(0).optional().describe("Bridge message cursor from previous call."),
      timeoutSeconds: z
        .number()
        .int()
        .min(1)
        .max(120)
        .optional()
        .describe("Max seconds to wait before returning timeout (default 60, max 120)."),
      significantOnly: z
        .boolean()
        .optional()
        .describe("Wake only on significant events like turn/job completion, errors, retries, approvals, diffs, or bridge messages (default true)."),
    },
    async ({ timeoutSeconds, ...rest }) => {
      try {
        const result = await codex.waitNextEvent({
          ...rest,
          timeoutMs: Math.min(timeoutSeconds ?? 60, 120) * 1000,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_set_approval_policy",
    "Read or update the Smart Approval Policy engine ('smart' auto-approves safe dev commands, in-workspace edits, AND `antigravity-bridge` two-way tool calls while blocking destructive/out-of-workspace actions).",
    {
      mode: z.enum(["manual", "smart", "strict"]).optional().describe("Policy mode."),
      autoApproveWorkspaceFileChanges: z.boolean().optional().describe("Auto-approve file edits strictly inside allowed workspace roots (default true)."),
      autoApproveSafeCommands: z.boolean().optional().describe("Auto-approve safe test/build/lint/read-only commands inside allowed workspace roots (default true)."),
      autoApproveOwnBridge: z.boolean().optional().describe("Auto-approve `antigravity-bridge` MCP elicitations with persist=always (default true)."),
      allowedWorkspaces: z.array(z.string()).optional().describe("Replace list of allowed workspace roots."),
      addWorkspace: z.string().optional().describe("Add a workspace root to allowedWorkspaces."),
      extraAllowCommandPatterns: z.array(z.string()).optional().describe("Additional regex patterns to auto-allow commands."),
      extraDenyCommandPatterns: z.array(z.string()).optional().describe("Additional regex patterns to always escalate/block commands."),
    },
    async ({ addWorkspace, ...patch }) => {
      try {
        if (addWorkspace) {
          codex.policy.registerWorkspace(addWorkspace);
        }
        const hasPatch = Object.values(patch).some((v) => v !== undefined);
        const config = hasPatch ? codex.updateApprovalPolicy(patch) : codex.policy.getConfig();
        return jsonResult({ ok: true, policy: config });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_steer_turn",
    "Send mid-turn steering instructions to a currently running Codex App turn without stopping it.",
    {
      threadId: z.string().min(1).describe("Target threadId."),
      text: z.string().min(1).describe("Steering guidance to inject into the active turn."),
      expectedTurnId: z.string().optional().describe("Optional active turnId (auto-detected if omitted)."),
    },
    async ({ threadId, text, expectedTurnId }) => {
      try {
        const result = await codex.steerTurn(threadId, text, expectedTurnId);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_interrupt_turn",
    "Interrupt/stop a currently running turn in Codex App.",
    {
      threadId: z.string().min(1).describe("Target threadId."),
      turnId: z.string().optional().describe("Optional active turnId (auto-detected if omitted)."),
    },
    async ({ threadId, turnId }) => {
      try {
        const result = await codex.interruptTurn(threadId, turnId);
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_respond_request",
    "Respond to an escalated two-way server request from Codex App (command execution approval, file change approval, user-input question, or permissions request).",
    {
      requestId: z.union([z.string(), z.number()]).describe("The requestId from pendingRequests / codex_dashboard / watch_wait_event."),
      decision: z
        .enum(["accept", "acceptForSession", "decline", "cancel"])
        .optional()
        .describe("Shortcut decision for command/file approval requests."),
      answers: z
        .record(z.array(z.string()))
        .optional()
        .describe("Shortcut answers map { questionId: ['answer'] } for item/tool/requestUserInput."),
      rawResult: z
        .record(z.unknown())
        .optional()
        .describe("Optional raw JSON-RPC result object if you need full custom control."),
    },
    async ({ requestId, decision, answers, rawResult }) => {
      try {
        let payload: unknown;
        if (rawResult) {
          payload = rawResult;
        } else if (answers) {
          const formatted: Record<string, { answers: string[] }> = {};
          for (const [k, v] of Object.entries(answers)) {
            formatted[k] = { answers: v };
          }
          payload = { answers: formatted };
        } else if (decision) {
          payload = { decision };
        } else {
          throw new Error("Provide one of: decision, answers, or rawResult.");
        }
        const handled = codex.respondServerRequest(requestId, payload);
        return jsonResult({ ok: true, handled });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_memory",
    "Read, update, or delete persistent cross-session project memory (active Codex App threads, Claude Code jobs, summaries, and milestone notes).",
    {
      action: z.enum(["read", "upsert", "delete"]).describe("Operation to perform on project memory."),
      key: z.string().optional().describe("Project key (required for 'upsert' and 'delete', optional filter for 'read')."),
      projectCwd: z.string().optional().describe("Workspace path for this project."),
      summary: z.string().optional().describe("High-level summary of project status/architecture."),
      addThreadId: z.string().optional().describe("Link a Codex App threadId or Claude jobId to this project."),
      addNote: z.string().optional().describe("Append a timestamped milestone/decision note."),
      replaceNotes: z.array(z.string()).optional().describe("Replace all notes for this project key."),
    },
    async ({ action, key, projectCwd, summary, addThreadId, addNote, replaceNotes }) => {
      try {
        if (action === "read") {
          const store = readProjectMemory();
          return jsonResult({
            memoryFile: getMemoryFilePath(),
            updatedAt: store.updatedAt,
            data: key ? (store.entries[key] ?? null) : store.entries,
          });
        }
        if (!key) throw new Error("Field 'key' is required for upsert/delete.");
        if (action === "delete") {
          return jsonResult({ ok: true, deleted: deleteProjectMemory(key) });
        }
        const entry = upsertProjectMemory({
          key,
          projectCwd,
          summary,
          addThreadId,
          addNote,
          replaceNotes,
        });
        return jsonResult({ ok: true, entry, memoryFile: getMemoryFilePath() });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // =========================================================================
  // LAYER 1B: CLAUDE CODE ORCHESTRATOR (AUTO-CONTINUE + AUTO-RETRY + ARENA)
  // =========================================================================

  server.tool(
    "claude_run_task",
    "Run a task on Claude Code (default model `omniai/gpt-6.3-astra`) with built-in Auto-Continue (resumes automatically if Claude exits early before expectedFiles exist), Auto-Retry (exponential backoff on transient upstream errors), live-state syncing, and safe 120s MCP wait cap.",
    {
      name: z.string().optional().describe("Short display title for this Claude Code job."),
      prompt: z.string().min(1).describe("Task instruction for Claude Code."),
      cwd: z.string().min(1).describe("Working directory for Claude Code."),
      model: z.string().optional().describe("Model ID (default 'omniai/gpt-6.3-astra')."),
      fallbackModel: z.string().optional().describe("Optional automatic failover model when primary upstream fails repeatedly (defaults to 'OpenAI/gpt-6.3-astra' when model is 'omniai/gpt-6.3-astra')."),
      effort: z.string().optional().describe("Reasoning effort (default 'high')."),
      expectedFiles: z
        .array(z.string())
        .optional()
        .describe("Relative or absolute file paths that must exist and be non-empty before Claude Code is considered finished (drives Auto-Continue)."),
      allowedTools: z.string().optional().describe("Allowed tools list (default includes Write,Edit,Read,Bash,Glob,Grep + antigravity-bridge MCP tools)."),
      permissionMode: z.string().optional().describe("Claude Code permission mode (default 'acceptEdits')."),
      maxRetries: z.number().int().min(0).max(6).optional().describe("Max retries on transient upstream errors or stream stalls (default 3)."),
      maxAutoContinues: z.number().int().min(0).max(16).optional().describe("Max automatic session continuations if exiting early (default 10)."),
      stallTimeoutSec: z.number().int().min(60).max(900).optional().describe("Watchdog silence timeout in seconds before auto-retrying a stalled stream (default 240)."),
      projectKey: z.string().optional().describe("Project memory key."),
      wait: z
        .boolean()
        .optional()
        .describe("Wait safely up to timeoutSeconds (default false so heavy tasks return immediately with suggestedTriggerCommand)."),
      timeoutSeconds: z
        .number()
        .int()
        .min(5)
        .max(120)
        .optional()
        .describe("Max seconds to wait when wait=true (default 90, max 120)."),
    },
    async ({ timeoutSeconds, wait, ...rest }) => {
      try {
        const res = await claude.runTask({
          ...rest,
          wait: wait ?? false,
          timeoutMs: (timeoutSeconds ?? 90) * 1000,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "claude_status",
    "Check live status, attempts, retries, auto-continues, missing expected files, and output tail of Claude Code jobs.",
    {
      jobId: z.string().optional().describe("Optional specific jobId (omit to list all jobs)."),
    },
    async ({ jobId }) => {
      try {
        if (jobId) {
          const job = claude.getJob(jobId);
          return jsonResult({ found: job !== null, job });
        }
        return jsonResult({ jobs: claude.listJobs() });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "claude_continue_task",
    "Send a multi-turn follow-up prompt to an existing finished Claude Code job using its isolated `--resume <sessionId>` (same multi-turn editing capability as codex_send_message).",
    {
      jobId: z.string().min(1).describe("Existing Claude Code jobId from claude_run_task or arena_dispatch."),
      prompt: z.string().min(1).describe("Follow-up instruction or revision request."),
      expectedFiles: z.array(z.string()).optional().describe("Optional updated expectedFiles list."),
      wait: z.boolean().optional().describe("Wait safely up to timeoutSeconds (default true, max 120s)."),
      timeoutSeconds: z.number().int().min(5).max(120).optional().describe("Max seconds to wait (default 90, max 120)."),
    },
    async ({ timeoutSeconds, wait, ...rest }) => {
      try {
        const res = await claude.continueTask({
          ...rest,
          wait: wait ?? true,
          timeoutMs: (timeoutSeconds ?? 90) * 1000,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "claude_stop_task",
    "Stop a currently running Claude Code job cleanly (kills subprocess tree on Windows).",
    {
      jobId: z.string().min(1).describe("Target Claude jobId."),
    },
    async ({ jobId }) => {
      try {
        return jsonResult(claude.stopTask(jobId));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "arena_dispatch",
    "Dual-Agent Arena: dispatch the same task in parallel to BOTH Codex App (`gpt-6.3-astra`) AND Claude Code (`omniai/gpt-6.3-astra`), optionally into separate output subdirectories so you can compare results side-by-side.",
    {
      name: z.string().min(1).describe("Short arena task title."),
      prompt: z.string().min(1).describe("Base task prompt sent to both agents."),
      cwd: z.string().min(1).describe("Workspace directory."),
      codexOutputHint: z.string().optional().describe("Optional extra instruction appended only for Codex App (e.g. target folder)."),
      claudeOutputHint: z.string().optional().describe("Optional extra instruction appended only for Claude Code (e.g. target folder)."),
      claudeExpectedFiles: z.array(z.string()).optional().describe("Expected files for Claude Code Auto-Continue."),
      codexModel: z.string().optional().describe("Codex model (default 'gpt-6.3-astra')."),
      claudeModel: z.string().optional().describe("Claude Code model (default 'omniai/gpt-6.3-astra')."),
      effort: z.string().optional().describe("Reasoning effort for both agents (default 'high')."),
      sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional().describe("Codex sandbox mode (default 'workspace-write')."),
      projectKey: z.string().optional().describe("Shared project memory key."),
    },
    async (args) => {
      try {
        const codexPrompt = args.codexOutputHint
          ? `${args.prompt}\n\n${args.codexOutputHint}`
          : args.prompt;
        const claudePrompt = args.claudeOutputHint
          ? `${args.prompt}\n\n${args.claudeOutputHint}`
          : args.prompt;

        const [codexStart, claudeStart] = await Promise.allSettled([
          (async () => {
            const started = await codex.startThread({
              cwd: args.cwd,
              model: args.codexModel ?? "gpt-6.3-astra",
              name: `[Arena:Codex] ${args.name}`,
              goal: args.prompt.slice(0, 180),
              sandbox: args.sandbox ?? "workspace-write",
              approvalPolicy: "on-request",
              projectKey: args.projectKey,
            });
            const sent = await codex.sendMessage({
              threadId: started.threadId,
              text: codexPrompt,
              cwd: args.cwd,
              model: args.codexModel ?? "gpt-6.3-astra",
              effort: args.effort ?? "high",
              wait: false,
            });
            return sent;
          })(),
          claude.runTask({
            name: `[Arena:Claude] ${args.name}`,
            prompt: claudePrompt,
            cwd: args.cwd,
            model: args.claudeModel ?? "omniai/gpt-6.3-astra",
            effort: args.effort ?? "high",
            expectedFiles: args.claudeExpectedFiles,
            projectKey: args.projectKey,
            wait: false,
          }),
        ]);

        return jsonResult({
          arena: args.name,
          codex:
            codexStart.status === "fulfilled"
              ? { ok: true, ...codexStart.value }
              : { ok: false, error: String(codexStart.reason) },
          claude:
            claudeStart.status === "fulfilled"
              ? { ok: true, ...claudeStart.value }
              : { ok: false, error: String(claudeStart.reason) },
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // =========================================================================
  // LAYER 2: DIRECT OFFICIAL CODEX DESKTOP APP BRIDGE (NO APP-SERVER SPOOFING)
  // =========================================================================

  server.tool(
    "codex_app_dispatch",
    "Direct link to the OFFICIAL Codex Desktop App (Windows): runs 100% in background via PostMessageW (works even when RDP is disconnected and never steals mouse/keyboard/focus), optionally starts a fresh chat, directs output to projectPath, and either waits briefly or returns a zero-token `wait-trigger.js --official-codex` wakeup command for long tasks.",
    {
      text: z.string().min(1).describe("Prompt/instruction to send straight to the official Codex Desktop App."),
      newChat: z.boolean().optional().describe("Click 'New chat' first to start a fresh thread in Codex Desktop App (default false)."),
      clearBeforeSend: z
        .boolean()
        .optional()
        .describe("Clear any leftover unsent draft text in the composer before typing (default true when newChat is true)."),
      projectPath: z
        .string()
        .optional()
        .describe("Optional absolute project/output folder path to direct Official Codex to work in or write outputs to."),
      appendBridgeHint: z
        .boolean()
        .optional()
        .describe("Append a 1-line reminder so Official Codex reports back via `antigravity_report` (default true)."),
      wait: z
        .boolean()
        .optional()
        .describe("Wait up to timeoutSeconds for Official Codex's reply in ~/.codex/sessions/ or antigravity-bridge (default true; use false for heavy tasks + run suggestedWatchCommand)."),
      verifySubmitted: z
        .boolean()
        .optional()
        .describe("Wait briefly (up to 3.5s) after Enter to verify Official Codex actually started a turn in ~/.codex/sessions/ (default true)."),
      timeoutSeconds: z
        .number()
        .int()
        .min(5)
        .max(115)
        .optional()
        .describe("Max seconds to wait safely (default 90, max 115)."),
    },
    async ({ text, newChat, clearBeforeSend, projectPath, appendBridgeHint, wait, verifySubmitted, timeoutSeconds }) => {
      try {
        const beforeBridgeSeq = readBridgeMessages({ forRole: "antigravity", markRead: false, limit: 1 }).latestSeq;
        const dispatchTimeMs = Date.now();
        const baselineFile = findOfficialSessionFile();
        const baselineSession = baselineFile
          ? parseOfficialSessionFile(baselineFile, { tailMessages: 2, includeOutputFiles: false })
          : null;
        const baselineThreadId = baselineSession?.threadId ?? "";
        const baselineEndedTurns = baselineSession
          ? baselineSession.completedTurns + baselineSession.abortedTurns
          : 0;

        const promptParts: string[] = [];
        if (projectPath && projectPath.trim()) {
          promptParts.push(`[Thư mục dự án / đích xuất file: ${projectPath.trim()}]`);
        }
        promptParts.push(text);
        if (appendBridgeHint !== false) {
          promptParts.push(
            "(Khi làm xong hãy gọi tool `antigravity_report` của MCP `antigravity-bridge` với status='done' và đường dẫn đầy đủ của các file đã tạo để báo kết quả về Antigravity.)",
          );
        }
        const fullPrompt = promptParts.join("\n\n");

        // Single atomic RPC through the persistent Rust GUI daemon (0 process spawn overhead + WM_NULL sync barrier)
        const sent = await dispatchToChatGptApp({
          text: fullPrompt,
          newChat: Boolean(newChat),
          clearBeforeSend: clearBeforeSend ?? Boolean(newChat),
          pressEnter: true,
          waitAfterMs: 500,
        });

        const threadGuardArgs = baselineThreadId
          ? ` --after-thread ${baselineThreadId} --after-turns ${baselineEndedTurns}`
          : "";
        const suggestedWatchCommand = `node dist/wait-trigger.js --official-codex --since-bridge-seq ${beforeBridgeSeq} --after-ms ${dispatchTimeMs}${threadGuardArgs} --timeout 1800`;

        // Post-submit verification: confirm Official Codex actually accepted the prompt
        // (new chats need ~10-15s to provision a sandbox rollout; follow-up turns need ~4-6s)
        let submissionVerified: boolean | null = null;
        let detectedThreadId: string | null = null;
        let detectedStatus: string | null = null;
        if (verifySubmitted !== false) {
          submissionVerified = false;
          const verifyTimeoutMs = newChat ? 12000 : 6000;
          const verifyDeadline = Date.now() + verifyTimeoutMs;
          while (Date.now() < verifyDeadline) {
            const latestFile = findOfficialSessionFile();
            if (latestFile) {
              try {
                const detail = parseOfficialSessionFile(latestFile, { tailMessages: 2, includeOutputFiles: false });
                const isNewThread = Boolean(detail.threadId && detail.threadId !== baselineThreadId);
                const isFreshActivity = detail.mtimeMs >= dispatchTimeMs - 1000;
                const turnAdvanced = detail.turnCount > baselineEndedTurns;
                if (isFreshActivity && (isNewThread || turnAdvanced || detail.status === "running")) {
                  submissionVerified = true;
                  detectedThreadId = detail.threadId;
                  detectedStatus = detail.status;
                  break;
                }
              } catch {
                // ignore transient read while Codex creates file
              }
            }
            await new Promise((r) => setTimeout(r, 350));
          }
        }

        if (wait === false) {
          return jsonResult({
            ok: true,
            mode: "direct_official_codex_app",
            delivery: "background_postmessage",
            guiEngine: getGuiEngineInfo().engine,
            window: sent.window,
            composerFocused: sent.composerFocused,
            sentEnter: sent.sentEnter,
            submissionVerified,
            detectedThreadId,
            detectedStatus,
            ...(submissionVerified === false
              ? {
                  warning:
                    "No new Codex rollout activity detected within 3.5s; call chatgpt_app_screenshot to inspect for an approval prompt or modal dialog.",
                }
              : {}),
            dispatchedAt: new Date(dispatchTimeMs).toISOString(),
            beforeBridgeSeq,
            baselineThreadId: baselineThreadId || null,
            baselineEndedTurns,
            suggestedWatchCommand,
          });
        }

        const reply = await waitForOfficialCodexReply({
          afterMtimeMs: dispatchTimeMs,
          afterBridgeSeq: beforeBridgeSeq,
          afterThreadId: baselineThreadId || undefined,
          afterCompletedTurns: baselineEndedTurns,
          timeoutMs: (timeoutSeconds ?? 90) * 1000,
        });

        return jsonResult({
          ok: true,
          mode: "direct_official_codex_app",
          delivery: "background_postmessage",
          window: sent.window,
          completed: reply.completed,
          triggeredBy: reply.triggeredBy,
          session: reply.session,
          bridgeMessages: reply.bridgeMessages,
          ...(!reply.completed ? { suggestedWatchCommand } : {}),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_official_sessions",
    "Read-only live view of sessions written by the OFFICIAL Codex Desktop App & Official Codex CLI (~/.codex/sessions/) using an incremental byte-offset cache (fast even on multi-MB rollouts with images).",
    {
      limit: z.number().int().min(1).max(60).optional().describe("Max sessions to return (default 15)."),
      cwd: z.string().optional().describe("Optional working directory filter."),
      sinceMinutes: z.number().int().min(1).max(10080).optional().describe("Only include sessions updated within the last N minutes."),
    },
    async (args) => {
      try {
        const sessions = listOfficialSessions(args);
        return jsonResult({ count: sessions.length, cache: getSessionCacheStats(), sessions });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "codex_official_read",
    "Read full live messages, model, status (running/completed/aborted/idle), progress counters (toolCallCount, reasoningCount, lastEventType), auto-discovered outputFiles, and optionally sync deliverables straight into syncToDir.",
    {
      threadId: z.string().optional().describe("Optional threadId / session UUID (defaults to latest active session)."),
      tailMessages: z.number().int().min(1).max(100).optional().describe("Max recent user/assistant messages to include (default 20)."),
      includeOutputFiles: z.boolean().optional().describe("Scan session cwd for generated output files (auto-enabled for Documents/Codex sandboxes)."),
      syncToDir: z
        .string()
        .optional()
        .describe("Optional destination folder to copy non-work output deliverables directly from Codex's sandbox cwd."),
    },
    async ({ threadId, tailMessages, includeOutputFiles, syncToDir }) => {
      try {
        const file = findOfficialSessionFile(threadId);
        if (!file) {
          return jsonResult({ found: false, session: null });
        }
        const detail = parseOfficialSessionFile(file, { tailMessages, includeOutputFiles });
        const synced =
          syncToDir && syncToDir.trim() && detail.cwd
            ? syncSessionOutputFiles(detail.cwd, syncToDir.trim())
            : null;
        return jsonResult({ found: true, session: detail, ...(synced ? { synced } : {}) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "chatgpt_app_launch",
    "Launch or focus the Windows Codex / ChatGPT Desktop App window (OpenAI.Codex) and return its live window metadata and bounds.",
    {
      focus: z.boolean().optional().describe("Bring the window to the foreground (default true)."),
      launchIfMissing: z.boolean().optional().describe("Launch the app if not already open (default true)."),
    },
    async (args) => {
      try {
        const info = await launchOrFocusChatGptApp(args);
        return jsonResult(info);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "chatgpt_app_screenshot",
    "Capture a live screenshot of the Windows Codex / ChatGPT Desktop App window. Defaults to compressed JPEG at 0.75x scale (~75% smaller/fewer tokens) and automatically prunes old screenshots beyond maxKeep (default 30).",
    {
      focus: z.boolean().optional().describe("Bring window to foreground before capture (default true)."),
      launchIfMissing: z.boolean().optional().describe("Launch app if not running (default true)."),
      format: z.enum(["jpeg", "png"]).optional().describe("Image format (default 'jpeg' for lightweight vision)."),
      scale: z.number().min(0.25).max(1.0).optional().describe("Scale factor relative to window pixels (default 0.75)."),
      jpegQuality: z.number().int().min(30).max(98).optional().describe("JPEG quality 30-98 (default 78)."),
      maxKeep: z.number().int().min(5).max(200).optional().describe("Max historical screenshots to retain before pruning oldest (default 30)."),
    },
    async (args) => {
      try {
        const shot = await captureChatGptScreenshot(args);
        return {
          content: [
            {
              type: "image" as const,
              data: shot.base64Data,
              mimeType: shot.mimeType,
            },
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  window: shot.window,
                  filePath: shot.filePath,
                  mimeType: shot.mimeType,
                  width: shot.width,
                  height: shot.height,
                  originalWidth: shot.originalWidth,
                  originalHeight: shot.originalHeight,
                  sizeKb: Math.round((shot.sizeBytes / 1024) * 10) / 10,
                  captureMethod: shot.captureMethod,
                  cleanedOldCount: shot.cleanedOldCount,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "chatgpt_app_read_ui",
    "Read the live Windows UI Automation accessibility tree and visible text from the Codex / ChatGPT Desktop App window.",
    {
      maxDepth: z.number().int().min(1).max(25).optional().describe("Max UI tree traversal depth (default 12)."),
      maxNodes: z.number().int().min(10).max(800).optional().describe("Max UI nodes to return (default 250)."),
      filterText: z.string().optional().describe("Optional case-insensitive filter on element name/value/type."),
    },
    async (args) => {
      try {
        const ui = await readChatGptUiTree(args);
        return jsonResult(ui);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "chatgpt_app_send_text",
    "Type/paste a message directly into the Codex / ChatGPT Desktop App composer and optionally press Enter (supports full Vietnamese/Unicode text).",
    {
      text: z.string().min(1).describe("Message text to enter into the Codex / ChatGPT Desktop App."),
      pressEnter: z.boolean().optional().describe("Press Enter after pasting to submit (default true)."),
      focusComposer: z.boolean().optional().describe("Locate and focus the composer input automatically (default true)."),
      waitAfterMs: z.number().int().min(100).max(10000).optional().describe("Milliseconds to wait after sending (default 500)."),
    },
    async (args) => {
      try {
        const res = await sendTextToChatGptApp(args);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "chatgpt_app_interact",
    "Interact directly with the Codex / ChatGPT Desktop App GUI: click by UI element name or window-relative (x, y), scroll, paste text, or send keyboard shortcuts.",
    {
      action: z
        .enum(["click", "double_click", "right_click", "scroll", "hotkey", "paste_text"])
        .describe("GUI interaction to perform."),
      elementName: z
        .string()
        .optional()
        .describe("UI Automation element Name or AutomationId to click (from chatgpt_app_read_ui)."),
      x: z.number().optional().describe("Window-relative X coordinate (pixels from left edge of app window)."),
      y: z.number().optional().describe("Window-relative Y coordinate (pixels from top edge of app window)."),
      keys: z
        .string()
        .optional()
        .describe("SendKeys syntax for action='hotkey' (e.g. '^n' for Ctrl+N, '{ENTER}', '{ESC}', '^+s')."),
      text: z.string().optional().describe("Text to paste when action='paste_text'."),
      scrollDelta: z
        .number()
        .int()
        .optional()
        .describe("Mouse wheel delta for action='scroll' (negative scrolls down, positive scrolls up; default -360)."),
    },
    async (args) => {
      try {
        const res = await interactWithChatGptApp(args);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // =========================================================================
  // LAYER 3: TWO-WAY PEER BRIDGE (ANTIGRAVITY <-> CODEX APP & CLAUDE CODE)
  // =========================================================================

  server.tool(
    "bridge_send",
    "Post a message, task, or reply into the shared two-way bridge for Codex App or Claude Code to read via `antigravity-bridge`.",
    {
      text: z.string().min(1).describe("Message content to send."),
      kind: z
        .enum(["task", "reply", "question", "status", "note"])
        .optional()
        .describe("Message kind (default 'task')."),
      replyTo: z.string().optional().describe("Optional message ID from bridge_read that this replies to."),
      threadId: z.string().optional().describe("Optional Codex threadId or Claude jobId."),
      waitForReplySeconds: z
        .number()
        .int()
        .min(0)
        .max(120)
        .optional()
        .describe("Optionally wait up to N seconds (max 120) for a linked reply."),
    },
    async ({ text, kind, replyTo, threadId, waitForReplySeconds }) => {
      try {
        const msg = postBridgeMessage({
          from: "antigravity",
          to: "chatgpt",
          kind: kind ?? "task",
          text,
          replyTo,
          threadId,
        });
        let reply = null;
        if (waitForReplySeconds && waitForReplySeconds > 0) {
          reply = await waitForBridgeReply({
            messageId: msg.id,
            forRole: "antigravity",
            timeoutMs: Math.min(waitForReplySeconds, 120) * 1000,
          });
        }
        return jsonResult({
          sent: msg,
          reply,
          bridgeFile: getBridgeFilePath(),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "bridge_read",
    "Read reports, questions, status updates, or replies pushed back from Codex App or Claude Code through the two-way bridge.",
    {
      unreadOnly: z.boolean().optional().describe("Return only unread messages (default false)."),
      sinceSeq: z.number().int().min(0).optional().describe("Return only messages with seq > sinceSeq."),
      limit: z.number().int().min(1).max(200).optional().describe("Max messages to return (default 30)."),
      markRead: z.boolean().optional().describe("Mark returned messages as read by Antigravity (default true)."),
      includeSelf: z.boolean().optional().describe("Include messages sent by Antigravity for full transcript view (default false)."),
    },
    async (args) => {
      try {
        const data = readBridgeMessages({
          forRole: "antigravity",
          ...args,
        });
        return jsonResult({
          ...data,
          bridgeFile: getBridgeFilePath(),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return { server, codex, claude };
}
