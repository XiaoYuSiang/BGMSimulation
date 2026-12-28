"""
win_tray.py
Zero-dependency Windows System Tray & App Window Manager using Python stdlib ctypes.
- Provides Shell_NotifyIconW tray icon with custom .ico, tooltip, balloon tips, and right-click popup menu
- Handles TaskbarCreated messages so the icon survives explorer.exe restarts
- Provides 64-bit-safe Win32 helpers to find, show, hide (SW_HIDE), and gracefully close the app browser window
- Safe to import on macOS/Linux (all Win32 calls guarded behind IS_WINDOWS)
"""

from __future__ import annotations

import ctypes
import logging
import platform
import threading
from pathlib import Path
from typing import Any, Callable

IS_WINDOWS = platform.system() == "Windows"

if IS_WINDOWS:
    from ctypes import wintypes

    LRESULT = ctypes.c_ssize_t
    WPARAM = ctypes.c_size_t
    LPARAM = ctypes.c_ssize_t

    WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT, WPARAM, LPARAM)
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, LPARAM)

    user32 = ctypes.windll.user32
    shell32 = ctypes.windll.shell32
    kernel32 = ctypes.windll.kernel32

    # Window & Message constants
    WM_NULL = 0x0000
    WM_DESTROY = 0x0002
    WM_CLOSE = 0x0010
    WM_CONTEXTMENU = 0x007B
    WM_LBUTTONUP = 0x0202
    WM_LBUTTONDBLCLK = 0x0203
    WM_RBUTTONUP = 0x0205
    WM_APP = 0x8000
    WM_TRAYICON = WM_APP + 1

    SW_HIDE = 0
    SW_SHOW = 5
    SW_RESTORE = 9

    IMAGE_ICON = 1
    LR_LOADFROMFILE = 0x0010
    LR_DEFAULTSIZE = 0x0040
    IDI_APPLICATION = 32512

    NIM_ADD = 0x00000000
    NIM_MODIFY = 0x00000001
    NIM_DELETE = 0x00000002

    NIF_MESSAGE = 0x00000001
    NIF_ICON = 0x00000002
    NIF_TIP = 0x00000004
    NIF_INFO = 0x00000010
    NIIF_INFO = 0x00000001

    MF_STRING = 0x00000000
    MF_GRAYED = 0x00000001
    MF_SEPARATOR = 0x00000800

    TPM_RIGHTBUTTON = 0x0002
    TPM_BOTTOMALIGN = 0x0020
    TPM_RETURNCMD = 0x0100

    MENU_ID_SHOW = 1001
    MENU_ID_HIDE = 1002
    MENU_ID_TOGGLE_ENGINE = 1003
    MENU_ID_TOGGLE_MUSIC = 1004
    MENU_ID_QUIT = 1005

    class WNDCLASSEXW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.UINT),
            ("style", wintypes.UINT),
            ("lpfnWndProc", WNDPROC),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", wintypes.HINSTANCE),
            ("hIcon", wintypes.HICON),
            ("hCursor", wintypes.HANDLE),
            ("hbrBackground", wintypes.HANDLE),
            ("lpszMenuName", wintypes.LPCWSTR),
            ("lpszClassName", wintypes.LPCWSTR),
            ("hIconSm", wintypes.HICON),
        ]

    class NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("hWnd", wintypes.HWND),
            ("uID", wintypes.UINT),
            ("uFlags", wintypes.UINT),
            ("uCallbackMessage", wintypes.UINT),
            ("hIcon", wintypes.HICON),
            ("szTip", ctypes.c_wchar * 128),
            ("dwState", wintypes.DWORD),
            ("dwStateMask", wintypes.DWORD),
            ("szInfo", ctypes.c_wchar * 256),
            ("uTimeoutOrVersion", wintypes.UINT),
            ("szInfoTitle", ctypes.c_wchar * 64),
            ("dwInfoFlags", wintypes.DWORD),
            ("guidItem", ctypes.c_byte * 16),
            ("hBalloonIcon", wintypes.HICON),
        ]

    # Explicit 64-bit-safe argtypes & restypes
    kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel32.GetModuleHandleW.restype = wintypes.HMODULE

    user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
    user32.RegisterClassExW.restype = wintypes.ATOM

    user32.UnregisterClassW.argtypes = [wintypes.LPCWSTR, wintypes.HINSTANCE]
    user32.UnregisterClassW.restype = wintypes.BOOL

    user32.CreateWindowExW.argtypes = [
        wintypes.DWORD,
        wintypes.LPCWSTR,
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.HWND,
        wintypes.HMENU,
        wintypes.HINSTANCE,
        wintypes.LPVOID,
    ]
    user32.CreateWindowExW.restype = wintypes.HWND

    user32.DestroyWindow.argtypes = [wintypes.HWND]
    user32.DestroyWindow.restype = wintypes.BOOL

    user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, WPARAM, LPARAM]
    user32.DefWindowProcW.restype = LRESULT

    user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    user32.GetMessageW.restype = wintypes.BOOL

    user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.TranslateMessage.restype = wintypes.BOOL

    user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.DispatchMessageW.restype = LRESULT

    user32.PostQuitMessage.argtypes = [ctypes.c_int]
    user32.PostQuitMessage.restype = None

    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, WPARAM, LPARAM]
    user32.PostMessageW.restype = wintypes.BOOL

    user32.RegisterWindowMessageW.argtypes = [wintypes.LPCWSTR]
    user32.RegisterWindowMessageW.restype = wintypes.UINT

    user32.LoadImageW.argtypes = [
        wintypes.HINSTANCE,
        wintypes.LPCWSTR,
        wintypes.UINT,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.UINT,
    ]
    user32.LoadImageW.restype = wintypes.HANDLE

    user32.LoadIconW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
    user32.LoadIconW.restype = wintypes.HICON

    user32.DestroyIcon.argtypes = [wintypes.HICON]
    user32.DestroyIcon.restype = wintypes.BOOL

    user32.CreatePopupMenu.argtypes = []
    user32.CreatePopupMenu.restype = wintypes.HMENU

    user32.AppendMenuW.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR]
    user32.AppendMenuW.restype = wintypes.BOOL

    user32.SetMenuDefaultItem.argtypes = [wintypes.HMENU, wintypes.UINT, wintypes.UINT]
    user32.SetMenuDefaultItem.restype = wintypes.BOOL

    user32.TrackPopupMenuEx.argtypes = [
        wintypes.HMENU,
        wintypes.UINT,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.HWND,
        wintypes.LPVOID,
    ]
    user32.TrackPopupMenuEx.restype = wintypes.BOOL

    user32.DestroyMenu.argtypes = [wintypes.HMENU]
    user32.DestroyMenu.restype = wintypes.BOOL

    user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    user32.GetCursorPos.restype = wintypes.BOOL

    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL

    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL

    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.IsIconic.restype = wintypes.BOOL

    user32.IsWindow.argtypes = [wintypes.HWND]
    user32.IsWindow.restype = wintypes.BOOL

    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL

    user32.EnumWindows.argtypes = [WNDENUMPROC, LPARAM]
    user32.EnumWindows.restype = wintypes.BOOL

    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextLengthW.restype = ctypes.c_int

    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int

    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetClassNameW.restype = ctypes.c_int

    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD

    shell32.Shell_NotifyIconW.argtypes = [wintypes.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
    shell32.Shell_NotifyIconW.restype = wintypes.BOOL


def is_window_valid(hwnd: int | None) -> bool:
    if not IS_WINDOWS or not hwnd:
        return False
    return bool(user32.IsWindow(hwnd))


def is_window_visible(hwnd: int | None) -> bool:
    if not IS_WINDOWS or not hwnd:
        return False
    return bool(user32.IsWindow(hwnd) and user32.IsWindowVisible(hwnd))


def find_app_window(pid: int | None = None, title_keyword: str = "BGMSimulation") -> int | None:
    """Find the BGMSimulation Chromium/Edge --app window handle (even when SW_HIDE)."""
    if not IS_WINDOWS:
        return None

    pid_matches: list[int] = []
    title_matches: list[int] = []

    def _enum_cb(hwnd: int, _lparam: int) -> bool:
        try:
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value
            if title_keyword not in title:
                return True

            cls_buf = ctypes.create_unicode_buffer(128)
            user32.GetClassNameW(hwnd, cls_buf, 128)
            cls_name = cls_buf.value
            if cls_name == "BGMSimulationTrayWnd":
                return True

            win_pid = wintypes.DWORD(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(win_pid))
            if pid and win_pid.value == pid and cls_name == "Chrome_WidgetWin_1":
                pid_matches.append(int(hwnd))
            elif cls_name == "Chrome_WidgetWin_1":
                title_matches.append(int(hwnd))
        except Exception:
            pass
        return True

    cb = WNDENUMPROC(_enum_cb)
    user32.EnumWindows(cb, 0)

    if pid_matches:
        return pid_matches[0]
    if title_matches:
        return title_matches[0]
    return None


def show_window(hwnd: int | None) -> bool:
    if not is_window_valid(hwnd):
        return False
    user32.ShowWindow(hwnd, SW_SHOW)
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    user32.SetForegroundWindow(hwnd)
    return True


def hide_window(hwnd: int | None) -> bool:
    if not is_window_valid(hwnd):
        return False
    user32.ShowWindow(hwnd, SW_HIDE)
    return True


def close_window_gracefully(hwnd: int | None) -> bool:
    if not is_window_valid(hwnd):
        return False
    return bool(user32.PostMessageW(hwnd, WM_CLOSE, 0, 0))


class WindowsTrayIcon:
    """Native Win32 System Tray Icon running on the calling thread's message loop."""

    CLASS_NAME = "BGMSimulationTrayWnd"

    def __init__(
        self,
        icon_path: Path | None = None,
        tooltip: str = "BGMSimulation — 3D 環境音工作室",
        on_show: Callable[[], Any] | None = None,
        on_hide: Callable[[], Any] | None = None,
        on_toggle_engine: Callable[[], Any] | None = None,
        on_toggle_music: Callable[[], Any] | None = None,
        on_quit: Callable[[], Any] | None = None,
        get_window_visible: Callable[[], bool] | None = None,
    ) -> None:
        self.icon_path = Path(icon_path) if icon_path else None
        self.tooltip = tooltip[:127]
        self.on_show = on_show
        self.on_hide = on_hide
        self.on_toggle_engine = on_toggle_engine
        self.on_toggle_music = on_toggle_music
        self.on_quit = on_quit
        self.get_window_visible = get_window_visible

        self._lock = threading.Lock()
        self._hwnd: int | None = None
        self._hicon: int | None = None
        self._owns_icon = False
        self._hinstance: int | None = None
        self._taskbar_created_msg = 0
        self._wndproc_cb: Any = None
        self._running = False
        self._ready_event = threading.Event()

    def _load_icon(self) -> int:
        if self.icon_path and self.icon_path.is_file():
            hicon = user32.LoadImageW(
                None,
                str(self.icon_path),
                IMAGE_ICON,
                0,
                0,
                LR_LOADFROMFILE | LR_DEFAULTSIZE,
            )
            if hicon:
                self._owns_icon = True
                return int(hicon)
        self._owns_icon = False
        return int(user32.LoadIconW(None, ctypes.cast(IDI_APPLICATION, wintypes.LPCWSTR)))

    def _make_nid(self, flags: int) -> Any:
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self._hwnd
        nid.uID = 1
        nid.uFlags = flags
        nid.uCallbackMessage = WM_TRAYICON
        nid.hIcon = self._hicon
        nid.szTip = self.tooltip
        return nid

    def _add_tray_icon(self) -> bool:
        if not self._hwnd:
            return False
        nid = self._make_nid(NIF_MESSAGE | NIF_ICON | NIF_TIP)
        return bool(shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid)))

    def _remove_tray_icon(self) -> None:
        if not self._hwnd:
            return
        nid = self._make_nid(0)
        shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))

    def show_balloon(self, title: str, message: str) -> None:
        if not IS_WINDOWS:
            return
        with self._lock:
            if not self._hwnd or not self._running:
                return
            nid = self._make_nid(NIF_INFO)
            nid.szInfoTitle = title[:63]
            nid.szInfo = message[:255]
            nid.dwInfoFlags = NIIF_INFO
            shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))

    def _run_async(self, fn: Callable[[], Any] | None) -> None:
        if not fn:
            return
        threading.Thread(target=self._safe_invoke, args=(fn,), daemon=True).start()

    @staticmethod
    def _safe_invoke(fn: Callable[[], Any]) -> None:
        try:
            fn()
        except Exception as exc:
            logging.warning("Tray callback error: %s", exc)

    def _show_context_menu(self) -> None:
        if not self._hwnd:
            return
        hmenu = user32.CreatePopupMenu()
        if not hmenu:
            return
        try:
            visible = bool(self.get_window_visible()) if self.get_window_visible else True
            user32.AppendMenuW(hmenu, MF_STRING, MENU_ID_SHOW, "顯示 / 開啟 BGMSimulation")
            user32.SetMenuDefaultItem(hmenu, MENU_ID_SHOW, 0)
            hide_flags = MF_STRING if visible else (MF_STRING | MF_GRAYED)
            user32.AppendMenuW(hmenu, hide_flags, MENU_ID_HIDE, "背景隱藏至系統匣（保留音訊）")
            user32.AppendMenuW(hmenu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(hmenu, MF_STRING, MENU_ID_TOGGLE_ENGINE, "暫停 / 恢復運行（省電切換）")
            user32.AppendMenuW(hmenu, MF_STRING, MENU_ID_TOGGLE_MUSIC, "播放 / 暫停音樂")
            user32.AppendMenuW(hmenu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(hmenu, MF_STRING, MENU_ID_QUIT, "完全結束 BGMSimulation")

            pt = wintypes.POINT()
            user32.GetCursorPos(ctypes.byref(pt))
            user32.SetForegroundWindow(self._hwnd)
            cmd = user32.TrackPopupMenuEx(
                hmenu,
                TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN,
                pt.x,
                pt.y,
                self._hwnd,
                None,
            )
            user32.PostMessageW(self._hwnd, WM_NULL, 0, 0)

            if cmd == MENU_ID_SHOW:
                self._run_async(self.on_show)
            elif cmd == MENU_ID_HIDE:
                self._run_async(self.on_hide)
            elif cmd == MENU_ID_TOGGLE_ENGINE:
                self._run_async(self.on_toggle_engine)
            elif cmd == MENU_ID_TOGGLE_MUSIC:
                self._run_async(self.on_toggle_music)
            elif cmd == MENU_ID_QUIT:
                self._run_async(self.on_quit)
        finally:
            user32.DestroyMenu(hmenu)

    def _wnd_proc(self, hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        if msg == WM_TRAYICON:
            event = lparam & 0xFFFF
            if event in (WM_LBUTTONUP, WM_LBUTTONDBLCLK):
                self._run_async(self.on_show)
                return 0
            if event in (WM_RBUTTONUP, WM_CONTEXTMENU):
                self._show_context_menu()
                return 0
        elif self._taskbar_created_msg and msg == self._taskbar_created_msg:
            self._add_tray_icon()
            return 0
        elif msg == WM_CLOSE:
            user32.DestroyWindow(hwnd)
            return 0
        elif msg == WM_DESTROY:
            user32.PostQuitMessage(0)
            return 0
        return int(user32.DefWindowProcW(hwnd, msg, wparam, lparam))

    def wait_ready(self, timeout: float = 3.0) -> bool:
        return self._ready_event.wait(timeout=timeout)

    def stop(self) -> None:
        if not IS_WINDOWS:
            return
        with self._lock:
            hwnd = self._hwnd
            self._running = False
        if hwnd and user32.IsWindow(hwnd):
            user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)

    def run_blocking(self) -> None:
        if not IS_WINDOWS:
            self._ready_event.set()
            return

        self._hinstance = kernel32.GetModuleHandleW(None)
        self._taskbar_created_msg = user32.RegisterWindowMessageW("TaskbarCreated")
        self._wndproc_cb = WNDPROC(self._wnd_proc)
        self._hicon = self._load_icon()

        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = self._wndproc_cb
        wc.hInstance = self._hinstance
        wc.hIcon = self._hicon
        wc.lpszClassName = self.CLASS_NAME
        user32.RegisterClassExW(ctypes.byref(wc))

        hwnd = user32.CreateWindowExW(
            0,
            self.CLASS_NAME,
            "BGMSimulation Tray",
            0,
            0,
            0,
            0,
            0,
            None,
            None,
            self._hinstance,
            None,
        )
        if not hwnd:
            self._ready_event.set()
            raise RuntimeError("Failed to create Win32 tray message window")

        with self._lock:
            self._hwnd = int(hwnd)
            self._running = True

        self._add_tray_icon()
        self._ready_event.set()

        msg = wintypes.MSG()
        try:
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
        finally:
            with self._lock:
                self._running = False
                self._remove_tray_icon()
                if self._hwnd and user32.IsWindow(self._hwnd):
                    user32.DestroyWindow(self._hwnd)
                self._hwnd = None
                if self._owns_icon and self._hicon:
                    user32.DestroyIcon(self._hicon)
                self._hicon = None
            user32.UnregisterClassW(self.CLASS_NAME, self._hinstance)
