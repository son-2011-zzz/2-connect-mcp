use image::codecs::jpeg::JpegEncoder;
use image::{imageops::FilterType, ImageBuffer, Rgb, Rgba};
use serde::{Deserialize, Serialize};
use std::env;
use std::fs::File;
use std::io::{self, BufRead, BufWriter, Read, Write};
use std::mem::size_of;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, MapVirtualKeyW, KEYEVENTF_KEYUP,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumChildWindows, EnumWindows, GetClassNameW,
    GetForegroundWindow, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, PostMessageW,
    SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW, WM_ACTIVATE, WM_CHAR, WM_KEYDOWN,
    WM_KEYUP, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_MOUSEWHEEL,
    WM_RBUTTONDBLCLK, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SETFOCUS,
};

#[link(name = "user32")]
extern "system" {
    fn ScreenToClient(hwnd: HWND, lppoint: *mut POINT) -> BOOL;
    fn AttachThreadInput(idattach: u32, idattachto: u32, fattach: BOOL) -> BOOL;
    fn PrintWindow(hwnd: HWND, hdcblt: windows_sys::Win32::Graphics::Gdi::HDC, nflags: u32) -> BOOL;
    fn SetProcessDpiAwarenessContext(value: isize) -> BOOL;
    fn GetDpiForWindow(hwnd: HWND) -> u32;
    fn SendMessageTimeoutW(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        fuflags: u32,
        utimeout: u32,
        lpdwresult: *mut usize,
    ) -> LPARAM;
}

const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
const SW_SHOWNOACTIVATE: i32 = 4;
const SMTO_ABORTIFHUNG: u32 = 0x0002;
const WM_NULL_MSG: u32 = 0x0000;

fn enable_dpi_awareness() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

fn window_dpi_scale(hwnd: HWND) -> f64 {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi >= 96 && dpi <= 480 {
        (dpi as f64) / 96.0
    } else {
        1.0
    }
}

fn sync_window_queue(hwnd: HWND) {
    let mut res: usize = 0;
    unsafe {
        SendMessageTimeoutW(hwnd, WM_NULL_MSG, 0, 0, SMTO_ABORTIFHUNG, 400, &mut res);
    }
}

fn compute_composer_coords(cand: &Candidate) -> (i32, i32) {
    // DPI-aware responsive coordinates: Codex Desktop sidebar is 260 DIPs when width >= 760 DIPs
    let scale = window_dpi_scale(cand.hwnd);
    let logical_w = (cand.width as f64) / scale;
    let sidebar_px = if logical_w >= 760.0 {
        (260.0 * scale).round() as i32
    } else {
        0
    };
    let pane_w = (cand.width - sidebar_px).max((200.0 * scale).round() as i32);
    let cx = cand.left + sidebar_px + pane_w / 2;
    let cy = cand.top + cand.height - (86.0 * scale).round() as i32;
    (cx, cy)
}

fn compute_new_chat_coords(cand: &Candidate) -> (i32, i32) {
    let scale = window_dpi_scale(cand.hwnd);
    (
        cand.left + (80.0 * scale).round() as i32,
        cand.top + (108.0 * scale).round() as i32,
    )
}

const DEFAULT_APP_AUMID: &str = "OpenAI.Codex_2p2nqsd0c76g0!App";
const PW_RENDERFULLCONTENT: u32 = 2;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Bounds {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowInfo {
    found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    launched: Option<bool>,
    hwnd: isize,
    pid: u32,
    process_name: String,
    title: String,
    bounds: Bounds,
    minimized: bool,
}

struct Candidate {
    hwnd: HWND,
    pid: u32,
    process_name: String,
    title: String,
    left: i32,
    top: i32,
    width: i32,
    height: i32,
    minimized: bool,
    score: i32,
}

impl Candidate {
    fn to_window_info(&self, launched: Option<bool>) -> WindowInfo {
        WindowInfo {
            found: true,
            launched,
            hwnd: self.hwnd as isize,
            pid: self.pid,
            process_name: self.process_name.clone(),
            title: self.title.clone(),
            bounds: Bounds {
                left: self.left,
                top: self.top,
                width: self.width,
                height: self.height,
            },
            minimized: self.minimized,
        }
    }
}

fn empty_window_info(launched: Option<bool>) -> WindowInfo {
    WindowInfo {
        found: false,
        launched,
        hwnd: 0,
        pid: 0,
        process_name: String::new(),
        title: String::new(),
        bounds: Bounds {
            left: 0,
            top: 0,
            width: 0,
            height: 0,
        },
        minimized: false,
    }
}

fn query_process_image(pid: u32) -> (String, String) {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return (String::new(), String::new());
        }
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(h);
        if ok == 0 || size == 0 {
            return (String::new(), String::new());
        }
        let full = String::from_utf16_lossy(&buf[..size as usize]);
        let proc_name = Path::new(&full)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        (proc_name, full)
    }
}

unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return 1;
    }
    let mut title_buf = vec![0u16; (len + 1) as usize];
    let copied = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
    if copied <= 0 {
        return 1;
    }
    let title = String::from_utf16_lossy(&title_buf[..copied as usize]);

    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if pid == 0 {
        return 1;
    }
    let (proc_name, proc_path) = query_process_image(pid);
    if proc_name.is_empty() {
        return 1;
    }

    let path_low = proc_path.to_lowercase();
    let proc_low = proc_name.to_lowercase();
    let title_low = title.to_lowercase();

    let is_openai_pkg = path_low.contains("openai.codex")
        || path_low.contains("openai.chatgpt")
        || proc_low == "chatgpt"
        || proc_low == "codex";

    if !is_openai_pkg {
        if matches!(
            proc_low.as_str(),
            "chrome" | "msedge" | "firefox" | "code" | "antigravity" | "windowsterminal" | "powershell" | "cmd"
        ) {
            return 1;
        }
    }

    let mut score = 0;
    if is_openai_pkg {
        score += 100;
    }
    if title_low == "chatgpt" || title_low == "codex" {
        score += 60;
    } else if title_low.contains("chatgpt") || title_low.contains("codex") {
        score += 20;
    }
    if score <= 0 {
        return 1;
    }

    let minimized = IsIconic(hwnd) != 0;
    let mut rect: RECT = std::mem::zeroed();
    if GetWindowRect(hwnd, &mut rect) == 0 {
        return 1;
    }
    let w = rect.right - rect.left;
    let h = rect.bottom - rect.top;
    // Allow minimized OpenAI Codex windows (Windows reports iconic bounds as ~160x28 at -32000,-32000)
    if !minimized && (w < 150 || h < 150) {
        return 1;
    }
    if minimized && !is_openai_pkg {
        return 1;
    }

    let list = &mut *(lparam as *mut Vec<Candidate>);
    list.push(Candidate {
        hwnd,
        pid,
        process_name: proc_name,
        title,
        left: rect.left,
        top: rect.top,
        width: w,
        height: h,
        minimized,
        score: score + if w * h > 200_000 { 10 } else { 0 },
    });
    1
}

fn find_chatgpt_window() -> Option<Candidate> {
    let mut matches: Vec<Candidate> = Vec::new();
    unsafe {
        EnumWindows(Some(enum_windows_cb), (&mut matches as *mut Vec<Candidate>) as LPARAM);
    }
    matches.sort_by(|a, b| b.score.cmp(&a.score));
    matches.into_iter().next()
}

fn ensure_restored(mut cand: Candidate) -> Candidate {
    if cand.minimized {
        unsafe {
            // Restore without stealing foreground when possible; fallback to SW_RESTORE if still iconic
            ShowWindow(cand.hwnd, SW_SHOWNOACTIVATE);
            thread::sleep(Duration::from_millis(120));
            if IsIconic(cand.hwnd) != 0 {
                ShowWindow(cand.hwnd, SW_RESTORE);
                thread::sleep(Duration::from_millis(180));
            }
        }
        if let Some(refreshed) = find_chatgpt_window() {
            cand = refreshed;
        }
    }
    cand
}

fn ensure_chatgpt_window(launch_if_missing: bool, aumid: &str) -> (Option<Candidate>, bool) {
    if let Some(c) = find_chatgpt_window() {
        return (Some(c), false);
    }
    if !launch_if_missing {
        return (None, false);
    }
    let _ = Command::new("explorer.exe")
        .arg(format!("shell:AppsFolder\\{}", aumid))
        .spawn();
    for _ in 0..30 {
        thread::sleep(Duration::from_millis(400));
        if let Some(c) = find_chatgpt_window() {
            return (Some(c), true);
        }
    }
    (None, true)
}

unsafe extern "system" fn find_render_child_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let mut cls = [0u16; 128];
    let n = GetClassNameW(hwnd, cls.as_mut_ptr(), cls.len() as i32);
    if n > 0 {
        let name = String::from_utf16_lossy(&cls[..n as usize]);
        if name.eq_ignore_ascii_case("Chrome_RenderWidgetHostHWND") {
            *(lparam as *mut HWND) = hwnd;
            return 0;
        }
    }
    1
}

