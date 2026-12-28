"""
app_launcher.py
Desktop App entry point for BGMSimulation (.exe & cross-platform source launch).
- Resolves source vs. frozen PyInstaller paths
- Initializes user writable data dir (db + music + config + logs)
- Auto-detects PC CPU, RAM, OS, and available browser
- Starts local HTTP/API server on a free port (single-instance wake when already in tray)
- Opens a clean frameless native App window (Edge/Chrome/Brave --app=...)
- On Windows, integrates a zero-dep System Tray icon so closing the window (X) shrinks
  BGMSimulation into the bottom-right notification area instead of terminating the app
"""

from __future__ import annotations

import argparse
import json
import logging
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from core import system_config  # noqa: E402
from core import win_tray  # noqa: E402
import server  # noqa: E402


def _setup_logging(log_file: Path) -> None:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[
            logging.FileHandler(log_file, encoding="utf-8"),
            *(
                [logging.StreamHandler(sys.stdout)]
                if sys.stdout is not None
                else []
            ),
        ],
    )


def _wait_for_server(url: str, timeout_sec: float = 8.0) -> bool:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/health", timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.12)
    return False


def _try_wake_existing_instance(port: int) -> bool:
    """If BGMSimulation is already running on this port, ask it to show its window."""
    base = f"http://127.0.0.1:{port}"
    try:
        with urllib.request.urlopen(f"{base}/api/health", timeout=0.4) as resp:
            if resp.status != 200:
                return False
            data = json.loads(resp.read().decode("utf-8"))
            if not (data.get("ok") and data.get("app") == "BGMSimulation"):
                return False
    except Exception:
        return False

    try:
        req = urllib.request.Request(f"{base}/api/window/show", data=b"{}", method="POST")
        with urllib.request.urlopen(req, timeout=1.5):
            pass
    except Exception:
        pass
    return True


