"""
app_launcher.py
Desktop App entry point for BGMSimulation (.exe & cross-platform source launch).
- Resolves source vs. frozen PyInstaller paths
- Initializes user writable data dir (db + music + config + logs)
- Auto-detects PC CPU, RAM, OS, and available browser
- Starts local HTTP/API server on a free port
- Opens a clean frameless native App window (Edge/Chrome/Brave --app=...) and exits cleanly when closed
"""

from __future__ import annotations

import argparse
import logging
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from core import system_config  # noqa: E402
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


def main() -> int:
    parser = argparse.ArgumentParser(description="BGMSimulation Desktop App Launcher")
    parser.add_argument("--port", type=int, default=0, help="Preferred port (default: config/16350)")
    parser.add_argument("--no-window", action="store_true", help="Run server without opening GUI window")
    parser.add_argument("--portable", action="store_true", help="Store user data alongside executable")
    parser.add_argument("--tier", choices=["auto", "high", "balanced", "lite"], default=None)
    args = parser.parse_args()

    paths = system_config.resolve_paths(portable=args.portable)
    server.configure_runtime(paths)
    _setup_logging(paths["logs_dir"] / "app.log")

    cfg = system_config.load_or_create_config(paths, tier_override=args.tier)
    hw = cfg["hardware"]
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

    preferred_port = args.port or cfg.get("preferredPort", 16350)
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
                # Edge/Chrome handed off window to an existing browser process; keep server alive.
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
        srv.shutdown()
        srv.server_close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
