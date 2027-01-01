#!/usr/bin/env node
/**
 * Zero-token background wakeup trigger for Antigravity (v2.6).
 * Watches ~/.2-connect-mcp/live-state.json, ~/.2-connect-mcp/bridge.json, and optionally
 * ~/.codex/sessions/ (Official Codex Desktop App & CLI rollouts) and exits immediately with
 * a structured JSON payload when:
 *   - Official Codex Desktop App completes a turn or reports via `antigravity-bridge` (--official-codex)
 *   - Codex App Server finishes a turn, requests approval/input, hits an error, or updates a milestone
 *   - Claude Code completes, fails, stops, retries, or auto-continues
 *   - Either agent sends a message via `antigravity-bridge`
 *
 * Usage:
 *   node dist/wait-trigger.js [--since-event-seq 0] [--since-bridge-seq 0] [--thread <id>] [--job <id>] [--milestones] [--official-codex] [--after-ms <epochMs>] [--timeout 1800]
 */
import fs from "node:fs";
import path from "node:path";
import { getBridgeDir, getBridgeFilePath, readBridgeMessages } from "./bridge-store.js";
import { findOfficialSessionFile, getCodexSessionsDir, parseOfficialSessionFile } from "./codex-session-watcher.js";
import { getLiveStatePath, type LiveStateSnapshot } from "./live-state.js";

function getArg(name: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

const hasFlag = (name: string) => process.argv.includes(name);

const sinceEventSeqArg = getArg("--since-event-seq");
const sinceBridgeSeqArg = getArg("--since-bridge-seq");
const filterThreadId = getArg("--thread");
const filterJobId = getArg("--job");
const includeMilestones = hasFlag("--milestones");
const watchOfficialCodex = hasFlag("--official-codex");
const afterMsArg = getArg("--after-ms");
const afterMs = afterMsArg !== undefined ? Number(afterMsArg) : Date.now() - 2000;
const afterThreadId = getArg("--after-thread");
const afterTurnsArg = getArg("--after-turns");
const afterTurns = afterTurnsArg !== undefined ? Number(afterTurnsArg) : 0;
const timeoutSec = Math.max(1, Number(getArg("--timeout", "1800")) || 1800);

function readLiveState(): LiveStateSnapshot | null {
  const p = getLiveStatePath();
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as LiveStateSnapshot;
  } catch {
    return null;
  }
}

const initialState = readLiveState();
const initialBridge = readBridgeMessages({ forRole: "antigravity", markRead: false, limit: 1 });

const baselineEventSeq =
  sinceEventSeqArg !== undefined ? Number(sinceEventSeqArg) : (initialState?.latestEventSeq ?? 0);
const baselineBridgeSeq =
  sinceBridgeSeqArg !== undefined ? Number(sinceBridgeSeqArg) : initialBridge.latestSeq;

const TERMINAL_AND_URGENT_METHODS = new Set([
  "turn/completed",
  "error",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
  "item/permissions/requestApproval",
  "mcpServer/elicitation/request",
  "app-server/exited",
  "claude/completed",
  "claude/failed",
  "claude/stopped",
]);

const MILESTONE_METHODS = new Set([
  "turn/diff/updated",
  "turn/plan/updated",
  "claude/retry",
  "claude/auto_continue",
]);