class DesktopAppController:
    """Manages the Chromium/Edge --app window lifecycle alongside the Windows System Tray."""

    def __init__(
        self,
        url: str,
        browser: dict[str, Any],
        profile_dir: Path,
        tray: win_tray.WindowsTrayIcon,
    ) -> None:
        self.url = url
        self.browser = browser
        self.profile_dir = profile_dir
        self.tray = tray

        self._lock = threading.Lock()
        self._proc: subprocess.Popen[Any] | None = None
        self._hwnd: int | None = None
        self._quit_event = threading.Event()
        self._balloon_shown_close = False
        self._balloon_shown_hide = False
        self._monitor_thread: threading.Thread | None = None

    def _build_browser_cmd(self) -> list[str]:
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        return [
            self.browser["path"],
            f"--app={self.url}",
            f"--user-data-dir={self.profile_dir}",
            "--window-size=1440,900",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=Translate",
            "--autoplay-policy=no-user-gesture-required",
        ]

    def _refresh_hwnd_locked(self) -> int | None:
        if win_tray.is_window_valid(self._hwnd):
            return self._hwnd
        pid = self._proc.pid if (self._proc and self._proc.poll() is None) else None
        found = win_tray.find_app_window(pid=pid, title_keyword="BGMSimulation")
        if found:
            self._hwnd = found
        return self._hwnd

    def _track_hwnd_async(self, pid: int) -> None:
        deadline = time.monotonic() + 8.0
        while time.monotonic() < deadline and not self._quit_event.is_set():
            found = win_tray.find_app_window(pid=pid, title_keyword="BGMSimulation")
            if found:
                with self._lock:
                    self._hwnd = found
                return
            time.sleep(0.25)

    def launch_browser(self) -> bool:
        with self._lock:
            if self._quit_event.is_set():
                return False
            hwnd = self._refresh_hwnd_locked()
            if hwnd:
                return win_tray.show_window(hwnd)

            if self.browser.get("supportsAppMode") and self.browser.get("path"):
                cmd = self._build_browser_cmd()
                logging.info("Launching native app window via %s", self.browser.get("name"))
                proc = subprocess.Popen(cmd)
                self._proc = proc
                self._hwnd = None
                threading.Thread(target=self._track_hwnd_async, args=(proc.pid,), daemon=True).start()
                self._ensure_monitor_started_locked()
                return True

            webbrowser.open(self.url)
            return True

    def _ensure_monitor_started_locked(self) -> None:
        if self._monitor_thread and self._monitor_thread.is_alive():
            return
        self._monitor_thread = threading.Thread(target=self._monitor_loop, daemon=True)
        self._monitor_thread.start()

    def _monitor_loop(self) -> None:
        had_window = False
        while not self._quit_event.is_set():
            time.sleep(0.45)
            with self._lock:
                proc = self._proc
                hwnd = self._hwnd
                proc_alive = proc is not None and proc.poll() is None
                hwnd_alive = win_tray.is_window_valid(hwnd)

                if hwnd_alive:
                    had_window = True
                    continue

                if proc_alive and not had_window:
                    found = win_tray.find_app_window(pid=proc.pid if proc else None, title_keyword="BGMSimulation")
                    if found:
                        self._hwnd = found
                        had_window = True
                    continue

                # Window was closed by clicking X (proc exited or hwnd destroyed)
                if had_window or (proc is not None and not proc_alive):
                    self._hwnd = None
                    if proc is not None and not proc_alive:
                        self._proc = None
                    had_window = False
                    show_tip = not self._balloon_shown_close
                    self._balloon_shown_close = True
                    logging.info("App window closed (X); staying active in Windows System Tray.")
                else:
                    show_tip = False

            if show_tip and not self._quit_event.is_set():
                self.tray.show_balloon(
                    "BGMSimulation 已縮小至系統匣",
                    "程式仍在背景待命，點擊右下角圖示可重新開啟；右鍵選單可完全結束。",
                )

    def show_window(self) -> bool:
        with self._lock:
            hwnd = self._refresh_hwnd_locked()
            if hwnd:
                return win_tray.show_window(hwnd)
        return self.launch_browser()

    def ensure_window_open(self) -> bool:
        return self.show_window()

    def hide_window(self) -> bool:
        with self._lock:
            hwnd = self._refresh_hwnd_locked()
            if not hwnd:
                return False
            ok = win_tray.hide_window(hwnd)
            show_tip = ok and not self._balloon_shown_hide
            if show_tip:
                self._balloon_shown_hide = True
        if show_tip:
            self.tray.show_balloon(
                "BGMSimulation 已隱藏至背景系統匣",
                "音訊與 Agent 服務持續在背景運行，點擊右下角圖示可立即恢復視窗。",
            )
        return ok

    def is_window_visible(self) -> bool:
        with self._lock:
            hwnd = self._refresh_hwnd_locked()
            return win_tray.is_window_visible(hwnd)

    def get_status(self) -> dict[str, bool]:
        with self._lock:
            hwnd = self._refresh_hwnd_locked()
            open_now = win_tray.is_window_valid(hwnd) or (self._proc is not None and self._proc.poll() is None)
            vis_now = win_tray.is_window_visible(hwnd)
        return {"windowOpen": bool(open_now), "visible": bool(vis_now)}

    def toggle_engine(self) -> None:
        server._enqueue_agent_command("engine.control", {"action": "toggle"})

    def toggle_music(self) -> None:
        with server.AGENT_LOCK:
            live = server.AGENT_LIVE_STATE.get("state") or {}
        playing = bool((live.get("music") or {}).get("playing"))
        action = "music.pause" if playing else "music.resume"
        server._enqueue_agent_command(action, {"wakeIfPaused": True})

    def request_quit(self) -> None:
        if self._quit_event.is_set():
            return
        self._quit_event.set()
        logging.info("Quit requested; closing app window and stopping server.")
        with self._lock:
            hwnd = self._refresh_hwnd_locked()
            proc = self._proc
        if hwnd:
            win_tray.close_window_gracefully(hwnd)
        if proc and proc.poll() is None:
            try:
                proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                try:
                    proc.terminate()
                except Exception:
                    pass
        self.tray.stop()


