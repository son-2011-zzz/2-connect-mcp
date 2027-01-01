import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { getBridgeDir } from "./bridge-store.js";
import {
  appendTaskMetric,
  LiveStateManager,
  upsertProjectMemory,
  type LiveClaudeJobSnapshot,
  type LiveEventRecord,
} from "./live-state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const WAIT_TRIGGER_PATH = path.resolve(__dirname, "wait-trigger.js");
const BRIDGE_ENTRY_PATH = path.resolve(__dirname, "index.js");

export const SAFE_MAX_MCP_WAIT_MS = 120_000;

export const DEFAULT_CLAUDE_ALLOWED_TOOLS = [
  "Write",
  "Edit",
  "Read",
  "Bash",
  "Glob",
  "Grep",
  "mcp__antigravity-bridge__antigravity_report",
  "mcp__antigravity-bridge__antigravity_ask",
  "mcp__antigravity-bridge__antigravity_inbox",
].join(",");

export interface ClaudeTaskOptions {
  name?: string;
  prompt: string;
  cwd: string;
  model?: string;
  fallbackModel?: string;
  effort?: string;
  allowedTools?: string;
  permissionMode?: string;
  expectedFiles?: string[];
  maxRetries?: number;
  maxAutoContinues?: number;
  stallTimeoutSec?: number;
  injectBridgeHint?: boolean;
  projectKey?: string;
  wait?: boolean;
  timeoutMs?: number;
}

export interface ParsedStreamChunk {
  sessionId?: string;
  activity?: string;
  toolName?: string;
  textDelta?: string;
  finalResult?: string;
  isError?: boolean;
  numTurns?: number;
  permissionDenials?: unknown[];
}

interface InternalClaudeJob {
  snapshot: LiveClaudeJobSnapshot;
  prompt: string;
  fallbackModel: string | null;
  switchedToFallback: boolean;
  effort: string;
  allowedTools: string;
  permissionMode: string;
  maxRetries: number;
  maxAutoContinues: number;
  stallTimeoutMs: number;
  startedAtMs: number;
  hasStartedSession: boolean;
  activeProc: ChildProcessWithoutNullStreams | null;
  aborted: boolean;
  outputChunks: string[];
  lastSyncAtMs: number;
  donePromise: Promise<LiveClaudeJobSnapshot>;
  resolveDone: (snap: LiveClaudeJobSnapshot) => void;
}

const TRANSIENT_ERROR_REGEX =
  /(Upstream service temporarily unavailable|502 Bad Gateway|503 Service Unavailable|529|overloaded_error|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|rate[_\s-]?limit|stream stalled)/i;

const HEADLESS_SYSTEM_PROMPT = [
  "HEADLESS AUTOMATION MODE (2-connect-mcp v2.3):",
  "1. NEVER end a turn with only progress commentary or a plan without calling a tool — in headless `-p` mode, any assistant turn with no tool_use immediately terminates the run.",
  "2. Chain tool calls directly until ALL requested output files are completely written, validated, and reported via `mcp__antigravity-bridge__antigravity_report`.",
  "3. Do NOT waste turns exploring unrelated workspace directories or probing optional browser tools unless explicitly requested — start creating the requested output files immediately.",
  "4. Leave ZERO temporary/scratch files behind in the repository.",
].join(" ");

const CONTINUATION_PROMPT = [
  "Tiếp tục ngay bằng cách GỌI TOOL TRỰC TIẾP (Write/Edit/Bash) để tạo và hoàn thiện toàn bộ các file đích còn thiếu — KHÔNG trả lời văn bản đơn thuần khi chưa ghi xong file.",
  "Sau khi ghi xong và kiểm tra XML hợp lệ, hãy gọi `antigravity_report` rồi mới kết thúc.",
].join("\n");

const CLAUDE_BRIDGE_HINT = [
  "Bạn đã được cấp quyền gọi MCP `antigravity-bridge` (`antigravity_report`, `antigravity_ask`, `antigravity_inbox`). Hãy gọi `antigravity_report` để báo cáo ngắn gọn khi hoàn thành toàn bộ file.",
  "Lưu ý: Trong chế độ không tương tác, KHÔNG dừng lại để gửi tin nhắn tiến độ khi chưa gọi tool hoàn thiện file.",
].join("\n");

