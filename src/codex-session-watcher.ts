import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getBridgeDir, getBridgeFilePath, readBridgeMessages, type BridgeMessage } from "./bridge-store.js";

export interface OfficialSessionMessage {
  timestamp: string;
  role: string;
  text: string;
}

export type OfficialSessionStatus = "running" | "completed" | "aborted" | "idle";

export interface OfficialSessionSummary {
  threadId: string;
  filePath: string;
  originator: string;
  model: string;
  cwd: string;
  status: OfficialSessionStatus;
  startedAt: string;
  updatedAt: string;
  mtimeMs: number;
  turnCount: number;
  completedTurns: number;
  abortedTurns: number;
  toolCallCount: number;
  reasoningCount: number;
  lastEventType: string;
  lastAbortReason: string | null;
  lastUserMessage: string;
  lastAssistantMessage: string;
  sizeBytes: number;
}

export interface OfficialSessionDetail extends OfficialSessionSummary {
  messages: OfficialSessionMessage[];
  lastTurnId: string | null;
  compactedCount: number;
  outputFiles: Array<{ relativePath: string; fullPath: string; sizeBytes: number; updatedAt: string }>;
}

interface CachedSessionState {
  filePath: string;
  byteOffset: number;
  remainder: string;
  decoder: StringDecoder;
  mtimeMs: number;
  sizeBytes: number;
  threadId: string;
  originator: string;
  model: string;
  cwd: string;
  startedAt: string;
  updatedAt: string;
  taskStartedCount: number;
  taskCompletedCount: number;
  taskAbortedCount: number;
  lastTerminalKind: "completed" | "aborted" | null;
  lastAbortReason: string | null;
  toolCallCount: number;
  reasoningCount: number;
  compactedCount: number;
  lastEventType: string;
  lastTurnId: string | null;
  messages: OfficialSessionMessage[];
  skippedLargeLines: number;
}

const MAX_CACHED_SESSIONS = 80;
const MAX_STORED_MESSAGES = 120;
const LARGE_LINE_SKIP_BYTES = 256 * 1024; // Skip giant base64 image payload lines (>256 KB) without full JSON.parse

const sessionCache = new Map<string, CachedSessionState>();
let cacheHits = 0;
let incrementalReads = 0;
let fullReads = 0;
let totalSkippedLargeLines = 0;

export function getSessionCacheStats() {
  return {
    cachedFiles: sessionCache.size,
    cacheHits,
    incrementalReads,
    fullReads,
    totalSkippedLargeLines,
  };
}

export function clearSessionCache(): void {
  sessionCache.clear();
  cacheHits = 0;
  incrementalReads = 0;
  fullReads = 0;
  totalSkippedLargeLines = 0;
}

export function getCodexSessionsDir(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "sessions");
}

function collectRolloutFiles(dir: string, out: Array<{ filePath: string; mtimeMs: number; size: number }>): void {
  if (!fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectRolloutFiles(full, out);
    } else if (ent.isFile() && ent.name.startsWith("rollout-") && ent.name.endsWith(".jsonl")) {
      try {
        const st = fs.statSync(full);
        out.push({ filePath: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // ignore transient file
      }
    }
  }
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (typeof b.text === "string" && b.text.trim()) {
      parts.push(b.text.trim());
    }
  }
  return parts.join("\n");
}

function initCachedState(filePath: string, stat: fs.Stats): CachedSessionState {
  const baseName = path.basename(filePath, ".jsonl");
  const idMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(baseName);
  const iso = new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
  return {
    filePath,
    byteOffset: 0,
    remainder: "",
    decoder: new StringDecoder("utf8"),
    mtimeMs: 0,
    sizeBytes: 0,
    threadId: idMatch ? idMatch[1] : baseName,
    originator: "unknown",
    model: "",
    cwd: "",
    startedAt: iso,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
    taskStartedCount: 0,
    taskCompletedCount: 0,
    taskAbortedCount: 0,
    lastTerminalKind: null,
    lastAbortReason: null,
    toolCallCount: 0,
    reasoningCount: 0,
    compactedCount: 0,
    lastEventType: "",
    lastTurnId: null,
    messages: [],
    skippedLargeLines: 0,
  };
}

