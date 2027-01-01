# 2-connect-mcp (v3.2 Hybrid Rust Daemon + TypeScript MCP)

MCP server 2 chiều **Direct Official Codex + Dual-Agent Orchestrator** kết hợp **TypeScript MCP Server** (31 tools, khóa liên tiến trình `O_EXCL` cho `bridge.json`, dispatch mutex queue, post-submit verification) với **Persistent Rust Win32 Daemon** (`native/codex-gui-rs` → `dist/codex-gui-helper.exe serve`, Per-Monitor DPI v2, tự khôi phục cửa sổ Minimize `IsIconic`, 0ms process spawn, hàng rào đồng bộ `SendMessageTimeoutW(WM_NULL)`, lệnh gộp nguyên tử `dispatch`, tự fallback PowerShell nếu chưa build) giúp **Antigravity** điều khiển trực tiếp **Codex Desktop App / CLI chính thức** (không giả mạo client, không vượt qua xác thực) VÀ điều phối **Claude Code** trên Windows.

## Kiến trúc 3 chế độ kết nối (31 tools Antigravity + 3 tools Bridge)

1. **Liên kết trực tiếp Codex Desktop App / CLI chính thức (v2.7 — hoạt động với mọi provider kể cả `api.xingchiapi.com`)**
   - `codex_app_dispatch`: Đẩy lệnh **100% chạy nền** qua `PostMessageW` vào `Chrome_RenderWidgetHostHWND` của **Codex Desktop App chính thức** (**hoạt động ngay cả khi tắt/ngắt RDP `Disc`**, không cướp chuột/focus/clipboard), tự xóa nháp tồn đọng (`clearBeforeSend` bằng `PostClearComposerAt`), hỗ trợ `newChat`, `projectPath`, chụp baseline chống báo hoàn tất giả khi chat nhiều lượt (`--after-thread`, `--after-turns`), và trả sẵn `suggestedWatchCommand`.
   - `codex_official_sessions` & `codex_official_read`: Bộ đọc tăng dần (**incremental byte-offset cache** + **`StringDecoder("utf8")` chống vỡ tiếng Việt cắt ngang** + **bỏ qua dòng ảnh base64 > 256 KB**), xử lý chuẩn trạng thái `running`/`completed`/`aborted`/`idle`, đếm `toolCallCount`/`reasoningCount`, và tự động quét `outputFiles` trong thư mục làm việc của Codex.
   - `wait-trigger.js --official-codex`: Chờ đánh thức tức thì không tốn token cho task dài (5–30 phút), hỗ trợ `--after-thread` + `--after-turns` (multi-turn) và `official_codex_aborted`.
   - `chatgpt_app_launch`, `chatgpt_app_screenshot` (nén JPEG 0.75x + tự dọn ảnh cũ), `chatgpt_app_send_text`, `chatgpt_app_interact` (biên dịch sẵn Win32 DLL cache, lọc chặt `ControlType::Edit`).
2. **Điều khiển trực tiếp Codex App-Server RPC (khi dùng tài khoản ChatGPT Team/Plus chính chủ)**
   - `codex_dashboard`, `codex_status`, `codex_start_thread`, `codex_send_message` (chống timeout 120s + `wait-trigger.js` 30p), `codex_batch_dispatch`, `codex_review_diff` (quét file rác `.tmp`), `codex_set_approval_policy` (tự duyệt an toàn + tự duyệt `antigravity-bridge`), `codex_memory`, `codex_metrics`, `watch_wait_event`.
3. **Điều phối đa phiên Claude Code + Arena song song**
   - `claude_run_task`, `claude_continue_task` (`--session-id` / `--resume` cách ly phiên tuyệt đối), `claude_status`, `claude_stop_task`, `arena_dispatch`.
   - Streaming tiến độ live (`stream-json`), `--append-system-prompt`, `--strict-mcp-config` (`antigravity-bridge`), Auto-Continue, Auto-Retry, Stall Watchdog và Automatic Model Failover (`fallbackModel`).

## Build, Đóng Gói & Cài Skill Cho Các Agent Khác

```powershell
# 1) Cài dependency & build TypeScript + Rust Win32 Daemon
npm install
npm run build:all

# 2) Cài skill 2-connect-mcp ra toàn hệ thống (Antigravity, Codex, Claude Code)
npm run install:skill

# 3) Kiểm thử toàn bộ (31 tools + Rust daemon + khóa O_EXCL 8 tiến trình đồng thời)
npm run test:smoke

# 4) Đóng gói tarball phát hành gọn sạch (bao gồm dist/, Rust source, và SKILL.md)
npm pack
```

Skill đi kèm nằm tại [.agents/skills/2-connect-mcp/SKILL.md](.agents/skills/2-connect-mcp/SKILL.md) (kèm bảng tham chiếu 31 tool tại [references/tools-and-recipes.md](.agents/skills/2-connect-mcp/references/tools-and-recipes.md)). Khi chạy `npm run install:skill`, skill được cài tự động vào `~/.gemini/config/skills/2-connect-mcp/`, `~/.agents/skills/2-connect-mcp/` và `~/.claude/skills/2-connect-mcp/` để mọi agent khác tự nhận diện và biết cách vận hành chuẩn xác.