function checkTrigger(): Record<string, unknown> | null {
  // 1. Check new bridge messages from Codex App / Claude Code -> Antigravity
  const bridge = readBridgeMessages({
    forRole: "antigravity",
    sinceSeq: baselineBridgeSeq,
    markRead: false,
    limit: 20,
  });
  const matchingBridge = bridge.messages.filter((m) => {
    if (m.from !== "chatgpt") return false;
    if (filterThreadId && m.threadId && m.threadId !== filterThreadId) return false;
    return true;
  });
  if (matchingBridge.length > 0) {
    const officialFile = watchOfficialCodex ? findOfficialSessionFile(filterThreadId) : null;
    const officialSession = officialFile ? parseOfficialSessionFile(officialFile, { tailMessages: 6 }) : null;
    // Prevent cross-agent false wakeup: when watching a specific Official Codex thread that is still running,
    // ignore untagged bridge reports (e.g. from a parallel Claude Code job) unless threadId matches explicitly.
    const hasExactThreadMatch = Boolean(filterThreadId && matchingBridge.some((m) => m.threadId === filterThreadId));
    const shouldDeferBridge =
      watchOfficialCodex &&
      Boolean(filterThreadId) &&
      !hasExactThreadMatch &&
      officialSession?.status === "running";
    if (!shouldDeferBridge) {
      return {
        trigger: "bridge_message",
        timestamp: new Date().toISOString(),
        messages: matchingBridge,
        latestBridgeSeq: bridge.latestSeq,
        ...(officialSession ? { officialSession } : {}),
      };
    }
  }

  // 1b. Official Codex Desktop App / CLI rollout check (incremental cache + multi-turn anti-false-wakeup guard)
  if (watchOfficialCodex) {
    const file = findOfficialSessionFile(filterThreadId);
    if (file) {
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs >= afterMs) {
          const detail = parseOfficialSessionFile(file, { tailMessages: 8 });
          const isSameBaselineThread = Boolean(afterThreadId && detail.threadId === afterThreadId);
          const endedTurns = detail.completedTurns + detail.abortedTurns;
          const minRequiredTurns = isSameBaselineThread ? afterTurns + 1 : 1;

          if (endedTurns >= minRequiredTurns) {
            if (detail.status === "completed" && detail.lastAssistantMessage) {
              return {
                trigger: "official_codex_completed",
                timestamp: new Date().toISOString(),
                officialSession: detail,
                latestBridgeSeq: bridge.latestSeq,
              };
            }
            if (detail.status === "aborted") {
              return {
                trigger: "official_codex_aborted",
                timestamp: new Date().toISOString(),
                officialSession: detail,
                latestBridgeSeq: bridge.latestSeq,
              };
            }
          }
        }
      } catch {
        // ignore transient read while Official Codex is appending
      }
    }
  }

  // 2. Check live-state.json for pending approvals, Codex events, or Claude Code job completion
  const state = readLiveState();
  if (state) {
    const pending = (state.pendingRequests ?? []).filter(
      (r) => !filterThreadId || !r.threadId || r.threadId === filterThreadId,
    );
    if (pending.length > 0 && state.latestEventSeq > baselineEventSeq && !filterJobId) {
      return {
        trigger: "pending_approval",
        timestamp: new Date().toISOString(),
        latestEventSeq: state.latestEventSeq,
        pendingRequests: pending,
      };
    }

    // Direct check if watching a specific Claude job that already transitioned to terminal state
    if (filterJobId && state.claudeJobs?.[filterJobId]) {
      const job = state.claudeJobs[filterJobId];
      if (job.status !== "running") {
        return {
          trigger: `claude_${job.status}`,
          timestamp: new Date().toISOString(),
          latestEventSeq: state.latestEventSeq,
          claudeJob: job,
        };
      }
    }

    const sig = state.lastSignificantEvent;
    if (sig && sig.seq > baselineEventSeq) {
      const isWatchedMethod =
        TERMINAL_AND_URGENT_METHODS.has(sig.method) ||
        (includeMilestones && MILESTONE_METHODS.has(sig.method));

      const matchesFilter =
        (!filterThreadId || !sig.threadId || sig.threadId === filterThreadId) &&
        (!filterJobId || !sig.jobId || sig.jobId === filterJobId);

      if (isWatchedMethod && matchesFilter) {
        const threadSnap = sig.threadId ? state.threads?.[sig.threadId] ?? null : null;
        const claudeSnap = sig.jobId ? state.claudeJobs?.[sig.jobId] ?? null : null;
        return {
          trigger: sig.method === "turn/completed" ? "turn_completed" : sig.method,
          timestamp: new Date().toISOString(),
          latestEventSeq: state.latestEventSeq,
          event: sig,
          thread: threadSnap,
          claudeJob: claudeSnap,
          pendingRequests: pending,
        };
      }
    }
  }

  return null;
}

const immediate = checkTrigger();
if (immediate) {
  console.log(JSON.stringify(immediate, null, 2));
  process.exit(0);
}

const dir = getBridgeDir();
fs.mkdirSync(dir, { recursive: true });

let finished = false;
const extraWatchers: fs.FSWatcher[] = [];
function finish(payload: Record<string, unknown>, code = 0) {
  if (finished) return;
  finished = true;
  try {
    watcher.close();
  } catch {
    // ignore
  }
  for (const w of extraWatchers) {
    try {
      w.close();
    } catch {
      // ignore
    }
  }
  clearInterval(fallbackTimer);
  clearTimeout(deadlineTimer);
  console.log(JSON.stringify(payload, null, 2));
  process.exit(code);
}

const watchedFiles = new Set([path.basename(getLiveStatePath()), path.basename(getBridgeFilePath())]);
const watcher = fs.watch(dir, (_eventType, filename) => {
  if (filename && !watchedFiles.has(String(filename))) return;
  const hit = checkTrigger();
  if (hit) finish(hit, 0);
});

// Event-driven fs.watch directly on ~/.codex/sessions/YYYY/MM/DD/ for instant (<50ms) Official Codex wakeup
if (watchOfficialCodex) {
  const sessionsRoot = getCodexSessionsDir();
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const watchTargets = [
    path.join(sessionsRoot, yyyy, mm, dd),
    path.join(sessionsRoot, yyyy, mm),
    sessionsRoot,
  ];
  const seenDirs = new Set<string>();
  for (const d of watchTargets) {
    if (seenDirs.has(d) || !fs.existsSync(d)) continue;
    seenDirs.add(d);
    try {
      const sw = fs.watch(d, () => {
        const hit = checkTrigger();
        if (hit) finish(hit, 0);
      });
      extraWatchers.push(sw);
    } catch {
      // ignore watch error on restricted folder; fallback timer covers it
    }
  }
}

const fallbackTimer = setInterval(() => {
  const hit = checkTrigger();
  if (hit) finish(hit, 0);
}, watchOfficialCodex ? 2000 : 1000);

const deadlineTimer = setTimeout(() => {
  finish(
    {
      trigger: "timeout",
      timeoutSec,
      baselineEventSeq,
      baselineBridgeSeq,
      watchOfficialCodex,
      timestamp: new Date().toISOString(),
    },
    0,
  );
}, timeoutSec * 1000);