function processRolloutLine(state: CachedSessionState, line: string): void {
  if (!line) return;

  // Fast-skip massive base64 image/screenshot tool-output lines (>256 KB) that have no control metadata
  if (line.length > LARGE_LINE_SKIP_BYTES) {
    const hasControlMarker =
      line.includes('"task_complete"') ||
      line.includes('"task_started"') ||
      line.includes('"turn_aborted"') ||
      line.includes('"session_meta"') ||
      line.includes('"turn_context"') ||
      line.includes('"thread_settings_applied"');
    if (!hasControlMarker) {
      state.skippedLargeLines += 1;
      totalSkippedLargeLines += 1;
      state.lastEventType = "skipped_large_payload";
      const tsMatch = /^\{?"timestamp":"([^"]+)"/.exec(line.slice(0, 80));
      if (tsMatch?.[1]) {
        state.updatedAt = tsMatch[1];
      }
      return;
    }
  }

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  const ts = typeof obj.timestamp === "string" ? obj.timestamp : state.updatedAt;
  state.updatedAt = ts;
  const type = typeof obj.type === "string" ? obj.type : "";
  const payload = (obj.payload ?? {}) as Record<string, unknown>;
  const subType = typeof payload.type === "string" ? payload.type : "";
  if (type) {
    state.lastEventType = subType ? `${type}:${subType}` : type;
  }

  if (type === "session_meta") {
    if (typeof payload.id === "string") state.threadId = payload.id;
    if (typeof payload.originator === "string") state.originator = payload.originator;
    if (typeof payload.cwd === "string") state.cwd = payload.cwd;
    state.startedAt = ts;
  } else if (type === "compacted") {
    state.compactedCount += 1;
  } else if (type === "world_state") {
    const ws = payload.state as Record<string, unknown> | undefined;
    const cm = ws?.collaboration_mode as Record<string, unknown> | undefined;
    if (typeof cm?.model === "string" && cm.model) state.model = cm.model;
  } else if (type === "turn_context") {
    if (typeof payload.cwd === "string" && payload.cwd) state.cwd = payload.cwd;
    if (typeof payload.model === "string" && payload.model) state.model = payload.model;
    if (typeof payload.turn_id === "string") state.lastTurnId = payload.turn_id;
  } else if (type === "event_msg") {
    if (subType === "thread_settings_applied") {
      if (typeof payload.thread_id === "string") state.threadId = payload.thread_id;
      const tsObj = payload.thread_settings as Record<string, unknown> | undefined;
      if (typeof tsObj?.model === "string" && tsObj.model) state.model = tsObj.model;
    } else if (subType === "task_started") {
      state.taskStartedCount += 1;
      state.lastAbortReason = null;
      const attr = payload.turn_attribution as Record<string, unknown> | undefined;
      if (typeof attr?.turn_id === "string") state.lastTurnId = attr.turn_id;
    } else if (subType === "task_complete") {
      state.taskCompletedCount += 1;
      state.lastTerminalKind = "completed";
      if (typeof payload.turn_id === "string") state.lastTurnId = payload.turn_id;
      const lastMsg = typeof payload.last_agent_message === "string" ? payload.last_agent_message.trim() : "";
      if (lastMsg && (state.messages.length === 0 || state.messages[state.messages.length - 1].text !== lastMsg)) {
        state.messages.push({ timestamp: ts, role: "assistant", text: lastMsg });
      }
    } else if (subType === "turn_aborted") {
      state.taskAbortedCount += 1;
      state.lastTerminalKind = "aborted";
      state.lastAbortReason = typeof payload.reason === "string" ? payload.reason : "aborted";
      if (typeof payload.turn_id === "string") state.lastTurnId = payload.turn_id;
    }
  } else if (type === "response_item") {
    if (subType === "custom_tool_call" || subType === "function_call") {
      state.toolCallCount += 1;
    } else if (subType === "reasoning") {
      state.reasoningCount += 1;
    } else if (subType === "message") {
      const role = typeof payload.role === "string" ? payload.role : "";
      if (role === "user" || role === "assistant") {
        const text = extractMessageText(payload.content);
        if (text && !text.startsWith("<environment_context>") && !text.startsWith("# AGENTS.md")) {
          state.messages.push({ timestamp: ts, role, text });
        }
      }
    }
  }

  if (state.messages.length > MAX_STORED_MESSAGES) {
    state.messages.splice(0, state.messages.length - MAX_STORED_MESSAGES);
  }
}

