import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { EventEmitter } from "node:events";
import { promisify } from "node:util";
import { ApprovalPolicyEngine, type ApprovalPolicyConfig } from "./approval-policy.js";
import { getBridgeDir, getBridgeFilePath, readBridgeMessages, type BridgeMessage } from "./bridge-store.js";
import {
  appendTaskMetric,
  getEventsLogPath,
  getLiveStatePath,
  getMetricsFilePath,
  getMetricsSummary,
  LiveStateManager,
  readProjectMemory,
  readRecentEventLog,
  upsertProjectMemory,
  type LiveEventRecord,
  type LivePendingSnapshot,
  type LiveThreadSnapshot,
} from "./live-state.js";
import { SAFE_MAX_MCP_WAIT_MS, WAIT_TRIGGER_PATH } from "./claude-runner.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_BRIDGE_DEVELOPER_INSTRUCTIONS = [
  "You are collaborating two-way with Antigravity (the user's primary orchestrator) through the `antigravity-bridge` MCP server.",
  "- Call `antigravity_report` when you complete a milestone, finish a task, or hit a blocker (include a concise summary, changed files, and test results).",
  "- Call `antigravity_ask` if you need an architectural decision, clarification, or user preference before proceeding.",
  "- Check `antigravity_inbox` if you expect follow-up instructions from Antigravity.",
].join("\n");

export interface BufferedEvent {
  seq: number;
  timestamp: string;
  kind: "notification" | "server_request" | "auto_approval" | "claude_event" | "system";
  method: string;
  threadId?: string;
  turnId?: string;
  jobId?: string;
  requestId?: string | number;
  params: unknown;
}

export interface PendingServerRequest {
  idKey: string;
  rawId: string | number;
  method: string;
  threadId?: string;
  turnId?: string;
  reason?: string;
  params: unknown;
  receivedAt: string;
}

export interface ThreadRuntimeState {
  threadId: string;
  name?: string;
  cwd?: string;
  goal?: string;
  loaded: boolean;
  activeTurnId: string | null;
  status: string;
  lastAgentMessage: string;
  streamingDelta: string;
  lastPlan: unknown;
  lastDiff: unknown;
  lastUpdatedAt: string;
  lastCompletedTurnId: string | null;
  model?: string;
  turnStartedAtMs?: number;
  turnAutoApprovals: number;
  turnEscalations: number;
}

export interface BatchTaskInput {
  name: string;
  prompt: string;
  cwd?: string;
  model?: string;
  effort?: string;
  sandbox?: string;
  approvalPolicy?: string;
  developerInstructions?: string;
  injectBridgeProtocol?: boolean;
  projectKey?: string;
}

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const MAX_EVENTS = 2000;
const MAX_STDERR_LINES = 80;
const SIGNIFICANT_METHODS = new Set([
  "turn/started",
  "turn/completed",
  "turn/diff/updated",
  "turn/plan/updated",
  "error",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
  "item/permissions/requestApproval",
  "mcpServer/elicitation/request",
  "app-server/connected",
  "app-server/exited",
  "app-server/error",
  "approval/auto_accepted",
  "server_request/responded",
  "claude/started",
  "claude/continued",
  "claude/retry",
  "claude/auto_continue",
  "claude/completed",
  "claude/failed",
  "claude/stopped",
]);

