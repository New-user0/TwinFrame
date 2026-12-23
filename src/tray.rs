//! Short-lived Win32 tray window. No autostart, startup task or background service.
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    path::Path,
    ptr::{null, null_mut},
    sync::mpsc,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{Shell::*, WindowsAndMessaging::*},
};
// Associate a Studio window with the same data folder as its exclusive host lock.
// A second launch can find it even when Windows has hidden the tray icon.
fn marker(home: &Path) -> Vec<u16> {
    let path = home.canonicalize().unwrap_or_else(|_| home.into());
    format!(
        "Twinframe.Studio.{}\0",
        crate::storage::digest(&path.to_string_lossy().to_lowercase())
    )
    .encode_utf16()
    .collect()
}
pub struct Studio {
    hwnd: isize,
    name: Vec<u16>,
}
impl Studio {
    pub fn register(cc: &eframe::CreationContext<'_>, home: &Path) -> Option<Self> {
        let RawWindowHandle::Win32(handle) = cc.window_handle().ok()?.as_raw() else {
            return None;
        };
        let hwnd = handle.hwnd.get();
        let name = marker(home);
        if unsafe { SetPropW(hwnd as HWND, name.as_ptr(), hwnd as HANDLE) } == 0 {
            return None;
        }
        Some(Self { hwnd, name })
    }
    pub fn hide(&self) {
        unsafe {
            ShowWindow(self.hwnd as HWND, SW_HIDE);
        }
    }
}
impl Drop for Studio {
    fn drop(&mut self) {
        unsafe {
            RemovePropW(self.hwnd as HWND, self.name.as_ptr());
        }
    }
}