function readRangeDecoded(filePath: string, startOffset: number, length: number, decoder: StringDecoder): string {
  if (length <= 0) return "";
  const fd = fs.openSync(filePath, "r");
  try {
    const chunkSize = 1024 * 1024;
    let decoded = "";
    let pos = startOffset;
    let remaining = length;
    while (remaining > 0) {
      const toRead = Math.min(chunkSize, remaining);
      const buf = Buffer.allocUnsafe(toRead);
      const bytesRead = fs.readSync(fd, buf, 0, toRead, pos);
      if (bytesRead <= 0) break;
      decoded += decoder.write(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
      pos += bytesRead;
      remaining -= bytesRead;
    }
    return decoded;
  } finally {
    fs.closeSync(fd);
  }
}

function touchCacheEntry(key: string, value: CachedSessionState): void {
  if (sessionCache.has(key)) {
    sessionCache.delete(key);
  }
  sessionCache.set(key, value);
  while (sessionCache.size > MAX_CACHED_SESSIONS) {
    const oldestKey = sessionCache.keys().next().value;
    if (oldestKey === undefined) break;
    sessionCache.delete(oldestKey);
  }
}

function getOrUpdateCachedState(filePath: string): CachedSessionState {
  const stat = fs.statSync(filePath);
  let state = sessionCache.get(filePath);

  if (state && state.sizeBytes === stat.size && state.mtimeMs === stat.mtimeMs) {
    cacheHits += 1;
    touchCacheEntry(filePath, state);
    return state;
  }

  const isIncremental = Boolean(state && stat.size >= state.byteOffset && state.byteOffset > 0);
  if (!state || !isIncremental) {
    state = initCachedState(filePath, stat);
    fullReads += 1;
  } else {
    incrementalReads += 1;
  }

  const deltaBytes = stat.size - state.byteOffset;
  if (deltaBytes > 0) {
    const chunk = readRangeDecoded(filePath, state.byteOffset, deltaBytes, state.decoder);
    state.byteOffset += deltaBytes;
    const combined = state.remainder + chunk;
    const parts = combined.split(/\r?\n/);
    if (combined.endsWith("\n") || combined.endsWith("\r")) {
      state.remainder = "";
    } else {
      state.remainder = parts.pop() ?? "";
    }
    for (const line of parts) {
      if (line.length > 0) {
        processRolloutLine(state, line);
      }
    }
    if (state.remainder.trim().startsWith("{") && state.remainder.trim().endsWith("}")) {
      try {
        JSON.parse(state.remainder);
        processRolloutLine(state, state.remainder);
        state.remainder = "";
      } catch {
        // incomplete trailing line — keep in remainder until next append
      }
    }
  }

  state.mtimeMs = stat.mtimeMs;
  state.sizeBytes = stat.size;
  touchCacheEntry(filePath, state);
  return state;
}

const SKIP_OUTPUT_DIRS = new Set(["node_modules", ".git", "dist", ".next", "__pycache__", ".venv", "venv"]);

export function scanSessionOutputFiles(
  cwd: string,
  options?: { maxFiles?: number; maxDepth?: number },
): Array<{ relativePath: string; fullPath: string; sizeBytes: number; updatedAt: string }> {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const maxFiles = Math.max(1, Math.min(options?.maxFiles ?? 25, 100));
  const maxDepth = Math.max(1, Math.min(options?.maxDepth ?? 2, 4));
  const found: Array<{ relativePath: string; fullPath: string; sizeBytes: number; mtimeMs: number }> = [];

  function walk(dir: string, depth: number) {
    if (depth > maxDepth || found.length >= maxFiles * 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_OUTPUT_DIRS.has(ent.name)) {
          walk(path.join(dir, ent.name), depth + 1);
        }
      } else if (ent.isFile()) {
        const full = path.join(dir, ent.name);
        try {
          const st = fs.statSync(full);
          found.push({
            relativePath: path.relative(cwd, full).replace(/\\/g, "/"),
            fullPath: full,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {
          // ignore
        }
      }
    }
  }

  walk(cwd, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxFiles).map((f) => ({
    relativePath: f.relativePath,
    fullPath: f.fullPath,
    sizeBytes: f.sizeBytes,
    updatedAt: new Date(f.mtimeMs).toISOString(),
  }));
}

function computeStatus(state: CachedSessionState): OfficialSessionStatus {
  const endedTurns = state.taskCompletedCount + state.taskAbortedCount;
  if (state.taskStartedCount > endedTurns) {
    return "running";
  }
  if (endedTurns > 0) {
    return state.lastTerminalKind === "aborted" ? "aborted" : "completed";
  }
  return "idle";
}

export function parseOfficialSessionFile(
  filePath: string,
  options?: { tailMessages?: number; includeOutputFiles?: boolean },
): OfficialSessionDetail {
  const state = getOrUpdateCachedState(filePath);
  const status = computeStatus(state);

  const lastUser = [...state.messages].reverse().find((m) => m.role === "user")?.text ?? "";
  const lastAssistant = [...state.messages].reverse().find((m) => m.role === "assistant")?.text ?? "";
  const tailLimit = Math.max(1, Math.min(options?.tailMessages ?? 20, 100));

  // Only scan Codex's dedicated task workspace by default (or when explicitly requested) so huge git repos stay instant
  const isCodexSandboxCwd = state.cwd.toLowerCase().includes(`${path.sep}documents${path.sep}codex${path.sep}`);
  const shouldScanOutputs = options?.includeOutputFiles ?? isCodexSandboxCwd;

  return {
    threadId: state.threadId,
    filePath: state.filePath,
    originator: state.originator,
    model: state.model,
    cwd: state.cwd,
    status,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
    mtimeMs: state.mtimeMs,
    turnCount: Math.max(state.taskStartedCount, state.taskCompletedCount + state.taskAbortedCount),
    completedTurns: state.taskCompletedCount,
    abortedTurns: state.taskAbortedCount,
    toolCallCount: state.toolCallCount,
    reasoningCount: state.reasoningCount,
    lastEventType: state.lastEventType,
    lastAbortReason: state.lastAbortReason,
    lastUserMessage: lastUser.slice(0, 600),
    lastAssistantMessage: lastAssistant.slice(0, 2000),
    sizeBytes: state.sizeBytes,
    messages: state.messages.slice(-tailLimit),
    lastTurnId: state.lastTurnId,
    compactedCount: state.compactedCount,
    outputFiles: shouldScanOutputs ? scanSessionOutputFiles(state.cwd, { maxFiles: 25, maxDepth: 2 }) : [],
  };
}

export function listOfficialSessions(options?: {
  limit?: number;
  cwd?: string;
  sinceMinutes?: number;
}): OfficialSessionSummary[] {
  const dir = getCodexSessionsDir();
  const files: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
  collectRolloutFiles(dir, files);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const cutoff = options?.sinceMinutes ? Date.now() - options.sinceMinutes * 60_000 : 0;
  const maxItems = Math.max(1, Math.min(options?.limit ?? 15, 60));
  const normCwd = options?.cwd ? path.resolve(options.cwd).toLowerCase() : null;

  const results: OfficialSessionSummary[] = [];
  for (const f of files) {
    if (cutoff && f.mtimeMs < cutoff) break;
    if (results.length >= maxItems) break;
    try {
      const detail = parseOfficialSessionFile(f.filePath, { tailMessages: 4, includeOutputFiles: false });
      if (normCwd && detail.cwd && path.resolve(detail.cwd).toLowerCase() !== normCwd) {
        continue;
      }
      const { messages: _m, lastTurnId: _t, compactedCount: _c, outputFiles: _o, ...summary } = detail;
      results.push(summary);
    } catch {
      // ignore unreadable file
    }
  }
  return results;
}

export function findOfficialSessionFile(threadId?: string): string | null {
  const dir = getCodexSessionsDir();
  const files: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
  collectRolloutFiles(dir, files);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (files.length === 0) return null;
  if (!threadId) return files[0].filePath;
  const match = files.find((f) => path.basename(f.filePath).includes(threadId));
  return match ? match.filePath : null;
}

export async function waitForOfficialCodexReply(options: {
  afterMtimeMs: number;
  afterBridgeSeq: number;
  afterCompletedTurns?: number;
  afterThreadId?: string;
  threadId?: string;
  timeoutMs?: number;
}): Promise<{
  completed: boolean;
  triggeredBy: "official_session_complete" | "official_session_aborted" | "bridge_message" | "timeout";
  session: OfficialSessionDetail | null;
  bridgeMessages: BridgeMessage[];
}> {
  const timeoutMs = Math.max(2000, Math.min(options.timeoutMs ?? 90_000, 115_000));
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    // 1. Check antigravity-bridge messages first
    const bridge = readBridgeMessages({
      forRole: "antigravity",
      sinceSeq: options.afterBridgeSeq,
      markRead: false,
      limit: 10,
    });
    const incoming = bridge.messages.filter((m) => m.from === "chatgpt");
    if (incoming.length > 0) {
      const file = findOfficialSessionFile(options.threadId);
      return {
        completed: true,
        triggeredBy: "bridge_message",
        session: file ? parseOfficialSessionFile(file, { tailMessages: 10 }) : null,
        bridgeMessages: incoming,
      };
    }

    // 2. Check official Codex session rollout JSONL (with multi-turn anti-false-wakeup guard)
    const file = findOfficialSessionFile(options.threadId);
    if (file) {
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs > options.afterMtimeMs) {
          const detail = parseOfficialSessionFile(file, { tailMessages: 10 });
          const isSameBaselineThread = options.afterThreadId && detail.threadId === options.afterThreadId;
          const endedTurns = detail.completedTurns + detail.abortedTurns;
          const minRequiredTurns = isSameBaselineThread ? (options.afterCompletedTurns ?? 0) + 1 : 1;

          if (endedTurns >= minRequiredTurns) {
            if (detail.status === "completed" && detail.lastAssistantMessage) {
              return {
                completed: true,
                triggeredBy: "official_session_complete",
                session: detail,
                bridgeMessages: [],
              };
            }
            if (detail.status === "aborted") {
              return {
                completed: true,
                triggeredBy: "official_session_aborted",
                session: detail,
                bridgeMessages: [],
              };
            }
          }
        }
      } catch {
        // ignore transient read while Codex is appending
      }
    }

    await new Promise((r) => setTimeout(r, 1500));
  }

  const file = findOfficialSessionFile(options.threadId);
  const bridge = readBridgeMessages({
    forRole: "antigravity",
    sinceSeq: options.afterBridgeSeq,
    markRead: false,
    limit: 10,
  });
  return {
    completed: false,
    triggeredBy: "timeout",
    session: file ? parseOfficialSessionFile(file, { tailMessages: 10 }) : null,
    bridgeMessages: bridge.messages.filter((m) => m.from === "chatgpt"),
  };
}