/**
 * Ensures a clean, self-contained MCP config JSON for `antigravity-bridge` exists
 * so Claude Code always loads our bridge in any working directory (even untrusted folders).
 */
export function ensureClaudeBridgeMcpConfig(): string {
  const cfgPath = path.join(getBridgeDir(), "claude-bridge-mcp.json");
  const payload = {
    mcpServers: {
      "antigravity-bridge": {
        command: process.execPath,
        args: [BRIDGE_ENTRY_PATH, "--role", "chatgpt"],
      },
    },
  };
  const serialized = JSON.stringify(payload, null, 2);
  try {
    if (!fs.existsSync(cfgPath) || fs.readFileSync(cfgPath, "utf8") !== serialized) {
      fs.writeFileSync(cfgPath, serialized, "utf8");
    }
  } catch {
    fs.writeFileSync(cfgPath, serialized, "utf8");
  }
  return cfgPath;
}

export function parseClaudeStreamLine(line: string): ParsedStreamChunk | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const out: ParsedStreamChunk = {};
  if (typeof obj.session_id === "string" && obj.session_id) {
    out.sessionId = obj.session_id;
  }

  const type = typeof obj.type === "string" ? obj.type : "";

  if (type === "system" && obj.subtype === "init") {
    out.activity = "Session initialized";
    return out;
  }

  if (type === "assistant") {
    const message = obj.message as Record<string, unknown> | undefined;
    const content = Array.isArray(message?.content) ? (message.content as Array<Record<string, unknown>>) : [];
    const texts: string[] = [];
    for (const block of content) {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        texts.push(block.text.trim());
      } else if (block.type === "tool_use" && typeof block.name === "string") {
        out.toolName = block.name;
        const inp = (block.input ?? {}) as Record<string, unknown>;
        const target =
          typeof inp.file_path === "string"
            ? path.basename(inp.file_path)
            : typeof inp.path === "string"
              ? path.basename(inp.path)
              : typeof inp.command === "string"
                ? inp.command.slice(0, 60)
                : "";
        out.activity = target ? `Tool ${block.name}(${target})` : `Tool ${block.name}`;
      }
    }
    if (texts.length > 0) {
      out.textDelta = texts.join("\n");
      if (!out.activity) {
        out.activity = `Assistant: ${out.textDelta.slice(0, 80)}`;
      }
    }
    return out;
  }

  if (type === "result") {
    out.isError = Boolean(obj.is_error);
    if (typeof obj.num_turns === "number") out.numTurns = obj.num_turns;
    if (Array.isArray(obj.permission_denials) && obj.permission_denials.length > 0) {
      out.permissionDenials = obj.permission_denials;
    }
    if (typeof obj.result === "string" && obj.result.trim().length > 0) {
      out.finalResult = obj.result;
    } else if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      out.finalResult = obj.errors.map(String).join("; ");
    }
    out.activity = out.isError ? "Result error" : "Result completed";
    return out;
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function checkMissingFiles(cwd: string, expectedFiles: string[]): string[] {
  return expectedFiles.filter((rel) => {
    const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel);
    try {
      return !fs.existsSync(abs) || fs.statSync(abs).size === 0;
    } catch {
      return true;
    }
  });
}

