---
name: 2-connect-mcp
description: >-
  Orchestrate the Official Codex Desktop App (Windows), Codex App-Server RPC, and Claude Code
  two-way through the 2-connect-mcp server (v3.2 Hybrid Rust Daemon + TypeScript MCP).
  Use this skill whenever the user asks to delegate, monitor, coordinate, or review tasks
  with Codex Desktop App, ChatGPT Desktop App, Claude Code, or multi-agent parallel workflows,
  sync deliverables from Codex sandboxes, or troubleshoot the 2-connect-mcp bridge and Rust GUI daemon.
---

# 2-connect-mcp Orchestration Playbook (v3.2)

`2-connect-mcp` is a two-way MCP bridge (31 Antigravity tools + 3 companion `antigravity-bridge` tools) backed by a persistent native Rust Win32 GUI daemon (`codex-gui-helper.exe serve`, ~8 ms IPC, works in background even when RDP is disconnected `Disc`, Per-Monitor DPI v2, auto-restores minimized windows).

For the complete 31-tool catalog, parameters, and troubleshooting matrix, see [references/tools-and-recipes.md](./references/tools-and-recipes.md).

## 1. Choose the Right Execution Mode

| Need | Primary Tool(s) | Why |
| :--- | :--- | :--- |
| **Drive Official Codex Desktop App** (required for strict official-client providers such as `api.xingchiapi.com`, or when user wants live visible Codex Desktop work) | `codex_app_dispatch` → `wait-trigger.js --official-codex` → `codex_official_read` | Official Codex itself makes the API call (zero spoofing, zero 403). Runs 100% in background via Rust `PostMessageW` + `WM_NULL` sync. |
| **Run parallel / headless Claude Code sessions** | `claude_run_task`, `claude_continue_task`, `claude_status`, `claude_stop_task` | Isolated `--session-id` / `--resume`, `stream-json`, auto-continue, stall watchdog, `fallbackModel`, strict `antigravity-bridge` MCP injection. |
| **Dual-agent parallel work (Codex Desktop + Claude Code)** | Call `codex_app_dispatch(wait: false)` + `claude_run_task(wait: false)` in parallel → monitor with `codex_dashboard` | Both agents push `antigravity_report` into `bridge.json` protected by kernel-atomic `O_EXCL` lockfile (0 lost reports). |
| **Direct Codex App-Server RPC** (only when using an official ChatGPT Team/Plus account that permits `codex app-server`) | `codex_start_thread`, `codex_send_message`, `codex_batch_dispatch`, `codex_set_approval_policy` | Supports multi-thread parallel RPC and smart approval rules. **Do NOT use on providers that ban non-official RPC clients.** |

## 2. Standard Production Workflow: Official Codex Desktop App

Follow this exact loop for reliable, zero-timeout orchestration:

1. **Dispatch cleanly (non-blocking for tasks > 60s):**
   - Call `codex_app_dispatch` with:
     - `text`: clear prompt (include concrete deliverables & verification command).
     - `newChat: true` for a fresh task (automatically sets `clearBeforeSend: true` to wipe leftover unsent drafts), or `newChat: false` to continue the active thread.
     - `projectPath`: optional absolute target folder hint.
     - `verifySubmitted: true` (default; confirms Official Codex accepted the turn).
     - `wait: false` for medium/heavy tasks (especially `gpt-6.1-sol Extra High` which can take 2–15 minutes).
   - Inspect `submissionVerified`. If `false`, call `chatgpt_app_screenshot` to check for an approval prompt or modal dialog.
2. **Wait with zero polling tokens:**
   - Run the exact `suggestedWatchCommand` returned by `codex_app_dispatch` as a background command:
     ```powershell
     node dist/wait-trigger.js --official-codex --since-bridge-seq <N> --after-ms <T> --after-thread <id> --after-turns <K> --timeout 1800
     ```
   - Stop calling tools and let reactive wakeup notify you when the command exits. It watches both `~/.2-connect-mcp/bridge.json` and `~/.codex/sessions/YYYY/MM/DD/` via native `fs.watch`, ignores unrelated Claude Code reports while the target Codex thread is still `running`, and wakes immediately on `official_codex_completed`, `official_codex_aborted`, or `bridge_message`.
3. **Read results & sync deliverables in 1 step:**
   - Call `codex_official_read` with `threadId` (optional; defaults to latest) and `syncToDir: "<abs-repo-subdir>"` to automatically copy non-`work/` deliverables out of Codex's `Documents\Codex\...` sandbox directly into the workspace.
   - Read `bridge_read` to collect any structured reports pushed via `antigravity_report`.
4. **Follow-up turns on the same thread:**
   - Call `codex_app_dispatch({ newChat: false, clearBeforeSend: false, text: "...", wait: false })`. The returned `suggestedWatchCommand` automatically includes `--after-thread <id> --after-turns <K>` so Turn 2 never false-wakes on Turn 1.

## 3. Dual-Agent Parallel Workflow (Codex Desktop + Claude Code)

1. Call `codex_app_dispatch(..., wait: false)` and `claude_run_task(..., wait: false, expectedFiles: [...])` in parallel.
2. Monitor both in a single call with `codex_dashboard` (returns `guiEngine`, `officialCodex.runningCount`, `officialCodex.sessions`, `claudeJobs`, `pendingRequests`, and unread bridge messages).
3. Always pass `--thread <codexThreadId>` to `wait-trigger.js --official-codex` when a parallel Claude Code job is running so Claude's `antigravity_report` does not prematurely wake the Codex watcher.
4. After both finish, sync Codex's deliverables via `codex_official_read(syncToDir)` and run Claude's verification/tests locally.

## 4. Companion Agent Role (Inside Codex or Claude Code)

When you are the worker agent (Codex or Claude Code) connected to the `antigravity-bridge` MCP server:
- Call `antigravity_report` (`status: "done" | "progress" | "blocked"`, `text` with absolute paths of created/edited files and verification results) as soon as a task finishes or hits a blocker.
- Call `antigravity_ask` only when a genuine human/orchestrator decision is required.
- Call `antigravity_inbox` to read follow-up messages sent via `bridge_send`.

## 5. Strict Guardrails

- **Never spoof headers, User-Agent, or `clientInfo.name`** to bypass provider restrictions. Use `codex_app_dispatch` to drive the official client honestly.
- **Never echo raw API keys, bearer tokens, or passwords** in prompts, reports, or logs.
- **Respect single-window serialization:** `chatgpt-gui.ts` serializes concurrent `codex_app_dispatch` calls via a mutex, but logical follow-ups should wait for the current Codex Desktop turn to finish before sending the next prompt.
- **Verify builds after modifying `2-connect-mcp`:** Run `npm run build` (or `npm run build:all` if `native/codex-gui-rs` changed) and `npm run test:smoke`.