fn find_input_target(top_hwnd: HWND) -> HWND {
    let mut found: HWND = std::ptr::null_mut();
    unsafe {
        EnumChildWindows(
            top_hwnd,
            Some(find_render_child_cb),
            (&mut found as *mut HWND) as LPARAM,
        );
    }
    if !found.is_null() {
        found
    } else {
        top_hwnd
    }
}

fn force_foreground(hwnd: HWND) {
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else {
            ShowWindow(hwnd, SW_SHOW);
        }
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return;
        }
        let cur_tid = GetCurrentThreadId();
        let mut fg_pid = 0u32;
        let fg_tid = GetWindowThreadProcessId(fg, &mut fg_pid);
        let mut target_pid = 0u32;
        let target_tid = GetWindowThreadProcessId(hwnd, &mut target_pid);
        let attached_fg = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        let attached_target =
            target_tid != 0 && target_tid != cur_tid && AttachThreadInput(cur_tid, target_tid, 1) != 0;
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        if attached_target {
            AttachThreadInput(cur_tid, target_tid, 0);
        }
        if attached_fg {
            AttachThreadInput(cur_tid, fg_tid, 0);
        }
    }
}

fn activate_background(top_hwnd: HWND, target_hwnd: HWND) {
    unsafe {
        PostMessageW(top_hwnd, WM_ACTIVATE, 1 as WPARAM, 0);
        PostMessageW(target_hwnd, WM_SETFOCUS, 0, 0);
    }
    sync_window_queue(target_hwnd);
    thread::sleep(Duration::from_millis(25));
}

fn make_lparam(x: i32, y: i32) -> LPARAM {
    (((y & 0xFFFF) << 16) | (x & 0xFFFF)) as isize
}

fn post_click_screen(top_hwnd: HWND, screen_x: i32, screen_y: i32, right_btn: bool, dbl_click: bool) {
    let target = find_input_target(top_hwnd);
    activate_background(top_hwnd, target);
    let mut pt = POINT {
        x: screen_x,
        y: screen_y,
    };
    unsafe {
        ScreenToClient(target, &mut pt);
        let lp = make_lparam(pt.x, pt.y);
        let down = if right_btn { WM_RBUTTONDOWN } else { WM_LBUTTONDOWN };
        let up = if right_btn { WM_RBUTTONUP } else { WM_LBUTTONUP };
        let dbl = if right_btn { WM_RBUTTONDBLCLK } else { WM_LBUTTONDBLCLK };
        let mk: WPARAM = if right_btn { 2 } else { 1 };

        PostMessageW(target, WM_MOUSEMOVE, 0, lp);
        thread::sleep(Duration::from_millis(15));
        PostMessageW(target, down, mk, lp);
        thread::sleep(Duration::from_millis(30));
        PostMessageW(target, up, 0, lp);
        if dbl_click {
            thread::sleep(Duration::from_millis(45));
            PostMessageW(target, dbl, mk, lp);
            thread::sleep(Duration::from_millis(30));
            PostMessageW(target, up, 0, lp);
        }
    }
    sync_window_queue(target);
}

fn post_scroll_screen(top_hwnd: HWND, screen_x: i32, screen_y: i32, delta: i32) {
    let target = find_input_target(top_hwnd);
    activate_background(top_hwnd, target);
    unsafe {
        let lp = make_lparam(screen_x, screen_y);
        let wp = ((delta & 0xFFFF) << 16) as WPARAM;
        PostMessageW(target, WM_MOUSEWHEEL, wp, lp);
    }
}

fn post_virtual_key(top_hwnd: HWND, vk: u8) {
    let target = find_input_target(top_hwnd);
    activate_background(top_hwnd, target);
    unsafe {
        let scan = MapVirtualKeyW(vk as u32, 0);
        let lp_down = (1u32 | (scan << 16)) as i32 as LPARAM;
        let lp_up = (1u32 | (scan << 16) | (1u32 << 30) | (1u32 << 31)) as i32 as LPARAM;
        PostMessageW(target, WM_KEYDOWN, vk as WPARAM, lp_down);
        thread::sleep(Duration::from_millis(30));
        PostMessageW(target, WM_KEYUP, vk as WPARAM, lp_up);
    }
}

