import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export type BridgeRole = "antigravity" | "chatgpt";
export type BridgeMessageKind = "task" | "reply" | "question" | "status" | "note";

export interface BridgeMessage {
  id: string;
  seq: number;
  from: BridgeRole;
  to: BridgeRole;
  kind: BridgeMessageKind;
  text: string;
  replyTo?: string;
  threadId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  readBy: BridgeRole[];
}

interface BridgeState {
  version: 1;
  nextSeq: number;
  messages: BridgeMessage[];
}

const MAX_MESSAGES = 500;
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 3_000;

export function getBridgeDir(): string {
  const dir = process.env.TWO_CONNECT_MCP_DIR || path.join(os.homedir(), ".2-connect-mcp");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getBridgeFilePath(): string {
  return path.join(getBridgeDir(), "bridge.json");
}

function getBridgeLockPath(): string {
  return path.join(getBridgeDir(), "bridge.json.lock");
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Kernel-atomic cross-process mutex using O_CREAT | O_EXCL lockfile on NTFS/POSIX,
 * with automatic stale-lock recovery so concurrent agents never overwrite each other's messages.
 */
function withBridgeLock<T>(fn: () => T): T {
  const lockPath = getBridgeLockPath();
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  let acquired = false;
  let fd: number | null = null;

  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, `${process.pid}:${Date.now()}`);
      fs.closeSync(fd);
      fd = null;
      acquired = true;
      break;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
        fd = null;
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") {
        // Recover stale lock if owner crashed
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // lock vanished between check and stat — retry immediately
          continue;
        }
        sleepSyncMs(12 + Math.floor(Math.random() * 18));
        continue;
      }
      // Unexpected FS error — break and proceed safely
      break;
    }
  }

  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function emptyState(): BridgeState {
  return { version: 1, nextSeq: 1, messages: [] };
}

function readState(): BridgeState {
  const filePath = getBridgeFilePath();
  if (!fs.existsSync(filePath)) {
    return emptyState();
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      if (!raw.trim()) return emptyState();
      const parsed = JSON.parse(raw) as BridgeState;
      if (!Array.isArray(parsed.messages)) return emptyState();
      return parsed;
    } catch {
      sleepSyncMs(25);
    }
  }
  return emptyState();
}

function writeState(state: BridgeState): void {
  const filePath = getBridgeFilePath();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const serialized = JSON.stringify(state, null, 2);
  fs.writeFileSync(tmpPath, serialized, "utf8");
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch {
      sleepSyncMs(30);
    }
  }
  // Fallback direct write while holding bridge lock
  fs.writeFileSync(filePath, serialized, "utf8");
  try {
    fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup error
  }
}

export function postBridgeMessage(params: {
  from: BridgeRole;
  to: BridgeRole;
  kind?: BridgeMessageKind;
  text: string;
  replyTo?: string;
  threadId?: string;
  metadata?: Record<string, unknown>;
}): BridgeMessage {
  return withBridgeLock(() => {
    const state = readState();
    const msg: BridgeMessage = {
      id: crypto.randomUUID(),
      seq: state.nextSeq++,
      from: params.from,
      to: params.to,
      kind: params.kind ?? "note",
      text: params.text,
      replyTo: params.replyTo,
      threadId: params.threadId,
      metadata: params.metadata,
      createdAt: new Date().toISOString(),
      readBy: [params.from],
    };
    state.messages.push(msg);
    if (state.messages.length > MAX_MESSAGES) {
      state.messages = state.messages.slice(-MAX_MESSAGES);
    }
    writeState(state);
    return msg;
  });
}

export function readBridgeMessages(options: {
  forRole: BridgeRole;
  unreadOnly?: boolean;
  sinceSeq?: number;
  limit?: number;
  markRead?: boolean;
  includeSelf?: boolean;
}): { messages: BridgeMessage[]; latestSeq: number; unreadCount: number } {
  const {
    forRole,
    unreadOnly = false,
    sinceSeq,
    limit = 30,
    markRead = true,
    includeSelf = false,
  } = options;

  const execRead = () => {
    const state = readState();
    let filtered = state.messages.filter((m) => (includeSelf ? true : m.to === forRole));
    if (typeof sinceSeq === "number") {
      filtered = filtered.filter((m) => m.seq > sinceSeq);
    }
    if (unreadOnly) {
      filtered = filtered.filter((m) => !m.readBy.includes(forRole));
    }

    const sliced = filtered.slice(-Math.max(1, Math.min(limit, 200)));

    if (markRead && sliced.length > 0) {
      let changed = false;
      const ids = new Set(sliced.map((m) => m.id));
      for (const m of state.messages) {
        if (ids.has(m.id) && !m.readBy.includes(forRole)) {
          m.readBy.push(forRole);
          changed = true;
        }
      }
      if (changed) {
        writeState(state);
      }
    }

    const unreadCount = state.messages.filter(
      (m) => m.to === forRole && !m.readBy.includes(forRole),
    ).length;
    const latestSeq = state.messages.length > 0 ? state.messages[state.messages.length - 1].seq : 0;

    return { messages: sliced, latestSeq, unreadCount };
  };

  // Only take the exclusive lock when markRead may mutate bridge.json; read-only polls remain lock-free
  return markRead ? withBridgeLock(execRead) : execRead();
}

export async function waitForBridgeReply(options: {
  messageId: string;
  forRole: BridgeRole;
  timeoutMs: number;
}): Promise<BridgeMessage | null> {
  const deadline = Date.now() + Math.max(1000, options.timeoutMs);
  while (Date.now() < deadline) {
    const state = readState();
    const reply = state.messages.find(
      (m) => m.to === options.forRole && m.replyTo === options.messageId,
    );
    if (reply) {
      withBridgeLock(() => {
        const fresh = readState();
        const target = fresh.messages.find((m) => m.id === reply.id);
        if (target && !target.readBy.includes(options.forRole)) {
          target.readBy.push(options.forRole);
          writeState(fresh);
        }
      });
      return reply;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return null;
}
