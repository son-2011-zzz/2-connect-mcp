import fs from "node:fs";
import path from "node:path";
import { getBridgeDir } from "./bridge-store.js";

export interface LiveEventRecord {
  seq: number;
  timestamp: string;
  kind: "notification" | "server_request" | "auto_approval" | "claude_event" | "system";
  method: string;
  threadId?: string;
  turnId?: string;
  jobId?: string;
  requestId?: string | number;
  summary?: string;
  params?: unknown;
}

export interface LiveThreadSnapshot {
  threadId: string;
  name?: string;
  cwd?: string;
  goal?: string;
  loaded: boolean;
  activeTurnId: string | null;
  status: string;
  lastAgentMessage: string;
  streamingDelta: string;
  hasPlan: boolean;
  hasDiff: boolean;
  lastUpdatedAt: string;
  lastCompletedTurnId: string | null;
}

export interface LiveClaudeJobSnapshot {
  jobId: string;
  sessionId: string;
  name: string;
  model: string;
  cwd: string;
  status: "running" | "completed" | "failed" | "stopped";
  attempts: number;
  retries: number;
  autoContinues: number;
  toolCallsCount: number;
  currentActivity: string;
  expectedFiles: string[];
  missingExpectedFiles: string[];
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  durationMs: number;
  lastOutputTail: string;
  error: string | null;
}

export interface LivePendingSnapshot {
  idKey: string;
  method: string;
  threadId?: string;
  turnId?: string;
  reason?: string;
  receivedAt: string;
  params: unknown;
}

export interface LiveStateSnapshot {
  version: 2;
  updatedAt: string;
  connected: boolean;
  latestEventSeq: number;
  lastSignificantEvent: LiveEventRecord | null;
  policyMode: string;
  threads: Record<string, LiveThreadSnapshot>;
  claudeJobs: Record<string, LiveClaudeJobSnapshot>;
  pendingRequests: LivePendingSnapshot[];
  recentAudit: Array<{
    timestamp: string;
    method: string;
    threadId?: string;
    action: "auto_accept" | "escalate";
    reason: string;
    matchedRule?: string;
  }>;
}

export interface ProjectMemoryEntry {
  key: string;
  projectCwd?: string;
  summary: string;
  activeThreadIds: string[];
  notes: string[];
  updatedAt: string;
}

export interface ProjectMemoryStore {
  version: 1;
  updatedAt: string;
  entries: Record<string, ProjectMemoryEntry>;
}

export interface TaskMetricRecord {
  timestamp: string;
  agent: "codex" | "claude";
  id: string;
  name?: string;
  model?: string;
  cwd?: string;
  status: "completed" | "failed" | "stopped" | "interrupted";
  durationMs: number;
  retries: number;
  autoContinues: number;
  autoApprovals: number;
  escalations: number;
  outputChars: number;
  note?: string;
}

const MAX_EVENT_LOG_BYTES = 2 * 1024 * 1024;
const MAX_AUDIT_ITEMS = 50;

export function getLiveStatePath(): string {
  return path.join(getBridgeDir(), "live-state.json");
}

export function getEventsLogPath(): string {
  return path.join(getBridgeDir(), "events.jsonl");
}

export function getMemoryFilePath(): string {
  return path.join(getBridgeDir(), "memory.json");
}

export function getMetricsFilePath(): string {
  return path.join(getBridgeDir(), "metrics.jsonl");
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

export class LiveStateManager {
  private snapshot: LiveStateSnapshot;

  constructor(policyMode: string) {
    this.snapshot = {
      version: 2,
      updatedAt: new Date().toISOString(),
      connected: false,
      latestEventSeq: 0,
      lastSignificantEvent: null,
      policyMode,
      threads: {},
      claudeJobs: {},
      pendingRequests: [],
      recentAudit: [],
    };
  }

  public appendEventLog(record: LiveEventRecord): void {
    const logPath = getEventsLogPath();
    try {
      if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_EVENT_LOG_BYTES) {
        const prev = `${logPath}.prev`;
        try {
          if (fs.existsSync(prev)) fs.unlinkSync(prev);
          fs.renameSync(logPath, prev);
        } catch {
          // ignore
        }
      }
      fs.appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
    } catch {
      // ignore
    }
  }

  public recordAudit(entry: LiveStateSnapshot["recentAudit"][number]): void {
    this.snapshot.recentAudit.push(entry);
    if (this.snapshot.recentAudit.length > MAX_AUDIT_ITEMS) {
      this.snapshot.recentAudit = this.snapshot.recentAudit.slice(-MAX_AUDIT_ITEMS);
    }
  }

  public sync(update: {
    connected?: boolean;
    latestEventSeq?: number;
    lastSignificantEvent?: LiveEventRecord | null;
    policyMode?: string;
    threads?: Record<string, LiveThreadSnapshot>;
    claudeJobs?: Record<string, LiveClaudeJobSnapshot>;
    pendingRequests?: LivePendingSnapshot[];
  }): void {
    if (typeof update.connected === "boolean") this.snapshot.connected = update.connected;
    if (typeof update.latestEventSeq === "number") {
      this.snapshot.latestEventSeq = Math.max(this.snapshot.latestEventSeq, update.latestEventSeq);
    }
    if (update.lastSignificantEvent !== undefined) {
      this.snapshot.lastSignificantEvent = update.lastSignificantEvent;
    }
    if (update.policyMode) this.snapshot.policyMode = update.policyMode;
    if (update.threads) this.snapshot.threads = update.threads;
    if (update.claudeJobs) this.snapshot.claudeJobs = update.claudeJobs;
    if (update.pendingRequests) this.snapshot.pendingRequests = update.pendingRequests;
    this.snapshot.updatedAt = new Date().toISOString();

    try {
      atomicWriteJson(getLiveStatePath(), this.snapshot);
    } catch {
      // non-fatal
    }
  }

  public getSnapshot(): LiveStateSnapshot {
    return this.snapshot;
  }
}

