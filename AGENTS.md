# AGENTS.md — 2-connect-mcp Repository Guide

## Architecture Overview (v3.2 Hybrid Rust + TypeScript)
- **TypeScript MCP Server (`src/` → `dist/`):** 31 Antigravity MCP tools (`src/server-antigravity.ts`) + 3 companion bridge tools (`src/server-chatgpt.ts`), incremental rollout watcher (`src/codex-session-watcher.ts`), cross-process `O_EXCL` bridge store (`src/bridge-store.ts`), event-driven wakeup CLI (`src/wait-trigger.ts`), Claude Code runner (`src/claude-runner.ts`), and Codex app-server RPC client (`src/codex-app-server.ts`).
- **Native Rust Win32 GUI Daemon (`native/codex-gui-rs/` → `dist/codex-gui-helper.exe`):** Persistent JSON-Lines stdio daemon (`serve`) using `windows-sys` + `image` (Per-Monitor DPI v2, `IsIconic` auto-restore, `PostMessageW` + `SendMessageTimeoutW(WM_NULL)` queue sync, `PrintWindow` JPEG capture). `src/chatgpt-gui.ts` connects to the daemon automatically and falls back to PowerShell if the binary is missing.
- **Bundled Skill:** `.agents/skills/2-connect-mcp/SKILL.md` (install globally with `npm run install:skill`).

## Build & Verification Commands (Windows PowerShell 5.1)
- TypeScript build: `npm run build`
- Native Rust build: `npm run build:rust`
- Full build: `npm run build:all`
- Full regression & concurrency test: `npm run test:smoke`
- Install skill globally (Antigravity + Codex + Claude Code): `npm run install:skill`

## Repository Rules
- Never spoof headers, User-Agent, or `clientInfo.name`.
- Never commit or echo raw API keys, bearer tokens, or passwords.
- Always run `npm run build` and `npm run test:smoke` before finishing code changes.