export class CodexAppServerClient extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private initialized = false;
  private connecting: Promise<void> | null = null;
  private nextId = 1;
  private pendingRpc = new Map<number, PendingRpc>();
  private pendingServerRequests = new Map<string, PendingServerRequest>();
  private events: BufferedEvent[] = [];
  private nextEventSeq = 1;
  private threadStates = new Map<string, ThreadRuntimeState>();
  private stderrLines: string[] = [];
  private serverInfo: unknown = null;
  private liveSyncTimer: NodeJS.Timeout | null = null;

  public readonly policy: ApprovalPolicyEngine;
  public readonly liveState: LiveStateManager;

  constructor() {
    super();
    this.policy = new ApprovalPolicyEngine();
    this.liveState = new LiveStateManager(this.policy.getConfig().mode);
    this.syncLiveState(null);
  }

  public allocateEventSeq(): number {
    return this.nextEventSeq++;
  }

  /**
   * Feeds external agent events (e.g. Claude Code completions/retries) into the unified
   * event ring buffer so `watch_wait_event` wakes immediately on BOTH Codex and Claude events.
   */
  public ingestExternalEvent(record: LiveEventRecord): void {
    const full: BufferedEvent = {
      seq: record.seq,
      timestamp: record.timestamp,
      kind: record.kind,
      method: record.method,
      threadId: record.threadId,
      turnId: record.turnId,
      jobId: record.jobId,
      requestId: record.requestId,
      params: record.params ?? {},
    };
    this.events.push(full);
    if (this.events.length > MAX_EVENTS) {
      this.events = this.events.slice(-MAX_EVENTS);
    }
    this.emit("event", full);
  }

  private getOrCreateThreadState(threadId: string): ThreadRuntimeState {
    let st = this.threadStates.get(threadId);
    if (!st) {
      st = {
        threadId,
        loaded: false,
        activeTurnId: null,
        status: "idle",
        lastAgentMessage: "",
        streamingDelta: "",
        lastPlan: null,
        lastDiff: null,
        lastUpdatedAt: new Date().toISOString(),
        lastCompletedTurnId: null,
        turnAutoApprovals: 0,
        turnEscalations: 0,
      };
      this.threadStates.set(threadId, st);
    }
    return st;
  }

  private buildLiveThreadsMap(): Record<string, LiveThreadSnapshot> {
    const out: Record<string, LiveThreadSnapshot> = {};
    for (const [id, st] of this.threadStates.entries()) {
      out[id] = {
        threadId: st.threadId,
        name: st.name,
        cwd: st.cwd,
        goal: st.goal,
        loaded: st.loaded,
        activeTurnId: st.activeTurnId,
        status: st.status,
        lastAgentMessage: st.lastAgentMessage.slice(-1500),
        streamingDelta: st.streamingDelta.slice(-800),
        hasPlan: st.lastPlan !== null,
        hasDiff: st.lastDiff !== null,
        lastUpdatedAt: st.lastUpdatedAt,
        lastCompletedTurnId: st.lastCompletedTurnId,
      };
    }
    return out;
  }

  private buildPendingSnapshots(): LivePendingSnapshot[] {
    return Array.from(this.pendingServerRequests.values()).map((r) => ({
      idKey: r.idKey,
      method: r.method,
      threadId: r.threadId,
      turnId: r.turnId,
      reason: r.reason,
      receivedAt: r.receivedAt,
      params: r.params,
    }));
  }

  private syncLiveState(significantEvent?: LiveEventRecord | null): void {
    if (this.liveSyncTimer) {
      clearTimeout(this.liveSyncTimer);
      this.liveSyncTimer = null;
    }
    this.liveState.sync({
      connected: this.initialized && this.proc !== null,
      latestEventSeq: this.nextEventSeq - 1,
      ...(significantEvent !== undefined ? { lastSignificantEvent: significantEvent } : {}),
      policyMode: this.policy.getConfig().mode,
      threads: this.buildLiveThreadsMap(),
      pendingRequests: this.buildPendingSnapshots(),
    });
  }

  private scheduleLiveSync(): void {
    if (this.liveSyncTimer) return;
    this.liveSyncTimer = setTimeout(() => {
      this.liveSyncTimer = null;
      this.syncLiveState();
    }, 300);
  }

  private pushEvent(ev: Omit<BufferedEvent, "seq" | "timestamp">): BufferedEvent {
    const full: BufferedEvent = {
      seq: this.nextEventSeq++,
      timestamp: new Date().toISOString(),
      ...ev,
    };
    this.events.push(full);
    if (this.events.length > MAX_EVENTS) {
      this.events = this.events.slice(-MAX_EVENTS);
    }

    const isSignificant =
      full.kind === "server_request" ||
      full.kind === "auto_approval" ||
      SIGNIFICANT_METHODS.has(full.method);

    if (isSignificant) {
      const record: LiveEventRecord = {
        seq: full.seq,
        timestamp: full.timestamp,
        kind: full.kind,
        method: full.method,
        threadId: full.threadId,
        turnId: full.turnId,
        requestId: full.requestId,
        summary: summarizeEvent(full),
        params: compactEventParams(full.params),
      };
      this.liveState.appendEventLog(record);
      this.syncLiveState(record);
    } else {
      this.scheduleLiveSync();
    }

    this.emit("event", full);
    return full;
  }

  public async ensureConnected(): Promise<void> {
    if (this.proc && this.initialized && this.proc.exitCode === null) {
      return;
    }
    if (this.connecting) {
      return this.connecting;
    }
    this.connecting = this.connectInternal().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectInternal(): Promise<void> {
    this.cleanupProcess();

    const customBin = process.env.CODEX_BIN;
    let proc: ChildProcessWithoutNullStreams;
    if (customBin) {
      proc = spawn(customBin, ["app-server", "--listen", "stdio://"], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } else if (process.platform === "win32") {
      proc = spawn("cmd.exe", ["/d", "/s", "/c", "codex.cmd", "app-server", "--listen", "stdio://"], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } else {
      proc = spawn("codex", ["app-server", "--listen", "stdio://"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    }

    this.proc = proc;
    this.initialized = false;

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => this.handleStdoutLine(line));

    const rlErr = readline.createInterface({ input: proc.stderr });
    rlErr.on("line", (line) => {
      if (!line.trim()) return;
      this.stderrLines.push(line);
      if (this.stderrLines.length > MAX_STDERR_LINES) {
        this.stderrLines = this.stderrLines.slice(-MAX_STDERR_LINES);
      }
    });

    proc.on("exit", (code, signal) => {
      this.initialized = false;
      this.proc = null;
      this.pushEvent({
        kind: "system",
        method: "app-server/exited",
        params: { code, signal },
      });
      for (const [id, pending] of this.pendingRpc.entries()) {
        clearTimeout(pending.timer);
        pending.reject(
          new Error(`codex app-server exited (code=${code}, signal=${signal}) while waiting for ${pending.method}`),
        );
        this.pendingRpc.delete(id);
      }
    });

    proc.on("error", (err) => {
      this.initialized = false;
      this.pushEvent({
        kind: "system",
        method: "app-server/error",
        params: { message: err.message },
      });
    });

    const initResult = await this.rawCall(
      "initialize",
      {
        clientInfo: {
          name: "2-connect-mcp",
          title: "Antigravity 2-Connect MCP (Dual-Agent Codex + Claude Bridge)",
          version: "2.2.0",
        },
        capabilities: {
          experimentalApi: true,
        },
      },
      20000,
    );

    this.serverInfo = initResult;
    this.sendRaw({ jsonrpc: "2.0", method: "initialized", params: {} });
    this.initialized = true;
    this.pushEvent({
      kind: "system",
      method: "app-server/connected",
      params: { serverInfo: initResult },
    });
  }

  private cleanupProcess(): void {
    if (this.liveSyncTimer) {
      clearTimeout(this.liveSyncTimer);
      this.liveSyncTimer = null;
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try {
        p.stdin.end();
      } catch {
        // ignore
      }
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
    this.initialized = false;
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error("codex app-server stdin is not writable");
    }
    this.proc.stdin.write(JSON.stringify(payload) + "\n");
  }

  private rawCall(method: string, params: unknown, timeoutMs = 30000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`RPC timeout after ${timeoutMs}ms for method "${method}"`));
      }, timeoutMs);

      this.pendingRpc.set(id, { method, resolve, reject, timer });
      try {
        this.sendRaw({
          jsonrpc: "2.0",
          id,
          method,
          params: params ?? {},
        });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public async call<T = unknown>(method: string, params?: unknown, timeoutMs = 30000): Promise<T> {
    await this.ensureConnected();
    return (await this.rawCall(method, params, timeoutMs)) as T;
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";

    // Case 1: Response to our client request
    if (hasId && !hasMethod) {
      const numId = typeof msg.id === "number" ? msg.id : Number(msg.id);
      const pending = this.pendingRpc.get(numId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRpc.delete(numId);
      if (msg.error) {
        const errObj = msg.error as { message?: string; code?: number; data?: unknown };
        pending.reject(
          new Error(
            `Codex RPC error (${errObj.code ?? "unknown"}) on ${pending.method}: ${errObj.message ?? JSON.stringify(errObj)}`,
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Case 2: Server-initiated request (approvals, user input, elicitation)
    if (hasId && hasMethod) {
      const rawId = msg.id as string | number;
      const idKey = String(rawId);
      const method = msg.method as string;
      const params = (msg.params ?? {}) as Record<string, unknown>;
      const threadId = extractThreadId(params);
      const turnId = extractTurnId(params);
      const threadCwd = threadId ? this.threadStates.get(threadId)?.cwd : undefined;

      const evaluation = this.policy.evaluate(method, params, threadCwd);
      this.liveState.recordAudit({
        timestamp: new Date().toISOString(),
        method,
        threadId,
        action: evaluation.action,
        reason: evaluation.reason,
        matchedRule: evaluation.matchedRule,
      });

      if (evaluation.action === "auto_accept" && (evaluation.decision || evaluation.customResult)) {
        const responsePayload = evaluation.customResult ?? { decision: evaluation.decision };
        try {
          this.sendRaw({
            jsonrpc: "2.0",
            id: rawId,
            result: responsePayload,
          });
          if (threadId) {
            const st = this.getOrCreateThreadState(threadId);
            st.turnAutoApprovals += 1;
          }
          this.pushEvent({
            kind: "auto_approval",
            method: "approval/auto_accepted",
            threadId,
            turnId,
            requestId: rawId,
            params: {
              originalMethod: method,
              result: responsePayload,
              reason: evaluation.reason,
              matchedRule: evaluation.matchedRule,
            },
          });
          return;
        } catch {
          // Fall through to escalate if sending response failed
        }
      }

      const req: PendingServerRequest = {
        idKey,
        rawId,
        method,
        threadId,
        turnId,
        reason: evaluation.reason,
        params,
        receivedAt: new Date().toISOString(),
      };
      this.pendingServerRequests.set(idKey, req);
      if (threadId) {
        const st = this.getOrCreateThreadState(threadId);
        st.turnEscalations += 1;
        st.status = `awaiting_${method}`;
        st.lastUpdatedAt = new Date().toISOString();
      }
      this.pushEvent({
        kind: "server_request",
        method,
        threadId,
        turnId,
        requestId: rawId,
        params: { ...params, _escalationReason: evaluation.reason },
      });
      this.emit("server_request", req);
      return;
    }

    // Case 3: Server notification
    if (hasMethod) {
      const method = msg.method as string;
      const params = (msg.params ?? {}) as Record<string, unknown>;
      const threadId = extractThreadId(params);
      const turnId = extractTurnId(params);

      if (threadId) {
        this.updateThreadStateFromNotification(threadId, turnId, method, params);
      }

      this.pushEvent({
        kind: "notification",
        method,
        threadId,
        turnId,
        params,
      });
    }
  }

  private updateThreadStateFromNotification(
    threadId: string,
    turnId: string | undefined,
    method: string,
    params: Record<string, unknown>,
  ): void {
    const st = this.getOrCreateThreadState(threadId);
    st.lastUpdatedAt = new Date().toISOString();

    if (method === "thread/started") {
      st.loaded = true;
      const threadObj = params.thread as Record<string, unknown> | undefined;
      if (typeof threadObj?.cwd === "string") {
        st.cwd = threadObj.cwd;
        this.policy.registerWorkspace(threadObj.cwd);
      }
    } else if (method === "thread/name/updated" && typeof params.name === "string") {
      st.name = params.name;
    } else if (method === "thread/status/changed") {
      const status = params.status;
      st.status = typeof status === "string" ? status : JSON.stringify(status);
    } else if (method === "turn/started") {
      const t = (params.turn as Record<string, unknown> | undefined)?.id ?? turnId;
      st.activeTurnId = typeof t === "string" ? t : st.activeTurnId;
      st.status = "running";
      st.streamingDelta = "";
      st.turnStartedAtMs = Date.now();
      st.turnAutoApprovals = 0;
      st.turnEscalations = 0;
    } else if (method === "item/agentMessage/delta") {
      const delta = typeof params.delta === "string" ? params.delta : "";
      st.streamingDelta += delta;
    } else if (method === "item/completed") {
      const item = params.item as Record<string, unknown> | undefined;
      if (item && item.type === "agentMessage") {
        const text = extractAgentMessageText(item);
        if (text) {
          st.lastAgentMessage = text;
          st.streamingDelta = text;
        }
      }
    } else if (method === "turn/plan/updated") {
      st.lastPlan = params;
    } else if (method === "turn/diff/updated") {
      st.lastDiff = params;
    } else if (method === "turn/completed") {
      const turnObj = params.turn as Record<string, unknown> | undefined;
      const completedId = (typeof turnObj?.id === "string" ? turnObj.id : turnId) ?? null;
      if (st.streamingDelta && !st.lastAgentMessage) {
        st.lastAgentMessage = st.streamingDelta;
      }
      st.lastCompletedTurnId = completedId;
      st.activeTurnId = null;
      st.status = typeof turnObj?.status === "string" ? turnObj.status : "completed";

      const durationMs =
        typeof turnObj?.durationMs === "number"
          ? turnObj.durationMs
          : st.turnStartedAtMs
            ? Date.now() - st.turnStartedAtMs
            : 0;
      const metricStatus =
        st.status === "failed"
          ? "failed"
          : st.status === "interrupted"
            ? "interrupted"
            : "completed";
      appendTaskMetric({
        timestamp: new Date().toISOString(),
        agent: "codex",
        id: threadId,
        name: st.name,
        model: st.model,
        cwd: st.cwd,
        status: metricStatus,
        durationMs,
        retries: 0,
        autoContinues: 0,
        autoApprovals: st.turnAutoApprovals,
        escalations: st.turnEscalations,
        outputChars: (st.lastAgentMessage || st.streamingDelta).length,
      });
    }
  }

  public updateApprovalPolicy(patch: Partial<Omit<ApprovalPolicyConfig, "updatedAt">>): ApprovalPolicyConfig {
    const updated = this.policy.updateConfig(patch);
    this.syncLiveState();
    return updated;
  }

  public respondServerRequest(requestId: string | number, result: unknown): PendingServerRequest {
    const key = String(requestId);
    const req = this.pendingServerRequests.get(key);
    if (!req) {
      throw new Error(`No pending server request found with id "${key}"`);
    }
    this.sendRaw({
      jsonrpc: "2.0",
      id: req.rawId,
      result,
    });
    this.pendingServerRequests.delete(key);
    if (req.threadId) {
      const st = this.threadStates.get(req.threadId);
      if (st && st.status.startsWith("awaiting_")) {
        st.status = "running";
      }
    }
    this.pushEvent({
      kind: "system",
      method: "server_request/responded",
      threadId: req.threadId,
      turnId: req.turnId,
      requestId: req.rawId,
      params: { originalMethod: req.method, result },
    });
    return req;
  }

  public getPendingServerRequests(threadId?: string): PendingServerRequest[] {
    const all = Array.from(this.pendingServerRequests.values());
    return threadId ? all.filter((r) => r.threadId === threadId) : all;
  }

  public async listThreads(params?: {
    limit?: number;
    cwd?: string;
    searchTerm?: string;
    archived?: boolean;
    cursor?: string;
  }): Promise<unknown> {
    return this.call("thread/list", {
      limit: params?.limit ?? 20,
      ...(params?.cwd ? { cwd: params.cwd } : {}),
      ...(params?.searchTerm ? { searchTerm: params.searchTerm } : {}),
      ...(typeof params?.archived === "boolean" ? { archived: params.archived } : {}),
      ...(params?.cursor ? { cursor: params.cursor } : {}),
    });
  }

  public async readThread(threadId: string, includeTurns = true): Promise<unknown> {
    const res = await this.call("thread/read", { threadId, includeTurns });
    const threadObj = ((res as Record<string, unknown>)?.thread ?? res) as Record<string, unknown>;
    if (threadObj && typeof threadObj.cwd === "string") {
      const st = this.getOrCreateThreadState(threadId);
      st.cwd = threadObj.cwd;
      this.policy.registerWorkspace(threadObj.cwd);
    }
    return res;
  }

  public async startThread(params?: {
    cwd?: string;
    model?: string;
    approvalPolicy?: string;
    sandbox?: string;
    name?: string;
    goal?: string;
    developerInstructions?: string;
    injectBridgeProtocol?: boolean;
    projectKey?: string;
  }): Promise<{ threadId: string; injectedBridgeProtocol: boolean; raw: unknown }> {
    if (params?.cwd) {
      this.policy.registerWorkspace(params.cwd);
    }

    const shouldInject = params?.injectBridgeProtocol !== false;
    const combinedInstructions = [
      shouldInject ? DEFAULT_BRIDGE_DEVELOPER_INSTRUCTIONS : "",
      params?.developerInstructions?.trim() ?? "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const res = (await this.call("thread/start", {
      ...(params?.cwd ? { cwd: params.cwd } : {}),
      ...(params?.model ? { model: params.model } : {}),
      ...(params?.approvalPolicy ? { approvalPolicy: params.approvalPolicy } : {}),
      ...(params?.sandbox ? { sandbox: params.sandbox } : {}),
      ...(combinedInstructions ? { developerInstructions: combinedInstructions } : {}),
    })) as Record<string, unknown>;

    const threadObj = (res.thread as Record<string, unknown> | undefined) ?? res;
    const threadId = String(threadObj.id ?? "");
    if (threadId) {
      const st = this.getOrCreateThreadState(threadId);
      st.loaded = true;
      st.cwd = params?.cwd ?? (typeof threadObj.cwd === "string" ? threadObj.cwd : undefined);
      st.name = params?.name;
      st.goal = params?.goal;
      st.model = params?.model ?? (typeof threadObj.model === "string" ? threadObj.model : undefined);
      if (st.cwd) this.policy.registerWorkspace(st.cwd);

      if (params?.name) {
        try {
          await this.call("thread/name/set", { threadId, name: params.name });
        } catch {
          // non-fatal if naming fails
        }
      }

      const memKey = params?.projectKey || (st.cwd ? path.basename(path.resolve(st.cwd)) : "default");
      upsertProjectMemory({
        key: memKey,
        projectCwd: st.cwd,
        addThreadId: threadId,
        addNote: `Started Codex thread ${threadId}${params?.name ? ` (${params.name})` : ""}${params?.goal ? `: ${params.goal}` : ""}`,
      });
      this.syncLiveState();
    }
    return { threadId, injectedBridgeProtocol: shouldInject, raw: res };
  }

  public async resumeThread(
    threadId: string,
    params?: {
      cwd?: string;
      model?: string;
      approvalPolicy?: string;
      sandbox?: string;
    },
  ): Promise<unknown> {
    if (params?.cwd) this.policy.registerWorkspace(params.cwd);
    const res = await this.call("thread/resume", {
      threadId,
      ...(params?.cwd ? { cwd: params.cwd } : {}),
      ...(params?.model ? { model: params.model } : {}),
      ...(params?.approvalPolicy ? { approvalPolicy: params.approvalPolicy } : {}),
      ...(params?.sandbox ? { sandbox: params.sandbox } : {}),
    });
    const st = this.getOrCreateThreadState(threadId);
    st.loaded = true;
    const threadObj = ((res as Record<string, unknown>)?.thread ?? res) as Record<string, unknown>;
    if (params?.cwd) st.cwd = params.cwd;
    else if (typeof threadObj?.cwd === "string") st.cwd = threadObj.cwd;
    if (st.cwd) this.policy.registerWorkspace(st.cwd);
    this.syncLiveState();
    return res;
  }

  public async sendMessage(options: {
    threadId: string;
    text: string;
    cwd?: string;
    model?: string;
    effort?: string;
    approvalPolicy?: string;
    wait?: boolean;
    timeoutMs?: number;
  }): Promise<{
    threadId: string;
    turnId: string | null;
    completed: boolean;
    stillRunning: boolean;
    timedOutWaiting: boolean;
    awaitingApproval: PendingServerRequest[];
    agentReply: string;
    lastPlan: unknown;
    lastDiff: unknown;
    latestSeq: number;
    latestBridgeSeq: number;
    suggestedTriggerCommand?: string;
    rawTurnStart: unknown;
  }> {
    const st = this.getOrCreateThreadState(options.threadId);
    if (options.cwd) {
      st.cwd = options.cwd;
      this.policy.registerWorkspace(options.cwd);
    }
    if (options.model) st.model = options.model;
    if (!st.loaded) {
      await this.resumeThread(options.threadId, {
        cwd: options.cwd,
        model: options.model,
        approvalPolicy: options.approvalPolicy,
      });
    }

    st.streamingDelta = "";
    st.lastAgentMessage = "";
    const startSeq = this.nextEventSeq - 1;

    const rawTurnStart = (await this.call("turn/start", {
      threadId: options.threadId,
      input: [{ type: "text", text: options.text }],
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.approvalPolicy ? { approvalPolicy: options.approvalPolicy } : {}),
    })) as Record<string, unknown>;

    const turnObj = rawTurnStart.turn as Record<string, unknown> | undefined;
    const turnId = (typeof turnObj?.id === "string" ? turnObj.id : st.activeTurnId) ?? null;
    if (turnId) {
      st.activeTurnId = turnId;
      st.status = "running";
    }
    this.syncLiveState();

    const makeTriggerCmd = (evSeq: number, brSeq: number) =>
      `node "${WAIT_TRIGGER_PATH}" --since-event-seq ${evSeq} --since-bridge-seq ${brSeq} --thread ${options.threadId} --timeout 1800`;

    const wait = options.wait !== false;
    if (!wait) {
      const brSeq = readBridgeMessages({ forRole: "antigravity", markRead: false, limit: 1 }).latestSeq;
      const evSeq = this.nextEventSeq - 1;
      return {
        threadId: options.threadId,
        turnId,
        completed: false,
        stillRunning: true,
        timedOutWaiting: false,
        awaitingApproval: this.getPendingServerRequests(options.threadId),
        agentReply: st.streamingDelta || st.lastAgentMessage,
        lastPlan: st.lastPlan,
        lastDiff: st.lastDiff,
        latestSeq: evSeq,
        latestBridgeSeq: brSeq,
        suggestedTriggerCommand: makeTriggerCmd(evSeq, brSeq),
        rawTurnStart,
      };
    }

    // Clamp wait to SAFE_MAX_MCP_WAIT_MS (120s) so Antigravity's 180s MCP tool timeout never triggers
    const safeTimeoutMs = Math.max(5000, Math.min(options.timeoutMs ?? 90_000, SAFE_MAX_MCP_WAIT_MS));
    const completed = await this.waitForTurnOrApproval(options.threadId, turnId, startSeq, safeTimeoutMs);
    const pending = this.getPendingServerRequests(options.threadId);
    const stillRunning = !completed && pending.length === 0;
    const evSeq = this.nextEventSeq - 1;
    const brSeq = readBridgeMessages({ forRole: "antigravity", markRead: false, limit: 1 }).latestSeq;

    return {
      threadId: options.threadId,
      turnId: turnId ?? st.lastCompletedTurnId,
      completed,
      stillRunning,
      timedOutWaiting: stillRunning,
      awaitingApproval: pending,
      agentReply: st.lastAgentMessage || st.streamingDelta,
      lastPlan: st.lastPlan,
      lastDiff: st.lastDiff,
      latestSeq: evSeq,
      latestBridgeSeq: brSeq,
      ...(stillRunning ? { suggestedTriggerCommand: makeTriggerCmd(evSeq, brSeq) } : {}),
      rawTurnStart,
    };
  }

  public async batchDispatch(options: {
    tasks: BatchTaskInput[];
    wait?: boolean;
    timeoutMs?: number;
  }): Promise<{
    dispatched: Array<{
      name: string;
      ok: boolean;
      threadId?: string;
      turnId?: string | null;
      completed?: boolean;
      awaitingApproval?: PendingServerRequest[];
      agentReply?: string;
      error?: string;
    }>;
    latestEventSeq: number;
  }> {
    const results = await Promise.all(
      options.tasks.map(async (task) => {
        try {
          const started = await this.startThread({
            cwd: task.cwd,
            model: task.model,
            sandbox: task.sandbox,
            approvalPolicy: task.approvalPolicy,
            name: task.name,
            goal: task.prompt.slice(0, 180),
            developerInstructions: task.developerInstructions,
            injectBridgeProtocol: task.injectBridgeProtocol,
            projectKey: task.projectKey,
          });
          const sent = await this.sendMessage({
            threadId: started.threadId,
            text: task.prompt,
            cwd: task.cwd,
            model: task.model,
            effort: task.effort,
            approvalPolicy: task.approvalPolicy,
            wait: options.wait === true,
            timeoutMs: options.timeoutMs,
          });
          return {
            name: task.name,
            ok: true,
            threadId: started.threadId,
            turnId: sent.turnId,
            completed: sent.completed,
            awaitingApproval: sent.awaitingApproval,
            agentReply: sent.agentReply,
          };
        } catch (err) {
          return {
            name: task.name,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );

    return {
      dispatched: results,
      latestEventSeq: this.nextEventSeq - 1,
    };
  }

  private waitForTurnOrApproval(
    threadId: string,
    turnId: string | null,
    afterSeq: number,
    timeoutMs: number,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const checkDone = (): boolean | null => {
        if (this.getPendingServerRequests(threadId).length > 0) {
          return false;
        }
        const doneEv = this.events.find(
          (e) =>
            e.seq > afterSeq &&
            e.kind === "notification" &&
            e.method === "turn/completed" &&
            e.threadId === threadId &&
            (!turnId || !e.turnId || e.turnId === turnId),
        );
        if (doneEv) return true;
        return null;
      };

      const immediate = checkDone();
      if (immediate !== null) {
        resolve(immediate);
        return;
      }

      const onEvent = () => {
        const res = checkDone();
        if (res !== null) {
          cleanup();
          resolve(res);
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        this.off("event", onEvent);
      };

      this.on("event", onEvent);
    });
  }

  public async steerTurn(threadId: string, text: string, expectedTurnId?: string): Promise<unknown> {
    const st = this.getOrCreateThreadState(threadId);
    const turnId = expectedTurnId || st.activeTurnId;
    if (!turnId) {
      throw new Error(`No active turnId known for thread ${threadId}. Pass expectedTurnId explicitly or start a turn first.`);
    }
    return this.call("turn/steer", {
      threadId,
      expectedTurnId: turnId,
      input: [{ type: "text", text }],
    });
  }

  public async interruptTurn(threadId: string, turnId?: string): Promise<unknown> {
    const st = this.getOrCreateThreadState(threadId);
    const targetTurnId = turnId || st.activeTurnId;
    if (!targetTurnId) {
      throw new Error(`No active turnId known for thread ${threadId}. Pass turnId explicitly.`);
    }
    return this.call("turn/interrupt", {
      threadId,
      turnId: targetTurnId,
    });
  }

  public async watchEvents(options: {
    threadId?: string;
    sinceSeq?: number;
    limit?: number;
    waitMs?: number;
  }): Promise<{
    events: BufferedEvent[];
    latestSeq: number;
    threadState: ThreadRuntimeState | null;
    pendingRequests: PendingServerRequest[];
  }> {
    const sinceSeq = options.sinceSeq ?? 0;
    const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
    const filter = (e: BufferedEvent) =>
      e.seq > sinceSeq && (!options.threadId || e.threadId === options.threadId);

    let matched = this.events.filter(filter);
    if (matched.length === 0 && options.waitMs && options.waitMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.off("event", onEv);
          resolve();
        }, Math.min(options.waitMs!, 30000));
        const onEv = (ev: BufferedEvent) => {
          if (filter(ev)) {
            clearTimeout(timer);
            this.off("event", onEv);
            resolve();
          }
        };
        this.on("event", onEv);
      });
      matched = this.events.filter(filter);
    }

    return {
      events: matched.slice(-limit),
      latestSeq: this.nextEventSeq - 1,
      threadState: options.threadId ? (this.threadStates.get(options.threadId) ?? null) : null,
      pendingRequests: this.getPendingServerRequests(options.threadId),
    };
  }

  /**
   * Unified live watcher across BOTH Codex App-Server events (completions, approvals, errors)
   * AND Bridge inbox messages sent from Codex App (`antigravity-bridge`).
   */
  public async waitNextEvent(options: {
    threadId?: string;
    jobId?: string;
    sinceEventSeq?: number;
    sinceBridgeSeq?: number;
    timeoutMs?: number;
    significantOnly?: boolean;
  }): Promise<{
    triggeredBy: "codex_event" | "claude_event" | "pending_approval" | "bridge_message" | "timeout";
    events: BufferedEvent[];
    pendingRequests: PendingServerRequest[];
    bridgeMessages: BridgeMessage[];
    latestEventSeq: number;
    latestBridgeSeq: number;
    threadState: ThreadRuntimeState | null;
  }> {
    const sinceEventSeq = options.sinceEventSeq ?? this.nextEventSeq - 1;
    const bridgeInit = readBridgeMessages({ forRole: "antigravity", markRead: false, limit: 1 });
    const sinceBridgeSeq = options.sinceBridgeSeq ?? bridgeInit.latestSeq;
    const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? 60000, 300000));
    const significantOnly = options.significantOnly !== false;

    const matchEvent = (e: BufferedEvent) => {
      if (e.seq <= sinceEventSeq) return false;
      if (options.threadId && e.threadId !== options.threadId) return false;
      if (options.jobId && e.jobId !== options.jobId) return false;
      if (!significantOnly) return true;
      return (
        e.kind === "server_request" ||
        e.kind === "auto_approval" ||
        e.kind === "claude_event" ||
        SIGNIFICANT_METHODS.has(e.method)
      );
    };

    const probe = () => {
      const pending = this.getPendingServerRequests(options.threadId);
      const events = this.events.filter(matchEvent);
      const bridge = readBridgeMessages({
        forRole: "antigravity",
        sinceSeq: sinceBridgeSeq,
        markRead: false,
        limit: 20,
      });
      const incomingBridge = bridge.messages.filter(
        (m) => m.from === "chatgpt" && (!options.threadId || !m.threadId || m.threadId === options.threadId),
      );

      if (pending.length > 0 && !options.jobId && (events.length > 0 || sinceEventSeq === 0)) {
        return {
          triggeredBy: "pending_approval" as const,
          events: events.slice(-50),
          pendingRequests: pending,
          bridgeMessages: incomingBridge,
          latestEventSeq: this.nextEventSeq - 1,
          latestBridgeSeq: bridge.latestSeq,
          threadState: options.threadId ? (this.threadStates.get(options.threadId) ?? null) : null,
        };
      }
      if (incomingBridge.length > 0) {
        return {
          triggeredBy: "bridge_message" as const,
          events: events.slice(-50),
          pendingRequests: pending,
          bridgeMessages: incomingBridge,
          latestEventSeq: this.nextEventSeq - 1,
          latestBridgeSeq: bridge.latestSeq,
          threadState: options.threadId ? (this.threadStates.get(options.threadId) ?? null) : null,
        };
      }
      if (events.length > 0) {
        const hasClaude = events.some((e) => e.kind === "claude_event");
        return {
          triggeredBy: hasClaude ? ("claude_event" as const) : ("codex_event" as const),
          events: events.slice(-50),
          pendingRequests: pending,
          bridgeMessages: incomingBridge,
          latestEventSeq: this.nextEventSeq - 1,
          latestBridgeSeq: bridge.latestSeq,
          threadState: options.threadId ? (this.threadStates.get(options.threadId) ?? null) : null,
        };
      }
      return null;
    };

    const immediate = probe();
    if (immediate) return immediate;

    return new Promise((resolve) => {
      let done = false;
      let watcher: fs.FSWatcher | null = null;
      const bridgeFileName = path.basename(getBridgeFilePath());

      const finish = (
        res: {
          triggeredBy: "codex_event" | "claude_event" | "pending_approval" | "bridge_message" | "timeout";
          events: BufferedEvent[];
          pendingRequests: PendingServerRequest[];
          bridgeMessages: BridgeMessage[];
          latestEventSeq: number;
          latestBridgeSeq: number;
          threadState: ThreadRuntimeState | null;
        },
      ) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        this.off("event", onEvent);
        try {
          watcher?.close();
        } catch {
          // ignore
        }
        resolve(res);
      };

      const check = () => {
        const hit = probe();
        if (hit) finish(hit);
      };

      const onEvent = () => check();
      this.on("event", onEvent);

      try {
        watcher = fs.watch(getBridgeDir(), (_ev, filename) => {
          if (!filename || String(filename) === bridgeFileName) {
            check();
          }
        });
      } catch {
        // fallback interval handles it
      }

      const poll = setInterval(check, 800);
      const timer = setTimeout(() => {
        const bridge = readBridgeMessages({ forRole: "antigravity", markRead: false, limit: 1 });
        finish({
          triggeredBy: "timeout",
          events: [],
          pendingRequests: this.getPendingServerRequests(options.threadId),
          bridgeMessages: [],
          latestEventSeq: this.nextEventSeq - 1,
          latestBridgeSeq: bridge.latestSeq,
          threadState: options.threadId ? (this.threadStates.get(options.threadId) ?? null) : null,
        });
      }, timeoutMs);
    });
  }

  public async getReviewDiff(options: {
    threadId?: string;
    cwd?: string;
    maxDiffChars?: number;
  }): Promise<Record<string, unknown>> {
    const maxChars = Math.max(1000, Math.min(options.maxDiffChars ?? 25000, 120000));
    const st = options.threadId ? this.threadStates.get(options.threadId) : undefined;
    let targetCwd = options.cwd || st?.cwd;

    let threadInfo: unknown = null;
    if (options.threadId && !targetCwd) {
      try {
        threadInfo = await this.readThread(options.threadId, false);
        const t = ((threadInfo as Record<string, unknown>)?.thread ?? threadInfo) as Record<string, unknown>;
        if (typeof t?.cwd === "string") targetCwd = t.cwd;
      } catch {
        // ignore
      }
    }

    let gitStatus = "";
    let gitDiffStat = "";
    let gitDiff = "";
    let gitError: string | null = null;
    let strayTempFiles: string[] = [];

    if (targetCwd && fs.existsSync(targetCwd)) {
      try {
        const [stOut, statOut, diffOut, porcelainOut] = await Promise.all([
          execFileAsync("git", ["status", "--short", "--branch"], { cwd: targetCwd, timeout: 10000, windowsHide: true }),
          execFileAsync("git", ["diff", "--stat"], { cwd: targetCwd, timeout: 10000, windowsHide: true }),
          execFileAsync("git", ["diff"], { cwd: targetCwd, timeout: 10000, maxBuffer: 5 * 1024 * 1024, windowsHide: true }),
          execFileAsync("git", ["status", "--porcelain"], { cwd: targetCwd, timeout: 10000, windowsHide: true }),
        ]);
        gitStatus = stOut.stdout.trim();
        gitDiffStat = statOut.stdout.trim();
        gitDiff = diffOut.stdout.length > maxChars
          ? diffOut.stdout.slice(0, maxChars) + `\n... [truncated ${diffOut.stdout.length - maxChars} chars]`
          : diffOut.stdout;
        strayTempFiles = porcelainOut.stdout
          .split(/\r?\n/)
          .map((l) => l.slice(3).trim().replace(/^"|"$/g, ""))
          .filter(Boolean)
          .filter((f) => /(\.tmp|\.bak|\.orig|\.swp|~|^\.journey.*\.tmp)$/i.test(path.basename(f)));
      } catch (err) {
        gitError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      threadId: options.threadId ?? null,
      cwd: targetCwd ?? null,
      threadStatus: st?.status ?? null,
      lastAgentMessage: st?.lastAgentMessage ?? null,
      lastPlan: st?.lastPlan ?? null,
      codexTurnDiff: st?.lastDiff ?? null,
      strayTempFiles,
      strayTempWarning:
        strayTempFiles.length > 0
          ? `Detected ${strayTempFiles.length} leftover temp/backup file(s): ${strayTempFiles.join(", ")}`
          : null,
      git: {
        status: gitStatus,
        diffStat: gitDiffStat,
        diff: gitDiff,
        error: gitError,
      },
    };
  }

  public async getDashboard(options?: {
    threadLimit?: number;
    recentEventsLimit?: number;
  }): Promise<Record<string, unknown>> {
    await this.ensureConnected();
    const [threadsRes, loadedRes] = await Promise.allSettled([
      this.listThreads({ limit: options?.threadLimit ?? 15 }),
      this.call("thread/loaded/list", {}),
    ]);
    const bridgeUnread = readBridgeMessages({
      forRole: "antigravity",
      unreadOnly: true,
      markRead: false,
      limit: 20,
    });
    const memory = readProjectMemory();
    const recentEvents = readRecentEventLog(options?.recentEventsLimit ?? 20);
    const telemetry = getMetricsSummary(20);
    const liveSnap = this.liveState.getSnapshot();

    return {
      connected: this.initialized && this.proc !== null,
      latestEventSeq: this.nextEventSeq - 1,
      latestBridgeSeq: bridgeUnread.latestSeq,
      approvalPolicy: this.policy.getConfig(),
      pendingApprovals: this.getPendingServerRequests(),
      trackedThreads: this.buildLiveThreadsMap(),
      claudeJobs: liveSnap.claudeJobs,
      loadedThreads: loadedRes.status === "fulfilled" ? loadedRes.value : { error: String(loadedRes.reason) },
      recentCodexThreads: threadsRes.status === "fulfilled" ? threadsRes.value : { error: String(threadsRes.reason) },
      unreadBridgeMessages: bridgeUnread.messages,
      projectMemory: memory.entries,
      telemetry,
      recentAudit: liveSnap.recentAudit.slice(-15),
      recentEvents,
      files: {
        liveStatePath: getLiveStatePath(),
        eventsLogPath: getEventsLogPath(),
        bridgeFilePath: getBridgeFilePath(),
        metricsFilePath: getMetricsFilePath(),
        waitTriggerPath: WAIT_TRIGGER_PATH,
      },
    };
  }

  public async getStatus(): Promise<Record<string, unknown>> {
    await this.ensureConnected();
    const [account, rateLimits, models, loadedThreads] = await Promise.allSettled([
      this.call("account/read", {}),
      this.call("account/rateLimits/read", {}),
      this.call("model/list", { limit: 30 }),
      this.call("thread/loaded/list", {}),
    ]);

    return {
      connected: this.initialized && this.proc !== null,
      serverInfo: this.serverInfo,
      approvalPolicy: this.policy.getConfig(),
      account: account.status === "fulfilled" ? account.value : { error: String(account.reason) },
      rateLimits: rateLimits.status === "fulfilled" ? rateLimits.value : { error: String(rateLimits.reason) },
      models: models.status === "fulfilled" ? models.value : { error: String(models.reason) },
      loadedThreads: loadedThreads.status === "fulfilled" ? loadedThreads.value : { error: String(loadedThreads.reason) },
      trackedThreadStates: Array.from(this.threadStates.values()),
      pendingRequests: this.getPendingServerRequests(),
      latestEventSeq: this.nextEventSeq - 1,
      liveStatePath: getLiveStatePath(),
      stderrTail: this.stderrLines.slice(-10),
    };
  }

  public dispose(): void {
    this.cleanupProcess();
  }
}