// Hidden egui windows can stop painting. Wake the native window first so
// queued actions never depend on a repaint to make Studio visible.
fn restore(hwnd: HWND) -> bool {
    unsafe {
        let mode = if IsIconic(hwnd) != 0 {
            SW_RESTORE
        } else {
            SW_SHOW
        };
        if ShowWindowAsync(hwnd, mode) == 0 {
            return false;
        }
        SetForegroundWindow(hwnd);
        true
    }
}
pub fn restore_existing(home: &Path) -> bool {
    struct Search {
        name: Vec<u16>,
        found: HWND,
    }
    unsafe extern "system" fn check(hwnd: HWND, param: LPARAM) -> i32 {
        let search = &mut *(param as *mut Search);
        if GetPropW(hwnd, search.name.as_ptr()) == hwnd {
            search.found = hwnd;
            return 0;
        }
        1
    }
    let mut search = Search {
        name: marker(home),
        found: null_mut(),
    };
    unsafe {
        EnumWindows(Some(check), &mut search as *mut Search as LPARAM);
    }
    !search.found.is_null() && restore(search.found)
}
static TASKBAR: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
pub enum Action {
    Open,
    Start,
    Stop,
    Lost,
}
pub struct Tray {
    window: isize,
    actions: mpsc::Receiver<Action>,
}
impl Drop for Tray {
    fn drop(&mut self) {
        unsafe {
            PostMessageW(self.window as HWND, WM_CLOSE, 0, 0);
        }
    }
}
impl Tray {
    pub fn poll(&self) -> Option<Action> {
        self.actions.try_recv().ok()
    }
    pub fn start(ctx: eframe::egui::Context, studio: &Studio) -> Option<Self> {
        let (send, rx) = mpsc::sync_channel(1);
        let (events, actions) = mpsc::channel();
        let main = studio.hwnd;
        std::thread::spawn(move || unsafe {
            let main = main as HWND;
            let class = windows_sys::w!("Twinframe.Tray");
            TASKBAR.get_or_init(|| RegisterWindowMessageW(windows_sys::w!("TaskbarCreated")));
            let module = GetModuleHandleW(null());
            let wc = WNDCLASSW {
                lpszClassName: class,
                lpfnWndProc: Some(proc),
                hInstance: module,
                ..std::mem::zeroed()
            };
            RegisterClassW(&wc);
            // Explorer sends TaskbarCreated to top-level windows only.
            let win = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class,
                class,
                WS_POPUP,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                module,
                null(),
            );
            if win.is_null() {
                return;
            }
            let mut icon: NOTIFYICONDATAW = std::mem::zeroed();
            icon.cbSize = std::mem::size_of_val(&icon) as u32;
            icon.hWnd = win;
            icon.uID = 1;
            icon.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
            icon.uCallbackMessage = WM_APP + 10;
            let pixels = include_bytes!("icon.rgba");
            let mut data = pixels.to_vec();
            for px in data.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
            let mask = [0u8; 48 * 6];
            let image = CreateIcon(module, 48, 48, 1, 32, mask.as_ptr(), data.as_ptr());
            if image.is_null() {
                DestroyWindow(win);
                return;
            }
            icon.hIcon = image;
            for (d, v) in icon
                .szTip
                .iter_mut()
                .zip("Twinframe   •   Click to open Studio".encode_utf16())
            {
                *d = v;
            }
            if Shell_NotifyIconW(NIM_ADD, &icon) != 0 {
                if send.send(win as isize).is_ok() {
                    let mut msg: MSG = std::mem::zeroed();
                    while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                        if msg.message == WM_APP + 11 && msg.hwnd == win {
                            let event = match msg.wParam {
                                1 => Action::Open,
                                2 => Action::Start,
                                3 => Action::Stop,
                                4 => {
                                    restore(main);
                                    PostMessageW(main, WM_CLOSE, 0, 0);
                                    continue;
                                }
                                _ => continue,
                            };
                            if events.send(event).is_err() {
                                break;
                            }
                            restore(main);
                            ctx.request_repaint();
                        } else if msg.message == WM_APP + 12 {
                            if Shell_NotifyIconW(NIM_ADD, &icon) == 0 {
                                break;
                            }
                        } else {
                            DispatchMessageW(&msg);
                        }
                    }
                    if events.send(Action::Lost).is_ok() {
                        restore(main);
                        ctx.request_repaint();
                    }
                }
                Shell_NotifyIconW(NIM_DELETE, &icon);
            }
            DestroyIcon(image);
            DestroyWindow(win);
        });
        rx.recv_timeout(Duration::from_secs(2))
            .ok()
            .map(|window| Self { window, actions })
    }
}
unsafe extern "system" fn proc(w: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;
    if msg != 0 && TASKBAR.get() == Some(&msg) {
        PostMessageW(w, WM_APP + 12, 0, 0);
        return 0;
    }
    if msg == WM_APP + 10 {
        let mut cmd = 0;
        if matches!(
            lp as u32,
            WM_LBUTTONUP | WM_LBUTTONDBLCLK | NIN_SELECT | NIN_KEYSELECT
        ) {
            cmd = 1
        }
        if matches!(lp as u32, WM_RBUTTONUP | WM_CONTEXTMENU) {
            let menu = CreatePopupMenu();
            AppendMenuW(menu, MF_STRING, 1, windows_sys::w!("Open Studio"));
            AppendMenuW(menu, MF_STRING, 2, windows_sys::w!("Start private host"));
            AppendMenuW(
                menu,
                MF_STRING,
                3,
                windows_sys::w!("Stop host and internet access"),
            );
            AppendMenuW(menu, MF_SEPARATOR, 0, null());
            AppendMenuW(menu, MF_STRING, 4, windows_sys::w!("Quit Twinframe"));
            let mut pt: POINT = std::mem::zeroed();
            GetCursorPos(&mut pt);
            SetForegroundWindow(w);
            cmd = TrackPopupMenu(
                menu,
                TPM_RETURNCMD | TPM_RIGHTBUTTON,
                pt.x,
                pt.y,
                0,
                w,
                null(),
            );
            DestroyMenu(menu);
            PostMessageW(w, WM_NULL, 0, 0);
        }
        if cmd > 0 {
            PostMessageW(w, WM_APP + 11, cmd as usize, 0);
        }
        return 0;
    }
    if msg == WM_CLOSE {
        PostQuitMessage(0);
        return 0;
    }
    DefWindowProcW(w, msg, wp, lp)
}
