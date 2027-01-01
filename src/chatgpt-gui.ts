import crypto from "node:crypto";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getBridgeDir } from "./bridge-store.js";

const execFileAsync = promisify(execFile);
const __guiDir = path.dirname(fileURLToPath(import.meta.url));

function resolveRustHelperPath(): string | null {
  if (process.platform !== "win32" || process.env.TWO_CONNECT_DISABLE_RUST === "1") {
    return null;
  }
  const candidates = [
    path.join(__guiDir, "codex-gui-helper.exe"),
    path.resolve(__guiDir, "..", "native", "codex-gui-rs", "target", "release", "codex-gui-helper.exe"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

class RustGuiDaemonClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private requestCount = 0;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  private ensureStarted(exePath: string): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    const child = spawn(exePath, ["serve"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    // Unref child handle so short-lived CLI scripts exit cleanly when idle; active requests keep loop alive via timers
    child.unref();

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as { id: number; ok: boolean; result?: unknown; error?: string };
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error || "Rust daemon error"));
        }
      } catch {
        // ignore non-JSON diagnostic line
      }
    });

    const cleanup = (reason: string) => {
      if (this.child === child) {
        this.child = null;
        this.rl?.close();
        this.rl = null;
      }
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`Rust GUI daemon closed (${reason})`));
        this.pending.delete(id);
      }
    };
    child.on("exit", (code) => cleanup(`exit ${code}`));
    child.on("error", (err) => cleanup(err.message));

    this.child = child;
    this.rl = rl;
    return child;
  }

  async call<T>(cmd: string, params: Record<string, unknown>, timeoutMs = 20000): Promise<T | null> {
    const exePath = resolveRustHelperPath();
    if (!exePath) return null;
    const child = this.ensureStarted(exePath);
    const id = this.nextId++;
    this.requestCount++;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Rust GUI daemon (${cmd}) timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });

      const payload = JSON.stringify({ id, cmd, params }) + "\n";
      child.stdin.write(payload, "utf8", (err) => {
        if (err) {
          const entry = this.pending.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(id);
          }
          reject(err);
        }
      });
    });
  }

  getStatus() {
    const binaryPath = resolveRustHelperPath();
    return {
      engine: (binaryPath ? "rust-daemon" : "powershell-fallback") as "rust-daemon" | "powershell-fallback",
      binaryPath,
      daemonAlive: Boolean(this.child && !this.child.killed && this.child.exitCode === null),
      daemonPid: this.child?.pid ?? null,
      requestsHandled: this.requestCount,
    };
  }

  shutdown() {
    if (this.child && !this.child.killed) {
      try {
        this.child.stdin.end();
        this.child.kill();
      } catch {
        // ignore
      }
    }
    this.child = null;
    this.rl?.close();
    this.rl = null;
  }
}

const rustDaemon = new RustGuiDaemonClient();
process.once("exit", () => rustDaemon.shutdown());

// Serialized dispatch mutex so concurrent codex_app_dispatch / sendText calls never interleave keystrokes
let guiInputQueue: Promise<unknown> = Promise.resolve();
function withGuiInputLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = guiInputQueue.then(fn, fn);
  guiInputQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function getGuiEngineInfo() {
  return rustDaemon.getStatus();
}

export function shutdownRustGuiDaemon(): void {
  rustDaemon.shutdown();
}

async function runRustHelper<T>(
  command: "ping" | "launch" | "screenshot" | "send_text" | "dispatch" | "interact",
  payload: Record<string, unknown>,
  timeoutMs = 20000,
): Promise<T | null> {
  return rustDaemon.call<T>(command, payload, timeoutMs);
}

export async function dispatchToChatGptApp(options: {
  text: string;
  newChat?: boolean;
  clearBeforeSend?: boolean;
  pressEnter?: boolean;
  waitAfterMs?: number;
  appAumid?: string;
}): Promise<{
  ok: boolean;
  launched?: boolean;
  newChat?: boolean;
  window: WindowInfo;
  composerFocused: boolean;
  sentEnter: boolean;
  elapsedMs?: number;
  engine?: string;
}> {
  return withGuiInputLock(async () => {
    const aumid = options.appAumid || process.env.CHATGPT_APP_AUMID || DEFAULT_APP_AUMID;
    const rustRes = await runRustHelper<{
      ok: boolean;
      launched?: boolean;
      newChat?: boolean;
      window: WindowInfo;
      composerFocused: boolean;
      sentEnter: boolean;
      elapsedMs?: number;
      engine?: string;
    }>("dispatch", {
      text: options.text,
      newChat: options.newChat === true,
      clearBeforeSend: options.clearBeforeSend ?? Boolean(options.newChat),
      pressEnter: options.pressEnter !== false,
      waitAfterMs: Math.max(50, Math.min(options.waitAfterMs ?? 500, 10000)),
      appAumid: aumid,
    });
    if (rustRes) return rustRes;

    // Fallback path when Rust binary is unavailable
    const win = await launchOrFocusChatGptApp({ focus: false, launchIfMissing: true, appAumid: aumid });
    if (!win.found) {
      throw new Error("Official Codex / ChatGPT Desktop App window not found.");
    }
    if (options.newChat) {
      try {
        await interactWithChatGptApp({ action: "click", elementName: "New chat" });
      } catch {
        await interactWithChatGptApp({ action: "click", x: 80, y: 108 });
      }
      await new Promise((r) => setTimeout(r, 650));
    }
    const sent = await sendTextToChatGptAppInternal({
      text: options.text,
      pressEnter: options.pressEnter !== false,
      focusComposer: true,
      clearBeforeSend: options.clearBeforeSend ?? Boolean(options.newChat),
      waitAfterMs: options.waitAfterMs ?? 500,
    });
    return { ...sent, newChat: Boolean(options.newChat), engine: "powershell-fallback" };
  });
}

export interface WindowInfo {
  found: boolean;
  launched?: boolean;
  hwnd: number;
  pid: number;
  processName: string;
  title: string;
  bounds: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  minimized?: boolean;
}