fn post_clear_composer_at(top_hwnd: HWND, screen_x: i32, screen_y: i32) {
    let target = find_input_target(top_hwnd);
    activate_background(top_hwnd, target);
    let scale = window_dpi_scale(top_hwnd);
    let y_offsets = [0, -((22.0 * scale).round() as i32), 0, -((12.0 * scale).round() as i32)];
    unsafe {
        // 4 rapid passes across vertical offsets so multi-paragraph unsent drafts are wiped cleanly
        for dy in y_offsets {
            let mut pt = POINT {
                x: screen_x,
                y: screen_y + dy,
            };
            ScreenToClient(target, &mut pt);
            let lp = make_lparam(pt.x, pt.y);
            PostMessageW(target, WM_MOUSEMOVE, 0, lp);
            PostMessageW(target, WM_LBUTTONDOWN, 1, lp);
            thread::sleep(Duration::from_millis(18));
            PostMessageW(target, WM_LBUTTONUP, 0, lp);
            thread::sleep(Duration::from_millis(26));
            PostMessageW(target, WM_LBUTTONDBLCLK, 1, lp);
            thread::sleep(Duration::from_millis(18));
            PostMessageW(target, WM_LBUTTONUP, 0, lp);
            thread::sleep(Duration::from_millis(26));
            PostMessageW(target, WM_LBUTTONDOWN, 1, lp);
            thread::sleep(Duration::from_millis(18));
            PostMessageW(target, WM_LBUTTONUP, 0, lp);
            thread::sleep(Duration::from_millis(38));
            post_virtual_key(top_hwnd, 0x08); // VK_BACK
            sync_window_queue(target);
            thread::sleep(Duration::from_millis(35));
        }
        // Re-click base composer coordinate so caret is cleanly placed before typing
        let mut pt = POINT {
            x: screen_x,
            y: screen_y,
        };
        ScreenToClient(target, &mut pt);
        let lp = make_lparam(pt.x, pt.y);
        PostMessageW(target, WM_LBUTTONDOWN, 1, lp);
        thread::sleep(Duration::from_millis(18));
        PostMessageW(target, WM_LBUTTONUP, 0, lp);
    }
    sync_window_queue(target);
    thread::sleep(Duration::from_millis(80));
}

fn post_unicode_text(top_hwnd: HWND, text: &str) {
    let target = find_input_target(top_hwnd);
    activate_background(top_hwnd, target);
    if text.is_empty() {
        return;
    }
    // Preserve paragraph/line breaks readably instead of mashing into run-on words:
    // paragraph break (\n\n) -> " | ", single newline (\n) -> " "
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut formatted = String::with_capacity(normalized.len() + 16);
    let mut prev_nl = false;
    for ch in normalized.chars() {
        if ch == '\n' {
            if prev_nl {
                if formatted.ends_with(' ') {
                    formatted.pop();
                }
                if !formatted.ends_with(" | ") {
                    formatted.push_str(" | ");
                }
            } else {
                formatted.push(' ');
            }
            prev_nl = true;
        } else {
            prev_nl = false;
            formatted.push(ch);
        }
    }

    let mut count = 0usize;
    for unit in formatted.encode_utf16() {
        unsafe {
            PostMessageW(target, WM_CHAR, unit as WPARAM, 1);
        }
        count += 1;
        if count % 48 == 0 {
            thread::sleep(Duration::from_millis(6));
        }
    }
}

fn send_hw_combo(mod_vk: u8, key_vk: u8) {
    unsafe {
        let mod_scan = MapVirtualKeyW(mod_vk as u32, 0) as u8;
        let key_scan = MapVirtualKeyW(key_vk as u32, 0) as u8;
        keybd_event(mod_vk, mod_scan, 0, 0);
        thread::sleep(Duration::from_millis(30));
        keybd_event(key_vk, key_scan, 0, 0);
        thread::sleep(Duration::from_millis(30));
        keybd_event(key_vk, key_scan, KEYEVENTF_KEYUP, 0);
        thread::sleep(Duration::from_millis(30));
        keybd_event(mod_vk, mod_scan, KEYEVENTF_KEYUP, 0);
    }
}

