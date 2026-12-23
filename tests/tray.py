"""Windows interactive regression test. Only address windows of our temporary Studio."""
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

u = c.WinDLL("user32", use_last_error=True)
u.SetProcessDpiAwarenessContext(c.c_void_p(-4))
u.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
WM_APP = 0x8000
WM_CLOSE = 0x10
WM_LBUTTONUP = 0x202
exe = Path("target/release/Twinframe.exe").resolve()


def find(pid, title):
    result = []

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def visit(hwnd, _):
        p = w.DWORD()
        u.GetWindowThreadProcessId(w.HWND(hwnd), c.byref(p))
        if p.value == pid:
            text = c.create_unicode_buffer(180)
            u.GetWindowTextW(w.HWND(hwnd), text, len(text))
            if text.value == title:
                result.append(w.HWND(hwnd))
        return True

    u.EnumWindows(visit, 0)
    return next(iter(result), None)


def wait(check, label, seconds=6):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        value = check()
        if value:
            print("PASS", label, flush=True)
            return value
        time.sleep(.08)
    raise AssertionError(label)


def post(hwnd, msg, wp=0, lp=0):
    assert u.PostMessageW(hwnd, msg, wp, lp)


def hide(hwnd):
    # Send the button click only to the test window. Never move the user's pointer.
    time.sleep(.45)
    rect = w.RECT()
    assert u.GetClientRect(hwnd, c.byref(rect))
    scale = u.GetDpiForWindow(hwnd) / 96
    pos = (round(36 * scale) << 16) | (rect.right - round(49 * scale))
    # winit suppresses duplicate move coordinates between successive clicks.
    post(hwnd, 0x200, 0, pos - 2)
    post(hwnd, 0x200, 0, pos)
    post(hwnd, 0x201, 1, pos)
    post(hwnd, 0x200, 1, pos + 1)
    post(hwnd, WM_LBUTTONUP, 0, pos + 1)
    wait(lambda: not u.IsWindowVisible(hwnd), "Tray hides Studio")


def listening(port):
    with socket.socket() as conn:
        conn.settimeout(.15)
        return conn.connect_ex(("127.0.0.1", port)) == 0


def run(home):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    (home / "reelroom.json").write_text(json.dumps({"host":"127.0.0.1", "port":port}))
    env = dict(os.environ, REELROOM_HOME=str(home))
    app = subprocess.Popen([exe], env=env)
    try:
        main = wait(lambda: find(app.pid, "Twinframe   /   Studio"), "Studio created", 15)
        visible = lambda: u.IsWindowVisible(main) and not u.IsIconic(main)
        wait(visible, "Startup")
        hide(main)
        tray = wait(lambda: find(app.pid, "Twinframe.Tray"), "Tray available")
        post(tray, WM_APP + 10, 1, WM_LBUTTONUP)
        wait(visible, "Left click restores hidden window")
        hide(main)
        subprocess.run([exe], env=env, timeout=8, check=True)
        wait(visible, "Second launch restored the original instance")
        hide(main)
        post(tray, WM_APP + 11, 2)
        wait(lambda: visible() and listening(port), "Tray starts loopback host")
        hide(main)
        post(tray, WM_APP + 11, 3)
        wait(lambda: visible() and not listening(port), "Tray stops host without exiting")
        hide(main)
        post(tray, WM_APP + 11, 4)
        assert app.wait(timeout=8) == 0
        print("PASS Quit while hidden")
    finally:
        if app.poll() is None:
            hwnd = find(app.pid, "Twinframe   /   Studio")
            if hwnd:
                u.ShowWindowAsync(hwnd, 9)
                post(hwnd, WM_CLOSE)
            app.wait(timeout=8)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir=".cache") as folder:
        run(Path(folder).resolve())