export function syncSessionOutputFiles(
  cwd: string,
  targetDir: string,
  options?: { includeWorkDir?: boolean },
): { copied: Array<{ relativePath: string; targetPath: string; sizeBytes: number }>; skipped: number } {
  if (!cwd || !fs.existsSync(cwd)) {
    return { copied: [], skipped: 0 };
  }
  const resolvedTarget = path.resolve(targetDir);
  fs.mkdirSync(resolvedTarget, { recursive: true });
  const files = scanSessionOutputFiles(cwd, { maxFiles: 60, maxDepth: 2 });
  const copied: Array<{ relativePath: string; targetPath: string; sizeBytes: number }> = [];
  let skipped = 0;

  for (const f of files) {
    const rel = f.relativePath;
    if (!options?.includeWorkDir && (rel.startsWith("work/") || rel === "work")) {
      skipped += 1;
      continue;
    }
    const dest = path.join(resolvedTarget, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(f.fullPath, dest);
    copied.push({ relativePath: rel, targetPath: dest, sizeBytes: f.sizeBytes });
  }
  return { copied, skipped };
}

export function getBridgePathsInfo() {
  return {
    bridgeDir: getBridgeDir(),
    bridgeFile: getBridgeFilePath(),
    codexSessionsDir: getCodexSessionsDir(),
  };
}