fn send_hw_ctrl_shift(key_vk: u8) {
    unsafe {
        let c_scan = MapVirtualKeyW(0x11, 0) as u8;
        let s_scan = MapVirtualKeyW(0x10, 0) as u8;
        let k_scan = MapVirtualKeyW(key_vk as u32, 0) as u8;
        keybd_event(0x11, c_scan, 0, 0);
        keybd_event(0x10, s_scan, 0, 0);
        thread::sleep(Duration::from_millis(30));
        keybd_event(key_vk, k_scan, 0, 0);
        thread::sleep(Duration::from_millis(30));
        keybd_event(key_vk, k_scan, KEYEVENTF_KEYUP, 0);
        thread::sleep(Duration::from_millis(30));
        keybd_event(0x10, s_scan, KEYEVENTF_KEYUP, 0);
        keybd_event(0x11, c_scan, KEYEVENTF_KEYUP, 0);
    }
}

fn capture_window_bgra(hwnd: HWND, left: i32, top: i32, width: i32, height: i32) -> Result<(Vec<u8>, &'static str), String> {
    unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return Err("GetDC failed".into());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        let bmp = CreateCompatibleBitmap(screen_dc, width, height);
        if mem_dc.is_null() || bmp.is_null() {
            if !bmp.is_null() {
                DeleteObject(bmp);
            }
            if !mem_dc.is_null() {
                DeleteDC(mem_dc);
            }
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return Err("CreateCompatibleDC/Bitmap failed".into());
        }

        let old = SelectObject(mem_dc, bmp);
        let mut method = "PrintWindow";
        let ok = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT);
        if ok == 0 {
            method = "BitBlt";
            BitBlt(mem_dc, 0, 0, width, height, screen_dc, left, top, SRCCOPY);
        }

        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = width;
        bmi.bmiHeader.biHeight = -height; // top-down DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
        let lines = GetDIBits(
            mem_dc,
            bmp,
            0,
            height as u32,
            pixels.as_mut_ptr() as *mut _,
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(mem_dc, old);
        DeleteObject(bmp);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);

        if lines == 0 {
            return Err("GetDIBits returned 0 lines".into());
        }
        Ok((pixels, method))
    }
}

