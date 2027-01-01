# 2-connect-mcp Tool Catalog & Operational Recipes (v3.2)

## Tool Inventory (31 Antigravity Tools + 3 Bridge Tools)

### Layer 1 — Direct Official Codex Desktop App (Recommended for Official-Only Providers)
- `codex_app_dispatch`: Background `PostMessageW` + `WM_NULL` dispatch via Rust daemon (`newChat`, `clearBeforeSend`, `projectPath`, `verifySubmitted`, `appendBridgeHint`, `wait`, `timeoutSeconds`). Returns `submissionVerified`, `guiEngine`, and `suggestedWatchCommand`.
- `codex_official_sessions`: Incremental byte-offset reader over `~/.codex/sessions/` (skips `>256 KB` base64 image lines; returns cache telemetry).
- `codex_official_read`: Full detail for a session (`status`: `running | completed | aborted | idle`, `completedTurns`, `abortedTurns`, `toolCallCount`, `reasoningCount`, `outputFiles`, plus optional `syncToDir` one-step deliverable copy).
- `chatgpt_app_launch`: Find/launch/focus Official Codex Desktop window (`OpenAI.Codex`). Auto-detects minimized (`IsIconic`) windows.
- `chatgpt_app_screenshot`: Fast native Rust `PrintWindow` JPEG (`0.75x`, ~35–55 KB, ~260 ms). Auto-restores minimized windows and prunes old screenshots.
- `chatgpt_app_read_ui`: PowerShell UI Automation tree inspection (useful when hunting for an unfamiliar button/dialog).
- `chatgpt_app_send_text`: Low-level background text injection (`clearBeforeSend`, `pressEnter`, `focusComposer`).
- `chatgpt_app_interact`: Background `click`, `double_click`, `right_click`, `scroll`, `hotkey`, `paste_text` (Rust fast-path for coordinates, keys, and `"New chat"`; PowerShell UIA fallback for arbitrary `elementName`).

### Layer 2 — Unified Command Center & Two-Way Bridge
- `codex_dashboard`: Single snapshot of `guiEngine` (Rust daemon PID/health), `officialCodex` sessions/cache, `app-server` threads, `claudeJobs`, `pendingRequests`, `approvalPolicy`, `telemetry`, and unread bridge messages.
- `codex_metrics`: Historical task duration, retries, auto-continues, and approval stats.
- `bridge_send` / `bridge_read`: Direct Antigravity ↔ worker messaging persisted in `~/.2-connect-mcp/bridge.json` with kernel-atomic `O_EXCL` lockfile.
- `codex_memory`: Persistent per-project memory (`get`, `upsert`, `delete`, `list`).
- `watch_wait_event`: Short synchronous event waiter (`<= 120s`); for longer waits use `dist/wait-trigger.js`.

### Layer 3 — Claude Code & Arena Orchestration
- `claude_run_task`: Launch isolated Claude Code session (`--session-id`, `--output-format stream-json`, `--strict-mcp-config`, `expectedFiles`, `fallbackModel`, `maxAutoContinues`).
- `claude_continue_task`: Resume an existing Claude Code `jobId` via `--resume <sessionId>`.
- `claude_status` / `claude_stop_task`: Inspect live activity/missing files or stop a running job.
- `arena_dispatch`: Launch Codex RPC + Claude Code head-to-head on the same task.

### Layer 4 — Codex App-Server RPC (ChatGPT Team/Plus Official Accounts Only)
- `codex_status`, `codex_list_threads`, `codex_read_thread`, `codex_start_thread`, `codex_send_message`, `codex_batch_dispatch`, `codex_review_diff`, `codex_watch_events`, `codex_set_approval_policy`, `codex_steer_turn`, `codex_interrupt_turn`, `codex_respond_request`.

### Companion `antigravity-bridge` Tools (Exposed to Codex & Claude Code)
- `antigravity_report`: Push completion/progress/blocked report back to Antigravity.
- `antigravity_ask`: Ask Antigravity a question and optionally wait for reply.
- `antigravity_inbox`: Read messages sent from Antigravity.

## Build, Install & Diagnostics

```powershell
# Full build (TypeScript + native Rust Win32 daemon)
npm run build:all

# Run full v3.2 smoke & concurrency suite (includes 8-process O_EXCL bridge lock test)
npm run test:smoke

# Install 2-connect-mcp skill globally for Antigravity, Codex, and Claude Code
npm run install:skill

# Dry-run npm package contents check
npm pack --dry-run
```

## Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `403 Forbidden` on `codex_start_thread` / `codex_batch_dispatch` | Provider (e.g. `api.xingchiapi.com`) only allows Official Codex Desktop/CLI | Switch to `codex_app_dispatch` + `codex_official_read` (never spoof headers). |
| `submissionVerified: false` on `codex_app_dispatch` | Codex Desktop showing modal/approval popup or slow sandbox creation | Call `chatgpt_app_screenshot` to inspect UI; check `codex_official_sessions` 5s later. |
| Screenshot looks empty right after `sendText` with `pressEnter: false` | Chromium throttles background repaints when RDP is `Disc` (~200–350 ms/frame) | Use `waitAfterMs >= 400` before capturing a screenshot (default in `codex_app_dispatch` is `500`). |
| `guiEngine.engine` shows `powershell-fallback` | `dist/codex-gui-helper.exe` not built or `TWO_CONNECT_DISABLE_RUST=1` | Run `npm run build:rust` (requires `stable-x86_64-pc-windows-gnu` or MSVC Rust toolchain). |
| Antigravity still shows old tool list after rebuild | MCP server process cached in current Antigravity session | Click **Refresh / Reload** on `2-connect-mcp` in **Additional Options (`...`) → MCP Servers**. |