def main() -> int:
    parser = argparse.ArgumentParser(description="BGMSimulation Desktop App Launcher")
    parser.add_argument("--port", type=int, default=0, help="Preferred port (default: config/16350)")
    parser.add_argument("--no-window", action="store_true", help="Run server without opening GUI window")
    parser.add_argument("--no-tray", action="store_true", help="Disable Windows System Tray (exit when window closes)")
    parser.add_argument("--start-hidden", action="store_true", help="Start directly in system tray without opening window")
    parser.add_argument("--portable", action="store_true", help="Store user data alongside executable")
    parser.add_argument("--tier", choices=["auto", "high", "balanced", "lite"], default=None)
    args = parser.parse_args()

    paths = system_config.resolve_paths(portable=args.portable)
    server.configure_runtime(paths)
    _setup_logging(paths["logs_dir"] / "app.log")

    cfg = system_config.load_or_create_config(paths, tier_override=args.tier)
    hw = cfg["hardware"]
    preferred_port = args.port or cfg.get("preferredPort", 16350)

    # Single-instance wake: if already running in tray on preferred port, just show its window
    if not args.no_window and args.port == 0 and _try_wake_existing_instance(preferred_port):
        logging.info("Woke existing BGMSimulation instance on port %s.", preferred_port)
        return 0

    logging.info(
        "Starting BGMSimulation v%s (frozen=%s) | OS=%s | CPU=%s | RAM=%.1fGB | Tier=%s (%s)",
        cfg["version"],
        cfg["frozen"],
        hw["os"],
        hw["cpuCount"],
        hw["ramGb"],
        cfg["tier"],
        cfg["settings"]["label"],
    )

    port = system_config.find_free_port(preferred=preferred_port)
    srv = server.create_server(host="127.0.0.1", port=port)
    url = f"http://127.0.0.1:{server.ACTIVE_PORT}"
    logging.info("Local server listening at %s (dataDir=%s)", url, paths["data_root"])

    srv_thread = threading.Thread(target=srv.serve_forever, daemon=True)
    srv_thread.start()

    _wait_for_server(url)

    try:
        if args.no_window:
            print(f"BGMSimulation headless server running at {url}")
            while srv_thread.is_alive():
                time.sleep(0.5)
            return 0

        browser = hw.get("browser", {})
        use_tray = win_tray.IS_WINDOWS and not args.no_tray

        if use_tray:
            controller_holder: list[DesktopAppController] = []

            tray = win_tray.WindowsTrayIcon(
                icon_path=paths.get("icon_path"),
                tooltip=f"BGMSimulation — 3D 環境音工作室 (:{server.ACTIVE_PORT})",
                on_show=lambda: controller_holder[0].show_window() if controller_holder else None,
                on_hide=lambda: controller_holder[0].hide_window() if controller_holder else None,
                on_toggle_engine=lambda: controller_holder[0].toggle_engine() if controller_holder else None,
                on_toggle_music=lambda: controller_holder[0].toggle_music() if controller_holder else None,
                on_quit=lambda: controller_holder[0].request_quit() if controller_holder else None,
                get_window_visible=lambda: controller_holder[0].is_window_visible() if controller_holder else False,
            )
            controller = DesktopAppController(
                url=url,
                browser=browser,
                profile_dir=paths["profile_dir"],
                tray=tray,
            )
            controller_holder.append(controller)
            server.register_window_controller(controller)

            if not args.start_hidden:
                threading.Timer(0.15, controller.launch_browser).start()

            logging.info("Windows System Tray active; close window (X) to shrink to tray.")
            tray.run_blocking()
            return 0

        if browser.get("supportsAppMode") and browser.get("path"):
            paths["profile_dir"].mkdir(parents=True, exist_ok=True)
            cmd = [
                browser["path"],
                f"--app={url}",
                f"--user-data-dir={paths['profile_dir']}",
                "--window-size=1440,900",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-features=Translate",
                "--autoplay-policy=no-user-gesture-required",
            ]
            logging.info("Launching native app window via %s", browser["name"])
            t0 = time.monotonic()
            proc = subprocess.Popen(cmd)
            proc.wait()
            elapsed = time.monotonic() - t0
            if elapsed < 2.5:
                logging.info("Browser process returned early (%.2fs); keeping server alive until interrupted.", elapsed)
                while srv_thread.is_alive():
                    time.sleep(0.5)
        else:
            logging.info("No Chromium app-mode browser found; falling back to default web browser.")
            webbrowser.open(url)
            while srv_thread.is_alive():
                time.sleep(0.5)
    except KeyboardInterrupt:
        logging.info("Interrupted by user, shutting down.")
    finally:
        server.register_window_controller(None)
        srv.shutdown()
        srv.server_close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