// === Request / Response DTOs ===

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LaunchReq {
    #[serde(default = "default_true")]
    focus: bool,
    #[serde(default = "default_true")]
    launch_if_missing: bool,
    app_aumid: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScreenshotReq {
    #[serde(default)]
    focus: bool,
    #[serde(default = "default_true")]
    launch_if_missing: bool,
    save_path: String,
    #[serde(default = "default_jpeg")]
    format: String,
    #[serde(default = "default_scale")]
    scale: f64,
    #[serde(default = "default_quality")]
    jpeg_quality: u8,
    app_aumid: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendTextReq {
    text: String,
    #[serde(default = "default_true")]
    press_enter: bool,
    #[serde(default = "default_true")]
    focus_composer: bool,
    #[serde(default)]
    clear_before_send: bool,
    #[serde(default = "default_wait_ms")]
    wait_after_ms: u64,
    app_aumid: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DispatchReq {
    text: String,
    #[serde(default)]
    new_chat: bool,
    #[serde(default)]
    clear_before_send: bool,
    #[serde(default = "default_true")]
    press_enter: bool,
    #[serde(default = "default_wait_ms")]
    wait_after_ms: u64,
    app_aumid: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InteractReq {
    action: String,
    x: Option<i32>,
    y: Option<i32>,
    keys: Option<String>,
    text: Option<String>,
    scroll_delta: Option<i32>,
}

fn default_true() -> bool {
    true
}
fn default_jpeg() -> String {
    "jpeg".to_string()
}
fn default_scale() -> f64 {
    0.75
}
fn default_quality() -> u8 {
    78
}
fn default_wait_ms() -> u64 {
    450
}

fn handle_launch(req: LaunchReq) -> Result<serde_json::Value, String> {
    let aumid = req.app_aumid.as_deref().unwrap_or(DEFAULT_APP_AUMID);
    let (cand_opt, launched) = ensure_chatgpt_window(req.launch_if_missing, aumid);
    let Some(mut cand) = cand_opt else {
        return Ok(serde_json::to_value(empty_window_info(Some(launched))).unwrap());
    };
    if req.focus {
        force_foreground(cand.hwnd);
        thread::sleep(Duration::from_millis(120));
        if let Some(refreshed) = find_chatgpt_window() {
            cand = refreshed;
        }
    }
    Ok(serde_json::to_value(cand.to_window_info(Some(launched))).unwrap())
}

fn handle_screenshot(req: ScreenshotReq) -> Result<serde_json::Value, String> {
    let t0 = Instant::now();
    let aumid = req.app_aumid.as_deref().unwrap_or(DEFAULT_APP_AUMID);
    let (cand_opt, launched) = ensure_chatgpt_window(req.launch_if_missing, aumid);
    let mut cand = ensure_restored(
        cand_opt.ok_or_else(|| "ChatGPT / Codex Desktop App window not found.".to_string())?,
    );
    if req.focus {
        force_foreground(cand.hwnd);
        thread::sleep(Duration::from_millis(150));
        if let Some(refreshed) = find_chatgpt_window() {
            cand = refreshed;
        }
    }
    if cand.width <= 0 || cand.height <= 0 {
        return Err("ChatGPT window has invalid dimensions.".into());
    }

    let (bgra, method) = capture_window_bgra(cand.hwnd, cand.left, cand.top, cand.width, cand.height)?;
    let orig_w = cand.width as u32;
    let orig_h = cand.height as u32;
    let scale = req.scale.clamp(0.25, 1.0);
    let out_w = ((orig_w as f64) * scale).round().max(1.0) as u32;
    let out_h = ((orig_h as f64) * scale).round().max(1.0) as u32;

    if let Some(parent) = Path::new(&req.save_path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let is_png = req.format.eq_ignore_ascii_case("png");
    let mime_type = if is_png { "image/png" } else { "image/jpeg" };

    if is_png {
        let mut rgba = Vec::with_capacity(bgra.len());
        for px in bgra.chunks_exact(4) {
            rgba.push(px[2]);
            rgba.push(px[1]);
            rgba.push(px[0]);
            rgba.push(255);
        }
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_raw(orig_w, orig_h, rgba).ok_or("RGBA buffer error")?;
        let final_img = if out_w != orig_w || out_h != orig_h {
            image::imageops::resize(&img, out_w, out_h, FilterType::Triangle)
        } else {
            img
        };
        final_img.save(&req.save_path).map_err(|e| format!("PNG save error: {e}"))?;
    } else {
        let mut rgb = Vec::with_capacity((orig_w as usize) * (orig_h as usize) * 3);
        for px in bgra.chunks_exact(4) {
            rgb.push(px[2]);
            rgb.push(px[1]);
            rgb.push(px[0]);
        }
        let img: ImageBuffer<Rgb<u8>, Vec<u8>> =
            ImageBuffer::from_raw(orig_w, orig_h, rgb).ok_or("RGB buffer error")?;
        let final_img = if out_w != orig_w || out_h != orig_h {
            image::imageops::resize(&img, out_w, out_h, FilterType::Triangle)
        } else {
            img
        };
        let file = File::create(&req.save_path).map_err(|e| format!("JPEG create error: {e}"))?;
        let mut writer = BufWriter::new(file);
        let quality = req.jpeg_quality.clamp(30, 98);
        let mut enc = JpegEncoder::new_with_quality(&mut writer, quality);
        enc.encode_image(&final_img).map_err(|e| format!("JPEG encode error: {e}"))?;
    }

    let size_bytes = std::fs::metadata(&req.save_path).map(|m| m.len()).unwrap_or(0);
    Ok(serde_json::json!({
        "window": cand.to_window_info(Some(launched)),
        "filePath": req.save_path,
        "mimeType": mime_type,
        "width": out_w,
        "height": out_h,
        "originalWidth": orig_w,
        "originalHeight": orig_h,
        "sizeBytes": size_bytes,
        "captureMethod": method,
        "elapsedMs": t0.elapsed().as_millis() as u64,
        "engine": "rust-native"
    }))
}

fn handle_send_text(req: SendTextReq) -> Result<serde_json::Value, String> {
    let t0 = Instant::now();
    let aumid = req.app_aumid.as_deref().unwrap_or(DEFAULT_APP_AUMID);
    let (cand_opt, _launched) = ensure_chatgpt_window(true, aumid);
    let cand = ensure_restored(
        cand_opt.ok_or_else(|| "ChatGPT / Codex Desktop App window not found.".to_string())?,
    );

    let (composer_x, composer_y) = compute_composer_coords(&cand);
    let target = find_input_target(cand.hwnd);

    let mut composer_focused = false;
    if req.focus_composer {
        post_click_screen(cand.hwnd, composer_x, composer_y, false, false);
        thread::sleep(Duration::from_millis(120));
        composer_focused = true;
    }
    if req.clear_before_send {
        post_clear_composer_at(cand.hwnd, composer_x, composer_y);
    }

    if !req.text.is_empty() {
        post_unicode_text(cand.hwnd, &req.text);
        sync_window_queue(target);
        thread::sleep(Duration::from_millis(140));
    }

    if req.press_enter {
        post_virtual_key(cand.hwnd, 0x0D);
        sync_window_queue(target);
    }

    let wait_ms = req.wait_after_ms.clamp(50, 10_000);
    thread::sleep(Duration::from_millis(wait_ms));

    Ok(serde_json::json!({
        "ok": true,
        "composerFocused": composer_focused,
        "sentEnter": req.press_enter,
        "window": cand.to_window_info(None),
        "elapsedMs": t0.elapsed().as_millis() as u64,
        "engine": "rust-native"
    }))
}

fn handle_dispatch(req: DispatchReq) -> Result<serde_json::Value, String> {
    let t0 = Instant::now();
    let aumid = req.app_aumid.as_deref().unwrap_or(DEFAULT_APP_AUMID);
    let (cand_opt, launched) = ensure_chatgpt_window(true, aumid);
    let cand = ensure_restored(
        cand_opt.ok_or_else(|| "ChatGPT / Codex Desktop App window not found.".to_string())?,
    );

    if req.new_chat {
        let (nx, ny) = compute_new_chat_coords(&cand);
        post_click_screen(cand.hwnd, nx, ny, false, false);
        thread::sleep(Duration::from_millis(550));
    }

    let (composer_x, composer_y) = compute_composer_coords(&cand);
    let target = find_input_target(cand.hwnd);
    post_click_screen(cand.hwnd, composer_x, composer_y, false, false);
    thread::sleep(Duration::from_millis(120));

    if req.clear_before_send {
        post_clear_composer_at(cand.hwnd, composer_x, composer_y);
    }

    if !req.text.is_empty() {
        post_unicode_text(cand.hwnd, &req.text);
        sync_window_queue(target);
        thread::sleep(Duration::from_millis(140));
    }

    if req.press_enter {
        post_virtual_key(cand.hwnd, 0x0D);
        sync_window_queue(target);
    }

    let wait_ms = req.wait_after_ms.clamp(50, 10_000);
    thread::sleep(Duration::from_millis(wait_ms));

    Ok(serde_json::json!({
        "ok": true,
        "launched": launched,
        "newChat": req.new_chat,
        "composerFocused": true,
        "sentEnter": req.press_enter,
        "window": cand.to_window_info(Some(launched)),
        "elapsedMs": t0.elapsed().as_millis() as u64,
        "engine": "rust-daemon"
    }))
}

fn handle_interact(req: InteractReq) -> Result<serde_json::Value, String> {
    let t0 = Instant::now();
    let cand = find_chatgpt_window()
        .ok_or_else(|| "ChatGPT / Codex Desktop App window not found. Call chatgpt_app_launch first.".to_string())?;

    let screen_x = match req.x {
        Some(rx) if rx >= 0 => cand.left + rx,
        _ => cand.left + cand.width / 2,
    };
    let screen_y = match req.y {
        Some(ry) if ry >= 0 => cand.top + ry,
        _ => cand.top + cand.height / 2,
    };

    let detail = match req.action.as_str() {
        "click" => {
            post_click_screen(cand.hwnd, screen_x, screen_y, false, false);
            format!("clicked ({screen_x}, {screen_y}) via Rust PostMessageW")
        }
        "double_click" => {
            post_click_screen(cand.hwnd, screen_x, screen_y, false, true);
            format!("double-clicked ({screen_x}, {screen_y}) via Rust PostMessageW")
        }
        "right_click" => {
            post_click_screen(cand.hwnd, screen_x, screen_y, true, false);
            format!("right-clicked ({screen_x}, {screen_y}) via Rust PostMessageW")
        }
        "scroll" => {
            let delta = req.scroll_delta.unwrap_or(-360);
            post_scroll_screen(cand.hwnd, screen_x, screen_y, delta);
            format!("scrolled delta={delta} at ({screen_x}, {screen_y}) via Rust PostMessageW")
        }
        "paste_text" => {
            let text = req.text.as_deref().unwrap_or("");
            post_unicode_text(cand.hwnd, text);
            format!("typed text ({} chars) via Rust PostMessageW", text.chars().count())
        }
        "hotkey" => {
            let spec = req.keys.as_deref().unwrap_or("").trim();
            let upper = spec.to_uppercase();
            if upper == "{ENTER}" || upper == "ENTER" {
                post_virtual_key(cand.hwnd, 0x0D);
            } else if upper == "{BACKSPACE}" || upper == "BACKSPACE" {
                post_virtual_key(cand.hwnd, 0x08);
            } else if upper == "{ESC}" || upper == "ESC" {
                post_virtual_key(cand.hwnd, 0x1B);
            } else if upper == "{TAB}" || upper == "TAB" {
                post_virtual_key(cand.hwnd, 0x09);
            } else {
                force_foreground(cand.hwnd);
                thread::sleep(Duration::from_millis(120));
                if upper.starts_with("^+") && upper.len() == 3 {
                    send_hw_ctrl_shift(upper.as_bytes()[2]);
                } else if upper.starts_with('^') && upper.len() == 2 {
                    send_hw_combo(0x11, upper.as_bytes()[1]);
                } else if upper.starts_with('%') && upper.len() == 2 {
                    send_hw_combo(0x12, upper.as_bytes()[1]);
                } else if upper.len() == 1 {
                    post_virtual_key(cand.hwnd, upper.as_bytes()[0]);
                }
            }
            format!("sent keys '{spec}' via Rust")
        }
        other => return Err(format!("Unsupported interact action: {other}")),
    };

    thread::sleep(Duration::from_millis(80));
    Ok(serde_json::json!({
        "ok": true,
        "action": req.action,
        "detail": detail,
        "window": cand.to_window_info(None),
        "elapsedMs": t0.elapsed().as_millis() as u64,
        "engine": "rust-native"
    }))
}

#[derive(Deserialize)]
struct DaemonRequest {
    id: u64,
    cmd: String,
    #[serde(default)]
    params: serde_json::Value,
}

fn dispatch_command(cmd: &str, params_str: &str) -> Result<serde_json::Value, String> {
    match cmd {
        "ping" => Ok(serde_json::json!({
            "pong": true,
            "version": "3.1.0",
            "engine": "rust-daemon",
            "pid": std::process::id()
        })),
        "launch" => serde_json::from_str::<LaunchReq>(params_str)
            .map_err(|e| format!("Invalid launch JSON: {e}"))
            .and_then(handle_launch),
        "screenshot" => serde_json::from_str::<ScreenshotReq>(params_str)
            .map_err(|e| format!("Invalid screenshot JSON: {e}"))
            .and_then(handle_screenshot),
        "send_text" => serde_json::from_str::<SendTextReq>(params_str)
            .map_err(|e| format!("Invalid send_text JSON: {e}"))
            .and_then(handle_send_text),
        "dispatch" => serde_json::from_str::<DispatchReq>(params_str)
            .map_err(|e| format!("Invalid dispatch JSON: {e}"))
            .and_then(handle_dispatch),
        "interact" => serde_json::from_str::<InteractReq>(params_str)
            .map_err(|e| format!("Invalid interact JSON: {e}"))
            .and_then(handle_interact),
        _ => Err(format!("Unknown command: '{cmd}'. Expected: ping | launch | screenshot | send_text | dispatch | interact | serve | version")),
    }
}

fn run_daemon_loop() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = match serde_json::from_str::<DaemonRequest>(trimmed) {
            Ok(req) => {
                let p_str = if req.params.is_null() {
                    "{}".to_string()
                } else {
                    req.params.to_string()
                };
                match dispatch_command(&req.cmd, &p_str) {
                    Ok(result) => serde_json::json!({ "id": req.id, "ok": true, "result": result }),
                    Err(err) => serde_json::json!({ "id": req.id, "ok": false, "error": err }),
                }
            }
            Err(e) => serde_json::json!({ "id": 0, "ok": false, "error": format!("Invalid daemon envelope: {e}") }),
        };
        let _ = writeln!(out, "{}", resp);
        let _ = out.flush();
    }
}

fn main() {
    enable_dpi_awareness();
    let args: Vec<String> = env::args().collect();
    let cmd = args.get(1).map(|s| s.as_str()).unwrap_or("");
    if cmd == "--version" || cmd == "version" {
        println!(r#"{{"name":"codex-gui-helper","version":"3.2.0","engine":"rust-daemon"}}"#);
        return;
    }
    if cmd == "serve" {
        run_daemon_loop();
        return;
    }

    let mut input = String::new();
    if let Err(e) = io::stdin().read_to_string(&mut input) {
        eprintln!("Failed reading stdin: {e}");
        std::process::exit(1);
    }
    let trimmed = if input.trim().is_empty() { "{}" } else { input.trim() };

    match dispatch_command(cmd, trimmed) {
        Ok(val) => println!("{}", val),
        Err(msg) => {
            eprintln!("{msg}");
            std::process::exit(1);
        }
    }
}