function extractThreadId(params: Record<string, unknown>): string | undefined {
  if (typeof params.threadId === "string") return params.threadId;
  if (typeof params.thread_id === "string") return params.thread_id;
  const thread = params.thread as Record<string, unknown> | undefined;
  if (thread && typeof thread.id === "string") return thread.id;
  return undefined;
}

function extractTurnId(params: Record<string, unknown>): string | undefined {
  if (typeof params.turnId === "string") return params.turnId;
  if (typeof params.turn_id === "string") return params.turn_id;
  const turn = params.turn as Record<string, unknown> | undefined;
  if (turn && typeof turn.id === "string") return turn.id;
  return undefined;
}

function extractAgentMessageText(item: Record<string, unknown>): string {
  if (typeof item.text === "string") return item.text;
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
          return (part as Record<string, unknown>).text as string;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function summarizeEvent(ev: BufferedEvent): string {
  if (ev.method === "approval/auto_accepted") {
    const p = ev.params as Record<string, unknown>;
    return `Auto-accepted ${String(p.originalMethod ?? "approval")}: ${String(p.reason ?? "")}`;
  }
  if (ev.kind === "server_request") {
    return `Pending Codex App request: ${ev.method}`;
  }
  if (ev.method === "turn/completed") {
    return `Turn completed${ev.threadId ? ` (${ev.threadId})` : ""}`;
  }
  if (ev.method === "turn/started") {
    return `Turn started${ev.threadId ? ` (${ev.threadId})` : ""}`;
  }
  return ev.method;
}

function compactEventParams(params: unknown): unknown {
  try {
    const s = JSON.stringify(params);
    if (s.length <= 2000) return params;
    return { _truncated: true, preview: s.slice(0, 1800) };
  } catch {
    return null;
  }
}