export function appendTaskMetric(record: TaskMetricRecord): void {
  const filePath = getMetricsFilePath();
  try {
    fs.appendFileSync(filePath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    // non-fatal
  }
}

export function getMetricsSummary(limit = 50): {
  metricsFile: string;
  totalRecorded: number;
  byAgent: Record<
    "codex" | "claude",
    {
      total: number;
      completed: number;
      failed: number;
      successRatePct: number;
      avgDurationSec: number;
      totalRetries: number;
      totalAutoContinues: number;
      totalAutoApprovals: number;
      totalEscalations: number;
    }
  >;
  recent: TaskMetricRecord[];
} {
  const filePath = getMetricsFilePath();
  const records: TaskMetricRecord[] = [];
  if (fs.existsSync(filePath)) {
    try {
      const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        try {
          records.push(JSON.parse(line) as TaskMetricRecord);
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore
    }
  }

  const summarize = (agent: "codex" | "claude") => {
    const items = records.filter((r) => r.agent === agent);
    const total = items.length;
    const completed = items.filter((r) => r.status === "completed").length;
    const failed = items.filter((r) => r.status === "failed").length;
    const totalDur = items.reduce((acc, r) => acc + (r.durationMs || 0), 0);
    return {
      total,
      completed,
      failed,
      successRatePct: total > 0 ? Math.round((completed / total) * 1000) / 10 : 0,
      avgDurationSec: total > 0 ? Math.round((totalDur / total / 1000) * 10) / 10 : 0,
      totalRetries: items.reduce((acc, r) => acc + (r.retries || 0), 0),
      totalAutoContinues: items.reduce((acc, r) => acc + (r.autoContinues || 0), 0),
      totalAutoApprovals: items.reduce((acc, r) => acc + (r.autoApprovals || 0), 0),
      totalEscalations: items.reduce((acc, r) => acc + (r.escalations || 0), 0),
    };
  };

  return {
    metricsFile: filePath,
    totalRecorded: records.length,
    byAgent: {
      codex: summarize("codex"),
      claude: summarize("claude"),
    },
    recent: records.slice(-Math.max(1, Math.min(limit, 200))),
  };
}

export function readProjectMemory(): ProjectMemoryStore {
  const filePath = getMemoryFilePath();
  if (!fs.existsSync(filePath)) {
    return { version: 1, updatedAt: new Date().toISOString(), entries: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as ProjectMemoryStore;
    if (!parsed.entries || typeof parsed.entries !== "object") {
      return { version: 1, updatedAt: new Date().toISOString(), entries: {} };
    }
    return parsed;
  } catch {
    return { version: 1, updatedAt: new Date().toISOString(), entries: {} };
  }
}

export function upsertProjectMemory(input: {
  key: string;
  projectCwd?: string;
  summary?: string;
  addThreadId?: string;
  addNote?: string;
  replaceNotes?: string[];
}): ProjectMemoryEntry {
  const store = readProjectMemory();
  const existing = store.entries[input.key] ?? {
    key: input.key,
    projectCwd: input.projectCwd,
    summary: "",
    activeThreadIds: [],
    notes: [],
    updatedAt: new Date().toISOString(),
  };

  if (input.projectCwd !== undefined) existing.projectCwd = input.projectCwd;
  if (input.summary !== undefined) existing.summary = input.summary;
  if (input.addThreadId && !existing.activeThreadIds.includes(input.addThreadId)) {
    existing.activeThreadIds.push(input.addThreadId);
    if (existing.activeThreadIds.length > 30) {
      existing.activeThreadIds = existing.activeThreadIds.slice(-30);
    }
  }
  if (input.replaceNotes !== undefined) {
    existing.notes = input.replaceNotes;
  } else if (input.addNote) {
    existing.notes.push(`[${new Date().toISOString()}] ${input.addNote}`);
    if (existing.notes.length > 50) {
      existing.notes = existing.notes.slice(-50);
    }
  }
  existing.updatedAt = new Date().toISOString();

  store.entries[input.key] = existing;
  store.updatedAt = existing.updatedAt;
  atomicWriteJson(getMemoryFilePath(), store);
  return existing;
}

export function deleteProjectMemory(key: string): boolean {
  const store = readProjectMemory();
  if (!store.entries[key]) return false;
  delete store.entries[key];
  store.updatedAt = new Date().toISOString();
  atomicWriteJson(getMemoryFilePath(), store);
  return true;
}

export function readRecentEventLog(limit = 30, threadId?: string): LiveEventRecord[] {
  const logPath = getEventsLogPath();
  if (!fs.existsSync(logPath)) return [];
  try {
    const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
    const parsed: LiveEventRecord[] = [];
    for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i--) {
      try {
        const rec = JSON.parse(lines[i]) as LiveEventRecord;
        if (!threadId || rec.threadId === threadId || rec.jobId === threadId) {
          parsed.push(rec);
        }
      } catch {
        // skip
      }
    }
    return parsed.reverse();
  } catch {
    return [];
  }
}