export interface UiNodeInfo {
  index: number;
  depth: number;
  controlType: string;
  name: string;
  automationId: string;
  value: string;
  isEnabled: boolean;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
    screenX: number;
    screenY: number;
  };
}

export interface ScreenshotResult {
  window: WindowInfo;
  filePath: string;
  base64Data: string;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  sizeBytes: number;
  captureMethod: string;
  cleanedOldCount: number;
}

const DEFAULT_APP_AUMID = "OpenAI.Codex_2p2nqsd0c76g0!App";

async function runPowerShellJson<T>(script: string, timeoutMs = 25000): Promise<T> {
  if (process.platform !== "win32") {
    throw new Error("ChatGPT Desktop App GUI control is only supported on Windows.");
  }
  const wrapped = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
${script}
`;
  const tmpDir = path.join(getBridgeDir(), "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpFile = path.join(tmpDir, `ps-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.ps1`);
  // UTF-8 with BOM so Windows PowerShell 5.1 parses Unicode characters cleanly
  fs.writeFileSync(tmpFile, "\uFEFF" + wrapped, "utf8");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", tmpFile],
      {
        timeout: timeoutMs,
        maxBuffer: 25 * 1024 * 1024,
        windowsHide: true,
      },
    );
    const trimmed = stdout.trim();
    const lastJsonStart = trimmed.lastIndexOf("\n");
    const candidate = trimmed.startsWith("{") || trimmed.startsWith("[")
      ? trimmed
      : lastJsonStart >= 0
        ? trimmed.slice(lastJsonStart + 1)
        : trimmed;
    return JSON.parse(candidate) as T;
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}

const WIN32_CSHARP_SOURCE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class ChatGptWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    public static IntPtr FindInputTarget(IntPtr topHwnd) {
        IntPtr found = IntPtr.Zero;
        EnumChildWindows(topHwnd, (h, l) => {
            var cls = new StringBuilder(128);
            GetClassName(h, cls, cls.Capacity);
            if (cls.ToString().Equals("Chrome_RenderWidgetHostHWND", StringComparison.OrdinalIgnoreCase)) {
                found = h;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found != IntPtr.Zero ? found : topHwnd;
    }

    public static void ActivateBackground(IntPtr topHwnd, IntPtr targetHwnd) {
        PostMessageW(topHwnd, 0x0006, (IntPtr)1, IntPtr.Zero);   // WM_ACTIVATE (WA_ACTIVE)
        PostMessageW(targetHwnd, 0x0007, IntPtr.Zero, IntPtr.Zero); // WM_SETFOCUS
        System.Threading.Thread.Sleep(45);
    }

    public static void PostClickScreen(IntPtr topHwnd, int screenX, int screenY, bool rightButton, bool doubleClick) {
        IntPtr target = FindInputTarget(topHwnd);
        ActivateBackground(topHwnd, target);
        POINT pt = new POINT { X = screenX, Y = screenY };
        ScreenToClient(target, ref pt);
        int lparamVal = ((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF);
        IntPtr lp = (IntPtr)lparamVal;
        uint downMsg = rightButton ? 0x0204u : 0x0201u;
        uint upMsg = rightButton ? 0x0205u : 0x0202u;
        IntPtr mk = rightButton ? (IntPtr)2 : (IntPtr)1;
        PostMessageW(target, 0x0200, IntPtr.Zero, lp); // WM_MOUSEMOVE
        System.Threading.Thread.Sleep(20);
        PostMessageW(target, downMsg, mk, lp);
        System.Threading.Thread.Sleep(40);
        PostMessageW(target, upMsg, IntPtr.Zero, lp);
        if (doubleClick) {
            System.Threading.Thread.Sleep(50);
            PostMessageW(target, rightButton ? 0x0206u : 0x0203u, mk, lp);
            System.Threading.Thread.Sleep(35);
            PostMessageW(target, upMsg, IntPtr.Zero, lp);
        }
    }

    public static void PostScrollScreen(IntPtr topHwnd, int screenX, int screenY, int delta) {
        IntPtr target = FindInputTarget(topHwnd);
        ActivateBackground(topHwnd, target);
        int lparamVal = ((screenY & 0xFFFF) << 16) | (screenX & 0xFFFF);
        int wparamVal = ((delta & 0xFFFF) << 16);
        PostMessageW(target, 0x020A, (IntPtr)wparamVal, (IntPtr)lparamVal); // WM_MOUSEWHEEL
    }

    public static void PostUnicodeText(IntPtr topHwnd, string text) {
        IntPtr target = FindInputTarget(topHwnd);
        ActivateBackground(topHwnd, target);
        if (string.IsNullOrEmpty(text)) return;
        int count = 0;
        for (int i = 0; i < text.Length; i++) {
            int code = (int)text[i];
            if (code == 13) continue; // skip CR
            if (code == 10) {
                // Use space for inline LF so WM_CHAR does not trigger premature Enter submit
                PostMessageW(target, 0x0102, (IntPtr)32, (IntPtr)1);
            } else {
                PostMessageW(target, 0x0102, (IntPtr)code, (IntPtr)1); // WM_CHAR (UTF-16)
            }
            count++;
            if (count % 40 == 0) System.Threading.Thread.Sleep(8);
        }
    }

    public static void PostClearComposerAt(IntPtr topHwnd, int screenX, int screenY) {
        IntPtr target = FindInputTarget(topHwnd);
        ActivateBackground(topHwnd, target);
        POINT pt = new POINT { X = screenX, Y = screenY };
        ScreenToClient(target, ref pt);
        int lparamVal = ((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF);
        IntPtr lp = (IntPtr)lparamVal;
        // Perform 2 passes of rapid triple-click (selects entire paragraph) + Backspace
        for (int pass = 0; pass < 2; pass++) {
            PostMessageW(target, 0x0200, IntPtr.Zero, lp); // WM_MOUSEMOVE
            PostMessageW(target, 0x0201, (IntPtr)1, lp);   // click 1 down
            System.Threading.Thread.Sleep(25);
            PostMessageW(target, 0x0202, IntPtr.Zero, lp); // click 1 up
            System.Threading.Thread.Sleep(35);
            PostMessageW(target, 0x0203, (IntPtr)1, lp);   // click 2 dblclk
            System.Threading.Thread.Sleep(25);
            PostMessageW(target, 0x0202, IntPtr.Zero, lp); // click 2 up
            System.Threading.Thread.Sleep(35);
            PostMessageW(target, 0x0201, (IntPtr)1, lp);   // click 3 down (triple-click selects paragraph)
            System.Threading.Thread.Sleep(25);
            PostMessageW(target, 0x0202, IntPtr.Zero, lp); // click 3 up
            System.Threading.Thread.Sleep(50);
            PostVirtualKey(topHwnd, 0x08); // VK_BACK
            System.Threading.Thread.Sleep(40);
        }
    }

    public static void PostVirtualKey(IntPtr topHwnd, byte vk) {
        IntPtr target = FindInputTarget(topHwnd);
        ActivateBackground(topHwnd, target);
        uint scan = MapVirtualKey(vk, 0);
        uint lpDown = 1u | (scan << 16);
        uint lpUp = 1u | (scan << 16) | (1u << 30) | (1u << 31);
        PostMessageW(target, 0x0100, (IntPtr)vk, (IntPtr)unchecked((int)lpDown)); // WM_KEYDOWN
        System.Threading.Thread.Sleep(35);
        PostMessageW(target, 0x0101, (IntPtr)vk, (IntPtr)unchecked((int)lpUp));   // WM_KEYUP
    }

    public static void ForceForeground(IntPtr hWnd) {
        if (IsIconic(hWnd)) {
            ShowWindow(hWnd, 9);
        } else {
            ShowWindow(hWnd, 5);
        }
        IntPtr fg = GetForegroundWindow();
        uint curTid = GetCurrentThreadId();
        uint fgPid;
        uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint targetPid;
        uint targetTid = GetWindowThreadProcessId(hWnd, out targetPid);
        bool attachedFg = false;
        bool attachedTarget = false;
        try {
            if (fgTid != 0 && fgTid != curTid) attachedFg = AttachThreadInput(curTid, fgTid, true);
            if (targetTid != 0 && targetTid != curTid) attachedTarget = AttachThreadInput(curTid, targetTid, true);
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
        } finally {
            if (attachedTarget) AttachThreadInput(curTid, targetTid, false);
            if (attachedFg) AttachThreadInput(curTid, fgTid, false);
        }
    }

    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public static void TapKey(byte vk) {
        byte scan = (byte)MapVirtualKey(vk, 0);
        keybd_event(vk, scan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(30);
        keybd_event(vk, scan, 2, UIntPtr.Zero);
    }

    public static void SendCombo(byte modVk, byte keyVk) {
        byte modScan = (byte)MapVirtualKey(modVk, 0);
        byte keyScan = (byte)MapVirtualKey(keyVk, 0);
        keybd_event(modVk, modScan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(35);
        keybd_event(keyVk, keyScan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(35);
        keybd_event(keyVk, keyScan, 2, UIntPtr.Zero);
        System.Threading.Thread.Sleep(35);
        keybd_event(modVk, modScan, 2, UIntPtr.Zero);
    }

    public static void SendCtrlShiftCombo(byte keyVk) {
        byte cScan = (byte)MapVirtualKey(0x11, 0);
        byte sScan = (byte)MapVirtualKey(0x10, 0);
        byte kScan = (byte)MapVirtualKey(keyVk, 0);
        keybd_event(0x11, cScan, 0, UIntPtr.Zero);
        keybd_event(0x10, sScan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(35);
        keybd_event(keyVk, kScan, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(35);
        keybd_event(keyVk, kScan, 2, UIntPtr.Zero);
        System.Threading.Thread.Sleep(35);
        keybd_event(0x10, sScan, 2, UIntPtr.Zero);
        keybd_event(0x11, cScan, 2, UIntPtr.Zero);
    }

    public static void SendSimpleHotkey(string spec) {
        if (string.IsNullOrEmpty(spec)) return;
        string s = spec.Trim();
        if (s.Equals("{ENTER}", StringComparison.OrdinalIgnoreCase) || s.Equals("ENTER", StringComparison.OrdinalIgnoreCase)) { TapKey(0x0D); return; }
        if (s.Equals("{ESC}", StringComparison.OrdinalIgnoreCase) || s.Equals("ESC", StringComparison.OrdinalIgnoreCase)) { TapKey(0x1B); return; }
        if (s.Equals("{TAB}", StringComparison.OrdinalIgnoreCase) || s.Equals("TAB", StringComparison.OrdinalIgnoreCase)) { TapKey(0x09); return; }
        if (s.Equals("{BACKSPACE}", StringComparison.OrdinalIgnoreCase)) { TapKey(0x08); return; }
        if (s.StartsWith("^+") && s.Length == 3) {
            byte vk = (byte)char.ToUpperInvariant(s[2]);
            SendCtrlShiftCombo(vk);
            return;
        }
        if (s.StartsWith("^") && s.Length == 2) {
            byte vk = (byte)char.ToUpperInvariant(s[1]);
            SendCombo(0x11, vk);
            return;
        }
        if (s.StartsWith("%") && s.Length == 2) {
            byte vk = (byte)char.ToUpperInvariant(s[1]);
            SendCombo(0x12, vk);
            return;
        }
        if (s.Length == 1) {
            TapKey((byte)char.ToUpperInvariant(s[0]));
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public class Candidate {
        public long Hwnd;
        public int Pid;
        public string ProcessName;
        public string Title;
        public int Left;
        public int Top;
        public int Width;
        public int Height;
        public bool Minimized;
        public int Score;
    }

    public static Candidate FindChatGptWindow() {
        var matches = new List<Candidate>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            int len = GetWindowTextLength(hWnd);
            if (len == 0) return true;
            var sb = new StringBuilder(len + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string procName = "";
            string procPath = "";
            try {
                var p = Process.GetProcessById((int)pid);
                procName = p.ProcessName;
                try { procPath = p.MainModule.FileName; } catch {}
            } catch {
                return true;
            }

            int score = 0;
            bool isOpenAiPkg = procPath.IndexOf("OpenAI.Codex", StringComparison.OrdinalIgnoreCase) >= 0
                || procPath.IndexOf("OpenAI.ChatGPT", StringComparison.OrdinalIgnoreCase) >= 0
                || procName.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase)
                || procName.Equals("Codex", StringComparison.OrdinalIgnoreCase);

            if (isOpenAiPkg) score += 100;
            if (title.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase) || title.Equals("Codex", StringComparison.OrdinalIgnoreCase)) score += 60;
            else if (title.IndexOf("ChatGPT", StringComparison.OrdinalIgnoreCase) >= 0 || title.IndexOf("Codex", StringComparison.OrdinalIgnoreCase) >= 0) score += 20;

            // Avoid matching browsers, terminals, or IDEs unless it's actually the OpenAI app
            if (!isOpenAiPkg) {
                string pn = procName.ToLowerInvariant();
                if (pn == "chrome" || pn == "msedge" || pn == "firefox" || pn == "code" || pn == "antigravity" || pn == "windowsterminal" || pn == "powershell" || pn == "cmd") {
                    return true;
                }
            }

            if (score <= 0) return true;

            RECT r;
            GetWindowRect(hWnd, out r);
            int w = r.Right - r.Left;
            int h = r.Bottom - r.Top;
            if (w < 150 || h < 150) return true;

            matches.Add(new Candidate {
                Hwnd = hWnd.ToInt64(),
                Pid = (int)pid,
                ProcessName = procName,
                Title = title,
                Left = r.Left,
                Top = r.Top,
                Width = w,
                Height = h,
                Minimized = IsIconic(hWnd),
                Score = score + (w * h > 200000 ? 10 : 0)
            });
            return true;
        }, IntPtr.Zero);

        if (matches.Count == 0) return null;
        matches.Sort((a, b) => b.Score.CompareTo(a.Score));
        return matches[0];
    }
}
`;

function getWin32HelperLoader(): string {
  const hash = crypto.createHash("sha256").update(WIN32_CSHARP_SOURCE).digest("hex").slice(0, 12);
  const cacheDir = path.join(getBridgeDir(), "cache");
  const dllPath = path.join(cacheDir, `ChatGptWin32-${hash}.dll`).replace(/'/g, "''");
  return `
$__dll = '${dllPath}'
if (Test-Path $__dll) {
    Add-Type -Path $__dll
} else {
    $__dir = Split-Path -Parent $__dll
    New-Item -ItemType Directory -Force -Path $__dir | Out-Null
    $__cs = @'
${WIN32_CSHARP_SOURCE}
'@
    $__tmp = "$__dll.$PID.$(Get-Random).tmp.dll"
    try {
        Add-Type -TypeDefinition $__cs -OutputAssembly $__tmp
        Move-Item -Path $__tmp -Destination $__dll -Force -ErrorAction SilentlyContinue
        if (Test-Path $__dll) {
            Add-Type -Path $__dll
        } else {
            Add-Type -TypeDefinition $__cs
        }
    } catch {
        Remove-Item -Path $__tmp -Force -ErrorAction SilentlyContinue
        Add-Type -TypeDefinition $__cs
    }
}
`;
}

export async function launchOrFocusChatGptApp(options?: {
  focus?: boolean;
  launchIfMissing?: boolean;
  appAumid?: string;
}): Promise<WindowInfo> {
  const focus = options?.focus !== false;
  const launchIfMissing = options?.launchIfMissing !== false;
  const aumid = options?.appAumid || process.env.CHATGPT_APP_AUMID || DEFAULT_APP_AUMID;

  const rustRes = await runRustHelper<WindowInfo>("launch", {
    focus,
    launchIfMissing,
    appAumid: aumid,
  });
  if (rustRes) return rustRes;

  const script = `
${getWin32HelperLoader()}
$win = [ChatGptWin32]::FindChatGptWindow()
$launched = $false
if ($null -eq $win -and $${launchIfMissing ? "true" : "false"}) {
    Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\\${aumid}"
    $launched = $true
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 400
        $win = [ChatGptWin32]::FindChatGptWindow()
        if ($null -ne $win) { break }
    }
}
if ($null -eq $win) {
    @{
        found = $false
        launched = $launched
        hwnd = 0
        pid = 0
        processName = ""
        title = ""
        bounds = @{ left = 0; top = 0; width = 0; height = 0 }
    } | ConvertTo-Json -Compress
    exit 0
}
if ($${focus ? "true" : "false"}) {
    $h = [IntPtr]$win.Hwnd
    if ([ChatGptWin32]::IsIconic($h)) {
        [ChatGptWin32]::ShowWindow($h, 9) | Out-Null
    } else {
        [ChatGptWin32]::ShowWindow($h, 5) | Out-Null
    }
    [ChatGptWin32]::SetForegroundWindow($h) | Out-Null
    Start-Sleep -Milliseconds 200
    $win = [ChatGptWin32]::FindChatGptWindow()
}
@{
    found = $true
    launched = $launched
    hwnd = $win.Hwnd
    pid = $win.Pid
    processName = $win.ProcessName
    title = $win.Title
    minimized = $win.Minimized
    bounds = @{ left = $win.Left; top = $win.Top; width = $win.Width; height = $win.Height }
} | ConvertTo-Json -Compress
`;
  return runPowerShellJson<WindowInfo>(script, 25000);
}

function cleanupOldScreenshots(dir: string, maxKeep: number): number {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^chatgpt-.*\.(png|jpe?g)$/i.test(f))
      .map((f) => {
        const full = path.join(dir, f);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    let removed = 0;
    for (const old of files.slice(Math.max(1, maxKeep))) {
      try {
        fs.unlinkSync(old.full);
        removed++;
      } catch {
        // ignore
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

export async function captureChatGptScreenshot(options?: {
  focus?: boolean;
  launchIfMissing?: boolean;
  savePath?: string;
  format?: "jpeg" | "png";
  scale?: number;
  jpegQuality?: number;
  maxKeep?: number;
}): Promise<ScreenshotResult> {
  const screenshotsDir = path.join(getBridgeDir(), "screenshots");
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const format = options?.format ?? "jpeg";
  const ext = format === "png" ? "png" : "jpg";
  const scale = Math.max(0.25, Math.min(options?.scale ?? 0.75, 1.0));
  const jpegQuality = Math.max(30, Math.min(options?.jpegQuality ?? 78, 98));
  const maxKeep = Math.max(5, Math.min(options?.maxKeep ?? 30, 200));

  const targetPath =
    options?.savePath || path.join(screenshotsDir, `chatgpt-${Date.now()}.${ext}`);
  const focus = options?.focus !== false;
  const launchIfMissing = options?.launchIfMissing !== false;
  const aumid = process.env.CHATGPT_APP_AUMID || DEFAULT_APP_AUMID;

  const rustShot = await runRustHelper<{
    window: WindowInfo;
    filePath: string;
    mimeType: "image/jpeg" | "image/png";
    width: number;
    height: number;
    originalWidth: number;
    originalHeight: number;
    sizeBytes: number;
    captureMethod: string;
  }>("screenshot", {
    focus,
    launchIfMissing,
    savePath: targetPath,
    format,
    scale,
    jpegQuality,
    appAumid: aumid,
  });
  if (rustShot) {
    const base64Data = fs.readFileSync(rustShot.filePath).toString("base64");
    const cleanedOldCount = cleanupOldScreenshots(screenshotsDir, maxKeep);
    return {
      ...rustShot,
      base64Data,
      cleanedOldCount,
    };
  }

  const escapedPath = targetPath.replace(/'/g, "''");

  const script = `
Add-Type -AssemblyName System.Drawing
${getWin32HelperLoader()}
$win = [ChatGptWin32]::FindChatGptWindow()
$launched = $false
if ($null -eq $win -and $${launchIfMissing ? "true" : "false"}) {
    Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\\${aumid}"
    $launched = $true
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 400
        $win = [ChatGptWin32]::FindChatGptWindow()
        if ($null -ne $win) { break }
    }
}
if ($null -eq $win) {
    throw "ChatGPT / Codex Desktop App window not found."
}
$h = [IntPtr]$win.Hwnd
if ([ChatGptWin32]::IsIconic($h) -or $${focus ? "true" : "false"}) {
    if ([ChatGptWin32]::IsIconic($h)) {
        [ChatGptWin32]::ShowWindow($h, 9) | Out-Null
    } else {
        [ChatGptWin32]::ShowWindow($h, 5) | Out-Null
    }
    [ChatGptWin32]::SetForegroundWindow($h) | Out-Null
    Start-Sleep -Milliseconds 300
    $win = [ChatGptWin32]::FindChatGptWindow()
    $h = [IntPtr]$win.Hwnd
}

$w = [Math]::Max(1, $win.Width)
$ht = [Math]::Max(1, $win.Height)
$outW = [Math]::Max(1, [int][Math]::Round($w * ${scale}))
$outH = [Math]::Max(1, [int][Math]::Round($ht * ${scale}))
$bmp = New-Object System.Drawing.Bitmap($w, $ht, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$gfx = [System.Drawing.Graphics]::FromImage($bmp)
$captureMethod = "PrintWindow"
$finalBmp = $bmp
try {
    $hdc = $gfx.GetHdc()
    $ok = [ChatGptWin32]::PrintWindow($h, $hdc, 2)
    $gfx.ReleaseHdc($hdc)
    $isBlank = $true
    if ($ok) {
        $stepX = [Math]::Max(1, [int]($w / 10))
        $stepY = [Math]::Max(1, [int]($ht / 10))
        for ($x = $stepX; $x -lt $w - 2; $x += $stepX) {
            for ($y = $stepY; $y -lt $ht - 2; $y += $stepY) {
                $px = $bmp.GetPixel($x, $y)
                if ($px.R -ne 0 -or $px.G -ne 0 -or $px.B -ne 0) {
                    $isBlank = $false
                    break
                }
            }
            if (-not $isBlank) { break }
        }
    }
    if (-not $ok -or $isBlank) {
        $captureMethod = "CopyFromScreen"
        $gfx.CopyFromScreen($win.Left, $win.Top, 0, 0, (New-Object System.Drawing.Size($w, $ht)))
    }
    if ($outW -ne $w -or $outH -ne $ht) {
        $scaled = New-Object System.Drawing.Bitmap($outW, $outH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $sg = [System.Drawing.Graphics]::FromImage($scaled)
        $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $sg.DrawImage($bmp, 0, 0, $outW, $outH)
        $sg.Dispose()
        $finalBmp = $scaled
    }
    $outPath = '${escapedPath}'
    if ('${format}' -eq 'jpeg') {
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        $encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
        $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${jpegQuality})
        $finalBmp.Save($outPath, $codec, $encParams)
    } else {
        $finalBmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    }
} finally {
    if ($finalBmp -ne $bmp) { $finalBmp.Dispose() }
    $gfx.Dispose()
    $bmp.Dispose()
}

@{
    window = @{
        found = $true
        launched = $launched
        hwnd = $win.Hwnd
        pid = $win.Pid
        processName = $win.ProcessName
        title = $win.Title
        minimized = $win.Minimized
        bounds = @{ left = $win.Left; top = $win.Top; width = $win.Width; height = $win.Height }
    }
    filePath = '${escapedPath}'
    width = $outW
    height = $outH
    originalWidth = $w
    originalHeight = $ht
    captureMethod = $captureMethod
} | ConvertTo-Json -Depth 5 -Compress
`;

  const meta = await runPowerShellJson<
    Omit<ScreenshotResult, "base64Data" | "mimeType" | "sizeBytes" | "cleanedOldCount">
  >(script, 25000);
  const bytes = fs.readFileSync(meta.filePath);
  const cleanedOldCount = options?.savePath ? 0 : cleanupOldScreenshots(screenshotsDir, maxKeep);
  return {
    ...meta,
    base64Data: bytes.toString("base64"),
    mimeType: format === "png" ? "image/png" : "image/jpeg",
    sizeBytes: bytes.length,
    cleanedOldCount,
  };
}

export async function readChatGptUiTree(options?: {
  maxDepth?: number;
  maxNodes?: number;
  filterText?: string;
}): Promise<{
  window: WindowInfo;
  nodeCount: number;
  visibleText: string[];
  nodes: UiNodeInfo[];
}> {
  const maxDepth = Math.max(1, Math.min(options?.maxDepth ?? 12, 25));
  const maxNodes = Math.max(10, Math.min(options?.maxNodes ?? 250, 800));
  const filterText = (options?.filterText ?? "").replace(/'/g, "''");

  const script = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
${getWin32HelperLoader()}
$win = [ChatGptWin32]::FindChatGptWindow()
if ($null -eq $win) {
    throw "ChatGPT / Codex Desktop App window not found. Call chatgpt_app_launch first."
}
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$win.Hwnd)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

$queue = New-Object System.Collections.Queue
$queue.Enqueue(@{ el = $root; depth = 0 })

$nodes = New-Object System.Collections.ArrayList
$texts = New-Object System.Collections.ArrayList
$seenText = New-Object 'System.Collections.Generic.HashSet[string]'
$filter = '${filterText}'
$idx = 0

while ($queue.Count -gt 0 -and $nodes.Count -lt ${maxNodes}) {
    $item = $queue.Dequeue()
    $el = $item.el
    $depth = $item.depth
    try {
        $cur = $el.Current
        $ct = $cur.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        $name = if ($cur.Name) { $cur.Name.Trim() } else { "" }
        $aid = if ($cur.AutomationId) { $cur.AutomationId } else { "" }
        $val = ""
        try {
            $vp = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
                $val = [string]$vp.Current.Value
            }
        } catch {}

        $rect = $cur.BoundingRectangle
        $rx = if ([double]::IsInfinity($rect.X) -or [double]::IsNaN($rect.X)) { 0 } else { [int]$rect.X }
        $ry = if ([double]::IsInfinity($rect.Y) -or [double]::IsNaN($rect.Y)) { 0 } else { [int]$rect.Y }
        $rw = if ([double]::IsInfinity($rect.Width) -or [double]::IsNaN($rect.Width)) { 0 } else { [int]$rect.Width }
        $rh = if ([double]::IsInfinity($rect.Height) -or [double]::IsNaN($rect.Height)) { 0 } else { [int]$rect.Height }

        $interesting = ($name.Length -gt 0) -or ($val.Length -gt 0) -or ($aid.Length -gt 0) -or ($ct -in @("Edit","Button","TabItem","MenuItem","CheckBox","ComboBox","Document"))
        if ($interesting) {
            $matchesFilter = $true
            if ($filter.Length -gt 0) {
                $matchesFilter = ($name.IndexOf($filter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
                                 ($val.IndexOf($filter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
                                 ($aid.IndexOf($filter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
                                 ($ct.IndexOf($filter, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
            }
            if ($matchesFilter) {
                $idx++
                $null = $nodes.Add(@{
                    index = $idx
                    depth = $depth
                    controlType = $ct
                    name = if ($name.Length -gt 300) { $name.Substring(0, 300) } else { $name }
                    automationId = $aid
                    value = if ($val.Length -gt 300) { $val.Substring(0, 300) } else { $val }
                    isEnabled = [bool]$cur.IsEnabled
                    bounds = @{
                        x = ($rx - $win.Left)
                        y = ($ry - $win.Top)
                        width = $rw
                        height = $rh
                        screenX = $rx
                        screenY = $ry
                    }
                })
            }
            if ($name.Length -gt 0 -and $seenText.Add($name)) {
                $null = $texts.Add($name)
            }
            if ($val.Length -gt 0 -and $seenText.Add($val)) {
                $null = $texts.Add($val)
            }
        }

        if ($depth -lt ${maxDepth}) {
            $child = $walker.GetFirstChild($el)
            while ($null -ne $child) {
                $queue.Enqueue(@{ el = $child; depth = ($depth + 1) })
                $child = $walker.GetNextSibling($child)
            }
        }
    } catch {}
}

@{
    window = @{
        found = $true
        hwnd = $win.Hwnd
        pid = $win.Pid
        processName = $win.ProcessName
        title = $win.Title
        minimized = $win.Minimized
        bounds = @{ left = $win.Left; top = $win.Top; width = $win.Width; height = $win.Height }
    }
    nodeCount = $nodes.Count
    visibleText = $texts
    nodes = $nodes
} | ConvertTo-Json -Depth 6 -Compress
`;
  return runPowerShellJson(script, 25000);
}

export async function sendTextToChatGptApp(options: {
  text: string;
  pressEnter?: boolean;
  focusComposer?: boolean;
  clearBeforeSend?: boolean;
  waitAfterMs?: number;
}): Promise<{
  ok: boolean;
  window: WindowInfo;
  composerFocused: boolean;
  sentEnter: boolean;
}> {
  return withGuiInputLock(() => sendTextToChatGptAppInternal(options));
}

async function sendTextToChatGptAppInternal(options: {
  text: string;
  pressEnter?: boolean;
  focusComposer?: boolean;
  clearBeforeSend?: boolean;
  waitAfterMs?: number;
}): Promise<{
  ok: boolean;
  window: WindowInfo;
  composerFocused: boolean;
  sentEnter: boolean;
}> {
  const textB64 = Buffer.from(options.text, "utf8").toString("base64");
  const pressEnter = options.pressEnter !== false;
  const focusComposer = options.focusComposer !== false;
  const clearBeforeSend = options.clearBeforeSend === true;
  const waitAfterMs = Math.max(100, Math.min(options.waitAfterMs ?? 500, 10000));
  const aumid = process.env.CHATGPT_APP_AUMID || DEFAULT_APP_AUMID;

  const rustSend = await runRustHelper<{
    ok: boolean;
    window: WindowInfo;
    composerFocused: boolean;
    sentEnter: boolean;
  }>("send_text", {
    text: options.text,
    pressEnter,
    focusComposer,
    clearBeforeSend,
    waitAfterMs,
    appAumid: aumid,
  });
  if (rustSend) return rustSend;

  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
${getWin32HelperLoader()}

$win = [ChatGptWin32]::FindChatGptWindow()
if ($null -eq $win) {
    Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\\${aumid}"
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 400
        $win = [ChatGptWin32]::FindChatGptWindow()
        if ($null -ne $win) { break }
    }
}
if ($null -eq $win) {
    throw "ChatGPT / Codex Desktop App window not found."
}

$h = [IntPtr]$win.Hwnd
# Pure background delivery via PostMessageW — no ForceForeground stealing the user's cursor/focus!
$win = [ChatGptWin32]::FindChatGptWindow()
$h = [IntPtr]$win.Hwnd

$composerFocused = $false
if ($${focusComposer ? "true" : "false"}) {
    try {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
        # Only match real Edit controls (never the full-page Chromium Document node)
        $cond = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit
        )
        $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
        $best = $null
        $bestScore = -999999
        foreach ($e in $edits) {
            try {
                if (-not $e.Current.IsEnabled) { continue }
                $r = $e.Current.BoundingRectangle
                if ([double]::IsInfinity($r.Width) -or $r.Width -lt 120 -or $r.Height -lt 16 -or $r.Height -gt 350) { continue }
                $name = if ($e.Current.Name) { $e.Current.Name } else { "" }
                $score = [int]$r.Bottom
                if ($name -match "Do anything|Work with Codex|Message|Ask|Prompt|Follow|composer") { $score += 5000 }
                if ($score -gt $bestScore) {
                    $bestScore = $score
                    $best = $e
                }
            } catch {}
        }
        if ($null -ne $best) {
            $r = $best.Current.BoundingRectangle
            $cx = [int]($r.Left + ($r.Width / 2))
            $cy = [int]($r.Top + ($r.Height / 2))
            $composerX = $cx
            $composerY = $cy
            [ChatGptWin32]::PostClickScreen($h, $cx, $cy, $false, $false)
            Start-Sleep -Milliseconds 140
            $composerFocused = $true
        }
    } catch {}
    # Fallback for Electron Codex Desktop App (whose Chromium UIA tree hides inner Edit nodes):
    # send a background PostMessage click directly to Chrome_RenderWidgetHostHWND inside "Do anything".
    if (-not $composerFocused) {
        $fx = [int]($win.Left + [Math]::Round($win.Width * 0.56))
        $fy = [int]($win.Top + $win.Height - 86)
        $composerX = $fx
        $composerY = $fy
        [ChatGptWin32]::PostClickScreen($h, $fx, $fy, $false, $false)
        Start-Sleep -Milliseconds 160
        $composerFocused = $true
    }
}

if ($${clearBeforeSend ? "true" : "false"}) {
    if (-not $composerX) {
        $composerX = [int]($win.Left + [Math]::Round($win.Width * 0.56))
        $composerY = [int]($win.Top + $win.Height - 86)
    }
    [ChatGptWin32]::PostClearComposerAt($h, $composerX, $composerY)
    Start-Sleep -Milliseconds 120
}

$text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${textB64}'))
# Deliver Unicode text directly via WM_CHAR to Chrome_RenderWidgetHostHWND
# (works reliably even when RDP is disconnected or Codex is behind other windows, without touching clipboard/mouse).
[ChatGptWin32]::PostUnicodeText($h, $text)
Start-Sleep -Milliseconds 200

if ($${pressEnter ? "true" : "false"}) {
    [ChatGptWin32]::PostVirtualKey($h, 0x0D)
}

Start-Sleep -Milliseconds ${waitAfterMs}

@{
    ok = $true
    composerFocused = $composerFocused
    sentEnter = $${pressEnter ? "true" : "false"}
    window = @{
        found = $true
        hwnd = $win.Hwnd
        pid = $win.Pid
        processName = $win.ProcessName
        title = $win.Title
        bounds = @{ left = $win.Left; top = $win.Top; width = $win.Width; height = $win.Height }
    }
} | ConvertTo-Json -Depth 5 -Compress
`;
  return runPowerShellJson(script, 25000);
}

export async function interactWithChatGptApp(options: {
  action: "click" | "double_click" | "right_click" | "scroll" | "hotkey" | "paste_text";
  x?: number;
  y?: number;
  elementName?: string;
  keys?: string;
  text?: string;
  scrollDelta?: number;
}): Promise<{
  ok: boolean;
  action: string;
  detail: string;
  window: WindowInfo;
}> {
  const elementName = (options.elementName ?? "").replace(/'/g, "''");
  const keys = (options.keys ?? "").replace(/'/g, "''");
  const textB64 = Buffer.from(options.text ?? "", "utf8").toString("base64");
  const x = typeof options.x === "number" ? Math.round(options.x) : -1;
  const y = typeof options.y === "number" ? Math.round(options.y) : -1;
  const scrollDelta = typeof options.scrollDelta === "number" ? Math.round(options.scrollDelta) : -360;

  // Fast-path native Rust helper for all coordinate/key/scroll/paste actions + "New chat" sidebar click
  const normalizedEl = (options.elementName ?? "").trim().toLowerCase();
  if (!normalizedEl || (normalizedEl === "new chat" && options.action === "click")) {
    const rustInteract = await runRustHelper<{
      ok: boolean;
      action: string;
      detail: string;
      window: WindowInfo;
    }>("interact", {
      action: options.action,
      x: normalizedEl === "new chat" ? 80 : x,
      y: normalizedEl === "new chat" ? 108 : y,
      keys: options.keys,
      text: options.text,
      scrollDelta,
    });
    if (rustInteract) return rustInteract;
  }

  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
${getWin32HelperLoader()}

$win = [ChatGptWin32]::FindChatGptWindow()
if ($null -eq $win) {
    throw "ChatGPT / Codex Desktop App window not found. Call chatgpt_app_launch first."
}
$h = [IntPtr]$win.Hwnd
$action = '${options.action}'
$targetName = '${elementName}'
$relX = ${x}
$relY = ${y}
$detail = ""

# Only bring window to foreground when sending hardware modifier hotkeys (e.g. ^n, ^v);
# clicks, scrolls, Enter/Backspace/Esc/Tab, and paste_text run 100% in background via PostMessageW.
if ($action -eq "hotkey" -and ('${keys}'.Trim() -notmatch '^\{?(ENTER|BACKSPACE|ESC|TAB)\}?$')) {
    if ([ChatGptWin32]::GetForegroundWindow() -ne [IntPtr]::Zero) {
        [ChatGptWin32]::ForceForeground($h)
        Start-Sleep -Milliseconds 160
        $win = [ChatGptWin32]::FindChatGptWindow()
        $h = [IntPtr]$win.Hwnd
    }
}

$screenX = if ($relX -ge 0) { $win.Left + $relX } else { $win.Left + [int]($win.Width / 2) }
$screenY = if ($relY -ge 0) { $win.Top + $relY } else { $win.Top + [int]($win.Height / 2) }

if ($targetName.Length -gt 0 -and ($action -in @("click","double_click","right_click"))) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $matched = $null
    foreach ($el in $all) {
        try {
            $ct = $el.Current.ControlType
            if ($ct -eq [System.Windows.Automation.ControlType]::Document -or $ct -eq [System.Windows.Automation.ControlType]::Window) { continue }
            $n = if ($el.Current.Name) { $el.Current.Name } else { "" }
            $a = if ($el.Current.AutomationId) { $el.Current.AutomationId } else { "" }
            if ($n.Equals($targetName, [System.StringComparison]::OrdinalIgnoreCase) -or
                $a.Equals($targetName, [System.StringComparison]::OrdinalIgnoreCase) -or
                $n.IndexOf($targetName, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                $r = $el.Current.BoundingRectangle
                if (-not [double]::IsInfinity($r.Width) -and $r.Width -gt 0 -and $r.Height -gt 0 -and $r.Height -lt ($win.Height * 0.85)) {
                    $matched = $el
                    if ($n.Equals($targetName, [System.StringComparison]::OrdinalIgnoreCase)) { break }
                }
            }
        } catch {}
    }
    if ($null -eq $matched) {
        throw "UI element matching '$targetName' not found in ChatGPT window."
    }
    $r = $matched.Current.BoundingRectangle
    $screenX = [int]($r.Left + ($r.Width / 2))
    $screenY = [int]($r.Top + ($r.Height / 2))
    $detail = "matched UI element '$($matched.Current.Name)' at ($screenX, $screenY)"
}

if ($action -eq "click") {
    [ChatGptWin32]::PostClickScreen($h, $screenX, $screenY, $false, $false)
    if (-not $detail) { $detail = "clicked ($screenX, $screenY) via PostMessage" }
} elseif ($action -eq "double_click") {
    [ChatGptWin32]::PostClickScreen($h, $screenX, $screenY, $false, $true)
    if (-not $detail) { $detail = "double-clicked ($screenX, $screenY) via PostMessage" }
} elseif ($action -eq "right_click") {
    [ChatGptWin32]::PostClickScreen($h, $screenX, $screenY, $true, $false)
    if (-not $detail) { $detail = "right-clicked ($screenX, $screenY) via PostMessage" }
} elseif ($action -eq "scroll") {
    [ChatGptWin32]::PostScrollScreen($h, $screenX, $screenY, ${scrollDelta})
    $detail = "scrolled delta=${scrollDelta} at ($screenX, $screenY) via PostMessage"
} elseif ($action -eq "hotkey") {
    $kSpec = '${keys}'.Trim()
    if ($kSpec -match '^\{?ENTER\}?$') {
        [ChatGptWin32]::PostVirtualKey($h, 0x0D)
    } elseif ($kSpec -match '^\{?BACKSPACE\}?$') {
        [ChatGptWin32]::PostVirtualKey($h, 0x08)
    } elseif ($kSpec -match '^\{?ESC\}?$') {
        [ChatGptWin32]::PostVirtualKey($h, 0x1B)
    } elseif ($kSpec -match '^\{?TAB\}?$') {
        [ChatGptWin32]::PostVirtualKey($h, 0x09)
    } else {
        [ChatGptWin32]::SendSimpleHotkey($kSpec)
    }
    $detail = "sent keys '${keys}'"
} elseif ($action -eq "paste_text") {
    $t = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${textB64}'))
    [ChatGptWin32]::PostUnicodeText($h, $t)
    $detail = "typed text ($($t.Length) chars) via PostMessageW"
}

Start-Sleep -Milliseconds 150

@{
    ok = $true
    action = $action
    detail = $detail
    window = @{
        found = $true
        hwnd = $win.Hwnd
        pid = $win.Pid
        processName = $win.ProcessName
        title = $win.Title
        bounds = @{ left = $win.Left; top = $win.Top; width = $win.Width; height = $win.Height }
    }
} | ConvertTo-Json -Depth 5 -Compress
`;
  return runPowerShellJson(script, 25000);
}