export function evaluateClaudeExit(params: {
  exitCode: number | null;
  output: string;
  cwd: string;
  expectedFiles: string[];
  stalled?: boolean;
  hadToolCallsInAttempt?: boolean;
}): {
  outcome: "completed" | "retry_transient" | "auto_continue" | "failed";
  missingExpectedFiles: string[];
  reason: string;
} {
  const combined = params.output.trim();
  const missingExpectedFiles = checkMissingFiles(params.cwd, params.expectedFiles);

  if (params.stalled || TRANSIENT_ERROR_REGEX.test(combined)) {
    return {
      outcome: "retry_transient",
      missingExpectedFiles,
      reason: params.stalled
        ? "Claude Code stream stalled with no activity; retrying."
        : "Transient upstream error detected in Claude Code output.",
    };
  }

  if (params.exitCode !== 0 && params.exitCode !== null) {
    return {
      outcome: "failed",
      missingExpectedFiles,
      reason: `Claude Code exited with non-zero code ${params.exitCode}.`,
    };
  }

  if (params.expectedFiles.length > 0 && missingExpectedFiles.length > 0) {
    return {
      outcome: "auto_continue",
      missingExpectedFiles,
      reason: `Claude Code exited early while expected file(s) are still missing: ${missingExpectedFiles.join(", ")}`,
    };
  }

  if (
    params.expectedFiles.length === 0 &&
    combined.length > 0 &&
    combined.length < 450 &&
    !params.hadToolCallsInAttempt &&
    /(Tiếp theo mình sẽ|Bước tiếp theo|I will now|Next,? I(?:'ll| will))/i.test(combined) &&
    !/(Đã hoàn (thành|tất)|completed|finished|summary|tổng kết)/i.test(combined)
  ) {
    return {
      outcome: "auto_continue",
      missingExpectedFiles,
      reason: "Claude Code emitted a mid-progress message without calling tools.",
    };
  }

  return {
    outcome: "completed",
    missingExpectedFiles,
    reason: "Task completed cleanly.",
  };
}

export class ClaudeCodeManager extends EventEmitter {
  private jobs = new Map<string, InternalClaudeJob>();
  private liveState: LiveStateManager;
  private allocateEventSeq: () => number;

  constructor(liveState: LiveStateManager, allocateEventSeq: () => number) {
    super();
    this.liveState = liveState;
    this.allocateEventSeq = allocateEventSeq;
  }

  private buildJobsMap(): Record<string, LiveClaudeJobSnapshot> {
    const out: Record<string, LiveClaudeJobSnapshot> = {};
    for (const [id, job] of this.jobs.entries()) {
      out[id] = { ...job.snapshot };
    }
    return out;
  }

  private emitClaudeEvent(
    method: string,
    job: InternalClaudeJob,
    summary: string,
    extra?: Record<string, unknown>,
  ): void {
    const seq = this.allocateEventSeq();
    const record: LiveEventRecord = {
      seq,
      timestamp: new Date().toISOString(),
      kind: "claude_event",
      method,
      jobId: job.snapshot.jobId,
      summary,
      params: {
        jobId: job.snapshot.jobId,
        sessionId: job.snapshot.sessionId,
        name: job.snapshot.name,
        status: job.snapshot.status,
        attempts: job.snapshot.attempts,
        retries: job.snapshot.retries,
        autoContinues: job.snapshot.autoContinues,
        toolCallsCount: job.snapshot.toolCallsCount,
        currentActivity: job.snapshot.currentActivity,
        missingExpectedFiles: job.snapshot.missingExpectedFiles,
        ...extra,
      },
    };
    this.liveState.appendEventLog(record);
    this.liveState.sync({
      latestEventSeq: seq,
      lastSignificantEvent: record,
      claudeJobs: this.buildJobsMap(),
    });
    this.emit("claude_event", record);
  }

  private syncLiveThrottled(job: InternalClaudeJob): void {
    const now = Date.now();
    if (now - job.lastSyncAtMs < 1000) return;
    job.lastSyncAtMs = now;
    this.liveState.sync({ claudeJobs: this.buildJobsMap() });
  }

  public async runTask(options: ClaudeTaskOptions): Promise<{
    job: LiveClaudeJobSnapshot;
    completed: boolean;
    timedOutWaiting: boolean;
    suggestedTriggerCommand?: string;
  }> {
    const jobId = `claude-${crypto.randomUUID().slice(0, 8)}`;
    const sessionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const cwd = path.resolve(options.cwd);
    const model = options.model || "omniai/gpt-6.3-astra";
    const expectedFiles = options.expectedFiles ?? [];
    const name = options.name || `Claude task (${path.basename(cwd)})`;

    let resolveDone!: (snap: LiveClaudeJobSnapshot) => void;
    const donePromise = new Promise<LiveClaudeJobSnapshot>((resolve) => {
      resolveDone = resolve;
    });

    const job: InternalClaudeJob = {
      snapshot: {
        jobId,
        sessionId,
        name,
        model,
        cwd,
        status: "running",
        attempts: 0,
        retries: 0,
        autoContinues: 0,
        toolCallsCount: 0,
        currentActivity: "Starting Claude Code...",
        expectedFiles,
        missingExpectedFiles: checkMissingFiles(cwd, expectedFiles),
        startedAt: now,
        updatedAt: now,
        completedAt: null,
        durationMs: 0,
        lastOutputTail: "",
        error: null,
      },
      prompt:
        options.injectBridgeHint !== false
          ? `${options.prompt}\n\n${CLAUDE_BRIDGE_HINT}`
          : options.prompt,
      fallbackModel:
        options.fallbackModel !== undefined
          ? options.fallbackModel || null
          : model === "omniai/gpt-6.3-astra"
            ? "OpenAI/gpt-6.3-astra"
            : null,
      switchedToFallback: false,
      effort: options.effort || "high",
      allowedTools: options.allowedTools || DEFAULT_CLAUDE_ALLOWED_TOOLS,
      permissionMode: options.permissionMode || "acceptEdits",
      maxRetries: Math.max(0, Math.min(options.maxRetries ?? 3, 6)),
      maxAutoContinues: Math.max(0, Math.min(options.maxAutoContinues ?? 10, 16)),
      stallTimeoutMs: Math.max(60, Math.min(options.stallTimeoutSec ?? 240, 900)) * 1000,
      startedAtMs: Date.now(),
      hasStartedSession: false,
      activeProc: null,
      aborted: false,
      outputChunks: [],
      lastSyncAtMs: 0,
      donePromise,
      resolveDone,
    };

    this.jobs.set(jobId, job);

    const memKey = options.projectKey || path.basename(cwd);
    upsertProjectMemory({
      key: memKey,
      projectCwd: cwd,
      addThreadId: jobId,
      addNote: `Started Claude Code job ${jobId} (session=${sessionId}, name=${name}, model=${model})`,
    });

    this.emitClaudeEvent("claude/started", job, `Claude Code started: ${name}`);

    void this.executeLoop(job, job.prompt, false);

    return this.awaitJobOrReturn(job, options.wait !== false, options.timeoutMs ?? 90_000);
  }

  /**
   * Multi-turn follow-up on an existing Claude Code job using its isolated `--resume <sessionId>`.
   */
  public async continueTask(options: {
    jobId: string;
    prompt: string;
    expectedFiles?: string[];
    wait?: boolean;
    timeoutMs?: number;
  }): Promise<{
    job: LiveClaudeJobSnapshot;
    completed: boolean;
    timedOutWaiting: boolean;
    suggestedTriggerCommand?: string;
  }> {
    const job = this.jobs.get(options.jobId);
    if (!job) {
      throw new Error(`Claude job "${options.jobId}" not found.`);
    }
    if (job.snapshot.status === "running") {
      throw new Error(`Claude job "${options.jobId}" is currently still running.`);
    }

    let resolveDone!: (snap: LiveClaudeJobSnapshot) => void;
    job.donePromise = new Promise<LiveClaudeJobSnapshot>((resolve) => {
      resolveDone = resolve;
    });
    job.resolveDone = resolveDone;
    job.aborted = false;
    job.startedAtMs = Date.now();
    if (options.expectedFiles) {
      job.snapshot.expectedFiles = options.expectedFiles;
      job.snapshot.missingExpectedFiles = checkMissingFiles(job.snapshot.cwd, options.expectedFiles);
    }
    job.snapshot.status = "running";
    job.snapshot.completedAt = null;
    job.snapshot.error = null;
    job.snapshot.currentActivity = "Resuming session for follow-up...";
    job.snapshot.updatedAt = new Date().toISOString();

    this.emitClaudeEvent("claude/continued", job, `Continuing Claude job ${job.snapshot.jobId} (session=${job.snapshot.sessionId})`);

    const followUp = `${options.prompt}\n\n${CLAUDE_BRIDGE_HINT}`;
    void this.executeLoop(job, followUp, true);

    return this.awaitJobOrReturn(job, options.wait !== false, options.timeoutMs ?? 90_000);
  }

  private async awaitJobOrReturn(
    job: InternalClaudeJob,
    wait: boolean,
    timeoutMs: number,
  ): Promise<{
    job: LiveClaudeJobSnapshot;
    completed: boolean;
    timedOutWaiting: boolean;
    suggestedTriggerCommand?: string;
  }> {
    if (!wait) {
      return {
        job: { ...job.snapshot },
        completed: false,
        timedOutWaiting: false,
        suggestedTriggerCommand: this.buildTriggerCommand(job.snapshot.jobId),
      };
    }

    const waitMs = Math.max(2000, Math.min(timeoutMs, SAFE_MAX_MCP_WAIT_MS));
    const finished = await Promise.race([
      job.donePromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs)),
    ]);

    return {
      job: { ...job.snapshot },
      completed: finished && job.snapshot.status === "completed",
      timedOutWaiting: !finished && job.snapshot.status === "running",
      ...(!finished && job.snapshot.status === "running"
        ? { suggestedTriggerCommand: this.buildTriggerCommand(job.snapshot.jobId) }
        : {}),
    };
  }

  private buildTriggerCommand(jobId: string): string {
    const seq = this.liveState.getSnapshot().latestEventSeq;
    return `node "${WAIT_TRIGGER_PATH}" --since-event-seq ${seq} --job ${jobId} --timeout 1800`;
  }

  private async executeLoop(
    job: InternalClaudeJob,
    initialPrompt: string,
    startWithResume: boolean,
  ): Promise<void> {
    let useResume = startWithResume;
    let currentPrompt = initialPrompt;
    let loopRetries = 0;
    let loopAutoContinues = 0;

    while (!job.aborted) {
      job.snapshot.attempts += 1;
      job.snapshot.currentActivity = useResume
        ? `Resuming session ${job.snapshot.sessionId.slice(0, 8)} (attempt #${job.snapshot.attempts})...`
        : `Running attempt #${job.snapshot.attempts}...`;
      job.snapshot.updatedAt = new Date().toISOString();
      this.liveState.sync({ claudeJobs: this.buildJobsMap() });

      const runRes = await this.spawnSingleClaudeRun(job, currentPrompt, useResume);
      if (job.aborted) break;

      job.hasStartedSession = true;
      const cleanSummary =
        runRes.summaryText.trim() ||
        (runRes.toolCallsInAttempt > 0
          ? `[Attempt #${job.snapshot.attempts}: executed ${runRes.toolCallsInAttempt} tool call(s); last activity: ${job.snapshot.currentActivity}]`
          : "");
      if (cleanSummary) {
        job.outputChunks.push(cleanSummary);
        job.snapshot.lastOutputTail = cleanSummary.slice(-2500);
      }
      job.snapshot.durationMs = Date.now() - job.startedAtMs;
      job.snapshot.updatedAt = new Date().toISOString();

      const evalRes = evaluateClaudeExit({
        exitCode: runRes.exitCode,
        output: (cleanSummary || "") + "\n" + runRes.rawStderr,
        cwd: job.snapshot.cwd,
        expectedFiles: job.snapshot.expectedFiles,
        stalled: runRes.stalled,
        hadToolCallsInAttempt: runRes.toolCallsInAttempt > 0,
      });
      job.snapshot.missingExpectedFiles = evalRes.missingExpectedFiles;

      if (evalRes.outcome === "completed") {
        job.snapshot.status = "completed";
        job.snapshot.completedAt = new Date().toISOString();
        job.snapshot.currentActivity = "Completed";
        job.snapshot.error = null;
        this.recordMetric(job, "completed");
        this.emitClaudeEvent("claude/completed", job, `Claude Code completed: ${job.snapshot.name}`, {
          durationMs: job.snapshot.durationMs,
          permissionDenials: runRes.permissionDenials,
        });
        job.resolveDone({ ...job.snapshot });
        return;
      }

      if (evalRes.outcome === "retry_transient" && loopRetries < job.maxRetries) {
        loopRetries += 1;
        job.snapshot.retries += 1;
        const delayMs = [5000, 12000, 25000, 35000][Math.min(loopRetries - 1, 3)];
        // On retry #2+, automatically fail over to fallbackModel if configured (e.g. OpenAI/gpt-6.3-astra)
        if (
          loopRetries >= 2 &&
          job.fallbackModel &&
          !job.switchedToFallback &&
          job.fallbackModel !== job.snapshot.model
        ) {
          const prevModel = job.snapshot.model;
          job.snapshot.model = job.fallbackModel;
          job.switchedToFallback = true;
          this.emitClaudeEvent(
            "claude/fallback_model",
            job,
            `Upstream ${prevModel} unavailable; switching to fallback model ${job.fallbackModel}`,
            { previousModel: prevModel, fallbackModel: job.fallbackModel },
          );
        }
        job.snapshot.currentActivity = `Transient error; retrying #${loopRetries}/${job.maxRetries} (${job.snapshot.model}) in ${delayMs / 1000}s`;
        this.emitClaudeEvent(
          "claude/retry",
          job,
          `Transient error (${evalRes.reason}); retrying #${loopRetries}/${job.maxRetries} on ${job.snapshot.model} in ${delayMs / 1000}s`,
          { delayMs, reason: evalRes.reason, model: job.snapshot.model },
        );
        await new Promise((r) => setTimeout(r, delayMs));
        if (job.aborted) break;
        useResume = runRes.gotSessionInit;
        currentPrompt = useResume ? CONTINUATION_PROMPT : initialPrompt;
        continue;
      }

      if (evalRes.outcome === "auto_continue" && loopAutoContinues < job.maxAutoContinues) {
        loopAutoContinues += 1;
        job.snapshot.autoContinues += 1;
        job.snapshot.currentActivity = `Auto-continuing #${loopAutoContinues}/${job.maxAutoContinues}`;
        this.emitClaudeEvent(
          "claude/auto_continue",
          job,
          `Auto-continuing #${loopAutoContinues}/${job.maxAutoContinues}: ${evalRes.reason}`,
          { reason: evalRes.reason },
        );
        useResume = true;
        currentPrompt =
          evalRes.missingExpectedFiles.length > 0
            ? `${CONTINUATION_PROMPT}\n\nCác file đích hiện chưa có hoặc còn trống: ${evalRes.missingExpectedFiles.join(", ")}`
            : CONTINUATION_PROMPT;
        continue;
      }

      job.snapshot.status = "failed";
      job.snapshot.completedAt = new Date().toISOString();
      job.snapshot.currentActivity = `Failed: ${evalRes.reason.slice(0, 100)}`;
      job.snapshot.error = evalRes.reason;
      this.recordMetric(job, "failed", evalRes.reason);
      this.emitClaudeEvent("claude/failed", job, `Claude Code failed: ${evalRes.reason}`, {
        error: evalRes.reason,
      });
      job.resolveDone({ ...job.snapshot });
      return;
    }

    job.snapshot.status = "stopped";
    job.snapshot.completedAt = new Date().toISOString();
    job.snapshot.currentActivity = "Stopped";
    job.snapshot.durationMs = Date.now() - job.startedAtMs;
    this.recordMetric(job, "stopped", "Stopped by Antigravity");
    this.emitClaudeEvent("claude/stopped", job, `Claude Code stopped: ${job.snapshot.name}`);
    job.resolveDone({ ...job.snapshot });
  }

  private spawnSingleClaudeRun(
    job: InternalClaudeJob,
    promptText: string,
    useResume: boolean,
  ): Promise<{
    exitCode: number | null;
    rawOutput: string;
    rawStderr: string;
    summaryText: string;
    stalled: boolean;
    gotSessionInit: boolean;
    toolCallsInAttempt: number;
    permissionDenials: unknown[];
  }> {
    return new Promise((resolve) => {
      const bin = process.env.CLAUDE_BIN || "claude";
      const mcpConfigPath = ensureClaudeBridgeMcpConfig();
      const args: string[] = [];
      if (useResume) {
        args.push("--resume", job.snapshot.sessionId);
      } else {
        args.push("--session-id", job.snapshot.sessionId);
      }
      args.push(
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--mcp-config",
        mcpConfigPath,
        "--strict-mcp-config",
        "--append-system-prompt",
        HEADLESS_SYSTEM_PROMPT,
        "--model",
        job.snapshot.model,
        "--effort",
        job.effort,
        "--permission-mode",
        job.permissionMode,
        "--allowedTools",
        job.allowedTools,
      );

      let rawOutput = "";
      let rawStderr = "";
      const textParts: string[] = [];
      let finalResult = "";
      let stalled = false;
      let gotSessionInit = false;
      let toolCallsInAttempt = 0;
      const permissionDenials: unknown[] = [];

      const proc = spawn(bin, args, {
        cwd: job.snapshot.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env },
      });
      job.activeProc = proc;

      const killProcTree = () => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        if (process.platform === "win32" && proc.pid) {
          try {
            spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
              stdio: "ignore",
              windowsHide: true,
            }).unref();
          } catch {
            // ignore
          }
        }
      };

      let stallTimer: NodeJS.Timeout | null = null;
      const resetStallTimer = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          stalled = true;
          rawStderr += `\n[watchdog] Claude Code stream stalled for ${job.stallTimeoutMs / 1000}s; killing process for retry.`;
          killProcTree();
        }, job.stallTimeoutMs);
      };
      resetStallTimer();

      const rlOut = readline.createInterface({ input: proc.stdout });
      rlOut.on("line", (line) => {
        resetStallTimer();
        rawOutput += line + "\n";
        const parsed = parseClaudeStreamLine(line);
        if (!parsed) {
          if (line.trim()) textParts.push(line.trim());
          return;
        }
        if (parsed.sessionId) {
          job.snapshot.sessionId = parsed.sessionId;
          gotSessionInit = true;
        }
        if (parsed.toolName) {
          toolCallsInAttempt += 1;
          job.snapshot.toolCallsCount += 1;
          if (job.snapshot.expectedFiles.length > 0) {
            job.snapshot.missingExpectedFiles = checkMissingFiles(
              job.snapshot.cwd,
              job.snapshot.expectedFiles,
            );
          }
        }
        if (parsed.activity) {
          job.snapshot.currentActivity = parsed.activity;
        }
        if (parsed.textDelta) {
          textParts.push(parsed.textDelta);
          job.snapshot.lastOutputTail = textParts.join("\n").slice(-2500);
        }
        if (parsed.permissionDenials) {
          permissionDenials.push(...parsed.permissionDenials);
        }
        if (parsed.finalResult !== undefined) {
          finalResult = parsed.finalResult;
          job.snapshot.lastOutputTail = finalResult.slice(-2500);
        }
        job.snapshot.durationMs = Date.now() - job.startedAtMs;
        job.snapshot.updatedAt = new Date().toISOString();
        this.syncLiveThrottled(job);
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk: string) => {
        resetStallTimer();
        rawStderr += chunk;
      });

      proc.on("error", (err) => {
        if (stallTimer) clearTimeout(stallTimer);
        job.activeProc = null;
        resolve({
          exitCode: 1,
          rawOutput,
          rawStderr: rawStderr + `\n[spawn error] ${err.message}`,
          summaryText: finalResult || textParts.join("\n"),
          stalled,
          gotSessionInit,
          toolCallsInAttempt,
          permissionDenials,
        });
      });

      proc.on("close", (code) => {
        if (stallTimer) clearTimeout(stallTimer);
        job.activeProc = null;
        resolve({
          exitCode: code,
          rawOutput,
          rawStderr,
          summaryText: finalResult || textParts.join("\n"),
          stalled,
          gotSessionInit,
          toolCallsInAttempt,
          permissionDenials,
        });
      });

      try {
        proc.stdin.write(promptText, "utf8");
        proc.stdin.end();
      } catch (err) {
        rawStderr += `\n[stdin error] ${err instanceof Error ? err.message : String(err)}`;
      }
    });
  }

  private recordMetric(
    job: InternalClaudeJob,
    status: "completed" | "failed" | "stopped",
    note?: string,
  ): void {
    appendTaskMetric({
      timestamp: new Date().toISOString(),
      agent: "claude",
      id: job.snapshot.jobId,
      name: job.snapshot.name,
      model: job.snapshot.model,
      cwd: job.snapshot.cwd,
      status,
      durationMs: Date.now() - job.startedAtMs,
      retries: job.snapshot.retries,
      autoContinues: job.snapshot.autoContinues,
      autoApprovals: 0,
      escalations: 0,
      outputChars: job.snapshot.lastOutputTail.length,
      note,
    });
  }

  public stopTask(jobId: string): { ok: boolean; status: string } {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`Claude job "${jobId}" not found.`);
    job.aborted = true;
    const p = job.activeProc;
    if (p) {
      try {
        p.kill();
      } catch {
        // ignore
      }
      if (process.platform === "win32" && p.pid) {
        try {
          spawn("taskkill", ["/PID", String(p.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          }).unref();
        } catch {
          // ignore
        }
      }
    }
    return { ok: true, status: "stopping" };
  }

  public getJob(jobId: string): LiveClaudeJobSnapshot | null {
    const job = this.jobs.get(jobId);
    return job ? { ...job.snapshot } : null;
  }

  public listJobs(): LiveClaudeJobSnapshot[] {
    return Array.from(this.jobs.values()).map((j) => ({ ...j.snapshot }));
  }

  public dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.snapshot.status === "running") {
        try {
          this.stopTask(job.snapshot.jobId);
        } catch {
          // ignore
        }
      }
    }
  }
}
